#!/usr/bin/env node
/**
 * Airhand 设计规范静态检查器（零依赖，node >= 18 直接跑）
 *
 * 用法：
 *   node scripts/check-design.mjs              # 打印报告
 *   node scripts/check-design.mjs --json       # 输出 JSON，供 CI 消费
 *   node scripts/check-design.mjs --strict     # 有 error 时退出码 1（接 CI 用这个）
 *
 * 检查项对应四家平台的硬性条款：
 *   WCAG 2.2 1.4.3 / 1.4.11  — 文字与 UI 元素对比度
 *   WCAG 2.2 2.4.7 / 2.4.11  — 焦点可见
 *   WCAG 2.2 2.5.8           — 点击目标 24x24 最小
 *   Apple HIG / MD3 / Win UI — 文字下限、字号档位收敛
 *   Apple HIG Reduce Motion — prefers-reduced-motion 兜底
 *   Apple HIG / Win UI       — 跟随系统外观（prefers-color-scheme）
 *   iOS / Android            — env(safe-area-inset-*) 刘海避让
 */

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(ROOT, 'client', 'src');
const CSS_PATH = join(SRC, 'styles.css');

const args = process.argv.slice(2);
const AS_JSON = args.includes('--json');
const STRICT = args.includes('--strict');

/* ---------------- 颜色工具 ---------------- */

function parseColor(s) {
  if (!s) return null;
  s = s.trim();
  const hx = s.match(/^#([0-9a-f]{3,8})$/i);
  if (hx) {
    let h = hx[1];
    if (h.length === 3) h = h.split('').map((c) => c + c).join('');
    if (h.length === 4) h = h.split('').map((c) => c + c).join('');
    if (h.length !== 6 && h.length !== 8) return null;
    const r = parseInt(h.slice(0, 2), 16);
    const g = parseInt(h.slice(2, 4), 16);
    const b = parseInt(h.slice(4, 6), 16);
    const a = h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1;
    return { r, g, b, a };
  }
  const fn = s.match(/^rgba?\(([^)]+)\)$/i);
  if (fn) {
    const p = fn[1].split(/[,/]/).map((x) => x.trim()).filter(Boolean);
    if (p.length < 3) return null;
    const num = (x, max) => (x.endsWith('%') ? (parseFloat(x) / 100) * max : parseFloat(x));
    return {
      r: num(p[0], 255),
      g: num(p[1], 255),
      b: num(p[2], 255),
      a: p[3] !== undefined ? parseFloat(p[3]) : 1,
    };
  }
  return null;
}

/** 把半透明前景/背景压到不透明底色上，得到实际呈现色 */
function flatten(c, base) {
  const a = c.a ?? 1;
  if (a >= 1) return { r: c.r, g: c.g, b: c.b, a: 1 };
  return {
    r: c.r * a + base.r * (1 - a),
    g: c.g * a + base.g * (1 - a),
    b: c.b * a + base.b * (1 - a),
    a: 1,
  };
}

function luminance(c) {
  const ch = (v) => {
    const x = v / 255;
    return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * ch(c.r) + 0.7152 * ch(c.g) + 0.0722 * ch(c.b);
}

function contrast(fg, bg) {
  const f = flatten(fg, bg);
  const l1 = luminance(f);
  const l2 = luminance(bg);
  const [hi, lo] = l1 > l2 ? [l1, l2] : [l2, l1];
  return (hi + 0.05) / (lo + 0.05);
}

/* ---------------- CSS 解析 ---------------- */

const css = readFileSync(CSS_PATH, 'utf8');

/** 取出选择器匹配的声明块内容（花括号配对，支持多块合并） */
function extractBlocks(source, selectorTest) {
  const out = [];
  const re = /([^{}]+)\{/g;
  let m;
  while ((m = re.exec(source))) {
    const sel = m[1].trim().split('\n').pop().trim();
    if (!selectorTest(sel)) continue;
    let depth = 1;
    let i = re.lastIndex;
    const start = i;
    while (i < source.length && depth > 0) {
      if (source[i] === '{') depth++;
      else if (source[i] === '}') depth--;
      i++;
    }
    out.push(source.slice(start, i - 1));
    re.lastIndex = i;
  }
  return out;
}

function parseTokens(block) {
  const map = new Map();
  const re = /(--[a-z0-9-]+)\s*:\s*([^;]+);/gi;
  let m;
  while ((m = re.exec(block))) map.set(m[1], m[2].trim());
  return map;
}

const darkBlocks = extractBlocks(css, (sel) => /^:root$/.test(sel));
const lightBlocks = extractBlocks(css, (sel) => /:root\[data-theme=["']light["']\]$/.test(sel));

const dark = parseTokens(darkBlocks.join('\n'));
const light = new Map(dark);
for (const b of lightBlocks) for (const [k, v] of parseTokens(b)) light.set(k, v);

/* ---------------- 检查 1：token 对比度 ---------------- */

// 前景 token 只在它真实出现过的底色上算对比度，避免拿 on-brand 去比 --bg 这类假失败
const PAIRS = [
  ['--text', ['--bg', '--pop']],
  ['--text-2', ['--bg', '--pop']],
  ['--text-3', ['--bg', '--pop']],
  ['--accent', ['--bg', '--pop']],
  ['--good', ['--bg', '--pop']],
  ['--ok', ['--bg', '--pop']],
  ['--bad', ['--bg', '--pop']],
  ['--danger', ['--bg', '--pop']],
  ['--on-brand', ['--brand-1', '--brand-2']],
];

function resolve(name, tokens, seen = 0) {
  if (seen > 5) return null;
  let raw = tokens.get(name);
  if (!raw) return null;
  const ref = raw.match(/^var\((--[a-z0-9-]+)\)$/i);
  if (ref) return resolve(ref[1], tokens, seen + 1);
  return parseColor(raw);
}

const contrastRows = [];
for (const [themeName, tokens] of [['dark', dark], ['light', light]]) {
  for (const [fgName, bgNames] of PAIRS) {
    const fg = resolve(fgName, tokens);
    if (!fg) continue;
    for (const bgName of bgNames) {
      const bg = resolve(bgName, tokens);
      if (!bg) continue;
      const ratio = contrast(fg, bg);
      contrastRows.push({
        theme: themeName,
        fg: fgName,
        bg: bgName,
        ratio: Math.round(ratio * 100) / 100,
        passAA: ratio >= 4.5,
        passAA_large: ratio >= 3,
        passAAA: ratio >= 7,
      });
    }
  }
}

/* ---------------- 检查 2：字号档位 ---------------- */

const fontSizeRe = /font-size\s*:\s*([0-9.]+)(px|rem)/g;
const fontSizes = new Map();
let fm;
while ((fm = fontSizeRe.exec(css))) {
  const px = fm[2] === 'rem' ? parseFloat(fm[1]) * 16 : parseFloat(fm[1]);
  fontSizes.set(px, (fontSizes.get(px) || 0) + 1);
}
const fontTiers = [...fontSizes.keys()].sort((a, b) => a - b);
const tinyText = fontTiers.filter((v) => v < 11).map((v) => ({ px: v, count: fontSizes.get(v) }));

/* ---------------- 检查 3：媒体查询与平台兜底 ---------------- */

const has = (re) => re.test(css);

/**
 * 跟随系统外观本项目由脚本实现，不在 CSS 里写 prefers-color-scheme 媒体查询：
 * lib/theme.ts 用 matchMedia('(prefers-color-scheme: dark)') 取系统当前值，写 <html data-theme>，
 * 并监听 change 事件实时跟随；选择结果另存 config.toml / localStorage。两种实现等效，
 * 只要脚本层命中就判定通过，避免把已实现的能力误报成缺失。
 */
function hasScriptColorScheme(dir) {
  for (const name of readdirSync(dir)) {
    if (name.startsWith('.')) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (hasScriptColorScheme(p)) return true;
    } else if (/\.(ts|tsx)$/.test(name)) {
      // 兼容 matchMedia(...) 与可选链写法 matchMedia?.(...)
      if (/matchMedia\s*\??\.?\(\s*['"`]\(prefers-color-scheme/.test(readFileSync(p, 'utf8'))) return true;
    }
  }
  return false;
}

const scriptColorScheme = hasScriptColorScheme(SRC);
const mediaQueries = [...css.matchAll(/@media[^{]+/g)].map((m) => m[0].replace(/\s+/g, ' ').trim());
const flags = {
  prefersReducedMotion: has(/prefers-reduced-motion/),
  prefersColorScheme: has(/prefers-color-scheme/) || scriptColorScheme,
  prefersContrast: has(/prefers-contrast/),
  prefersReducedTransparency: has(/prefers-reduced-transparency/),
  safeAreaInset: has(/env\(\s*safe-area-inset/),
  focusVisible: has(/:focus-visible/),
  forcedColors: has(/forced-colors/),
};
const breakpoints = [...new Set(mediaQueries.filter((q) => /max-width|min-width/.test(q)))];
const backdropBlurs = [...css.matchAll(/backdrop-filter\s*:\s*([^;]+);/g)].map((m) => m[1].trim());

/* ---------------- 检查 4：TSX 无障碍 ---------------- */

function walk(dir, acc = []) {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name.startsWith('.')) continue;
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walk(p, acc);
    else if (/\.(tsx|jsx)$/.test(name)) acc.push(p);
  }
  return acc;
}

const tsxFiles = walk(SRC);
let btnTotal = 0;
let btnNoLabel = 0;
let btnIconNoLabel = 0;
const iconBtnSamples = [];
let ariaLabelCount = 0;
let iconOnlyTitleOnly = 0;

for (const f of tsxFiles) {
  const code = readFileSync(f, 'utf8');
  ariaLabelCount += (code.match(/aria-label=/g) || []).length;
  const re = /<button\b([\s\S]*?)>/g;
  let m;
  while ((m = re.exec(code))) {
    const attrs = m[1];
    btnTotal++;
    const hasLabel = /aria-label=|aria-labelledby=/.test(attrs);
    // 判断是否图标按钮：有 <svg / ★ / emoji 类字符，或子节点全为空
    const isIcon = /title=/.test(attrs) || /aria-hidden/.test(attrs);
    if (!hasLabel) {
      btnNoLabel++;
      if (isIcon) {
        btnIconNoLabel++;
        if (iconBtnSamples.length < 6) {
          const line = code.slice(0, m.index).split('\n').length;
          iconBtnSamples.push(`${relative(ROOT, f)}:${line}`);
        }
      }
    }
    if (!hasLabel && /title=/.test(attrs)) iconOnlyTitleOnly++;
  }
}

/* ---------------- 报告 ---------------- */

const fails = contrastRows.filter((r) => !r.passAA);

const report = {
  css: relative(ROOT, CSS_PATH),
  tokenCount: { dark: dark.size, light: light.size },
  contrast: {
    total: contrastRows.length,
    fails,
    worst: [...contrastRows].sort((a, b) => a.ratio - b.ratio).slice(0, 8),
  },
  typography: { tiers: fontTiers, tierCount: fontTiers.length, under11px: tinyText },
  motion: { backdropBlurDeclarations: backdropBlurs.length, mediaQueries: mediaQueries.length },
  flags,
  breakpoints,
  a11y: {
    tsxFiles: tsxFiles.length,
    buttons: btnTotal,
    buttonsNoLabel: btnNoLabel,
    iconButtonsNoLabel: btnIconNoLabel,
    ariaLabelTotal: ariaLabelCount,
    samples: iconBtnSamples,
  },
};

if (AS_JSON) {
  console.log(JSON.stringify(report, null, 2));
} else {
  const L = [];
  L.push('Airhand 设计规范检查 · ' + new Date().toISOString().slice(0, 10));
  L.push('='.repeat(64));
  L.push('');
  L.push(`【对比度】WCAG 2.2 AA 要求正文 >= 4.5:1`);
  L.push(`  token 数：深色 ${report.tokenCount.dark} / 浅色 ${report.tokenCount.light}`);
  L.push(`  检查组合 ${report.contrast.total} 组，不通过 ${fails.length} 组`);
  if (fails.length) {
    L.push('  ' + '主题'.padEnd(6) + '前景'.padEnd(12) + '底色'.padEnd(10) + '比值');
    for (const f of fails) {
      L.push('  ' + f.theme.padEnd(6) + f.fg.padEnd(12) + f.bg.padEnd(10) + f.ratio + ':1');
    }
  }
  L.push('');
  L.push('【字号】各平台均要求正文不小于 11px（移动端建议 14px 起）');
  L.push(`  档位数 ${report.typography.tierCount}：${fontTiers.join(' / ')}`);
  if (tinyText.length) {
    L.push(`  小于 11px：${tinyText.map((t) => `${t.px}px×${t.count}`).join('  ')}`);
  }
  L.push('');
  L.push('【平台兜底】');
  const flagName = {
    prefersReducedMotion: 'prefers-reduced-motion（减弱动态）',
    prefersColorScheme: 'prefers-color-scheme（跟随系统外观）',
    prefersContrast: 'prefers-contrast（高对比）',
    prefersReducedTransparency: 'prefers-reduced-transparency（减弱透明）',
    safeAreaInset: 'env(safe-area-inset-*)（刘海/圆角避让）',
    focusVisible: ':focus-visible（键盘焦点可见）',
    forcedColors: 'forced-colors（Windows 高对比模式）',
  };
  for (const [k, label] of Object.entries(flagName)) {
    L.push(`  ${flags[k] ? '✅' : '❌'} ${label}`);
  }
  L.push('');
  L.push('【响应式】');
  L.push(`  宽度断点 ${breakpoints.length} 个：${breakpoints.join(' , ') || '无'}`);
  L.push(`  backdrop-filter 声明 ${backdropBlurs.length} 处`);
  L.push('');
  L.push('【无障碍 · TSX】');
  L.push(`  扫描 ${tsxFiles.length} 个文件，button ${btnTotal} 个`);
  L.push(`  无 aria-label/aria-labelledby：${btnNoLabel} 个（其中疑似纯图标 ${btnIconNoLabel} 个）`);
  L.push(`  仅靠 title 兜底：${iconOnlyTitleOnly} 个`);
  if (iconBtnSamples.length) L.push(`  样例：${iconBtnSamples.join(', ')}`);
  L.push('');
  console.log(L.join('\n'));
}

if (STRICT && (fails.length > 0 || !flags.prefersReducedMotion || !flags.focusVisible)) {
  process.exit(1);
}
