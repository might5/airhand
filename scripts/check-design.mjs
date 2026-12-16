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
  // 工具条图标（--icon，0.4.13）：图标是 SF Symbol 的 hierarchical 渲染，次要层约 50% 不透明，
  // 主层这一档必须够亮/够深，次要层才站得住（3:1 是图形元素的下限，见 WCAG 1.4.11）
  ['--icon', ['--bg', '--pop']],
  ['--accent', ['--bg', '--pop']],
  // 工具条图标开启态（--hot，橙色）：图标是图形元素，3:1 是底线，这里按文字档 4.5:1 卡
  ['--hot', ['--bg', '--pop']],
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

/* ---------------- 检查 1b：品牌底规则上的文字色 ----------------
 * 0.4.13 把 --brand 收敛成「白金属」（深色主题下近纯白：#faf9f6 → #dedcd6）后，
 * 任何还写死 #fff 的品牌色按钮都变成**白底白字**——0.4.14 用户反馈的
 * 「按钮样式与文字同色、不能识别」（设置 → 远程 → 保存 / 解锁密码）就是这么翻的车。
 * token 级检查抓不到它（--on-brand 本身是达标的），必须逐条规则核对：
 * 凡是自己铺了 var(--brand*) 底的规则，它的 color 在两套主题下都要过 AA。 */
function resolveValue(raw, tokens) {
  const v = raw.trim();
  const ref = v.match(/^var\((--[a-z0-9-]+)\)$/i);
  if (ref) return resolve(ref[1], tokens);
  return parseColor(v);
}

const brandTextRows = [];
{
  const noComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(noComments))) {
    const sel = m[1].split(/[{}]/).pop().trim().replace(/\s+/g, ' ');
    if (!sel || sel.startsWith('@')) continue;
    const body = m[2];
    const bgDecl = body.match(/(?:^|;)\s*background(?:-color)?\s*:\s*([^;]+)/);
    if (!bgDecl || !/var\(--brand(-[123])?\)/.test(bgDecl[1])) continue;
    const colorDecl = body.match(/(?:^|;)\s*color\s*:\s*([^;]+)/);
    if (!colorDecl) continue;
    for (const [themeName, tokens] of [
      ['dark', dark],
      ['light', light],
    ]) {
      const fg = resolveValue(colorDecl[1], tokens);
      if (!fg) continue;
      // 品牌底是渐变：两端都算，取较差的一端
      const ends = [resolve('--brand-1', tokens), resolve('--brand-2', tokens)].filter(Boolean);
      if (!ends.length) continue;
      const worst = ends
        .map((bg) => ({ bg, ratio: contrast(fg, bg) }))
        .sort((a, b) => a.ratio - b.ratio)[0];
      brandTextRows.push({
        theme: themeName,
        sel,
        color: colorDecl[1].trim(),
        bg: bgDecl[1].trim(),
        ratio: Math.round(worst.ratio * 100) / 100,
        passAA: worst.ratio >= 4.5,
      });
    }
  }
}

/* ---------------- 检查 1c：写死的深底不许跟主题取文字色 ----------------
 * 反向的同类翻车：容器底色写死成深灰（.avatar #171717、.turn-orb #16161c 这类），
 * 文字色却用 --text / --text-2 / --text-3。深色主题下侥幸能读，浅色主题一换
 * （--text 变 #1b1b1e）就成深底深字，整块内容消失。这类容器的语义是「底恒深、字恒浅」，
 * 必须用 --on-dark / --on-dark-2。 */
const fixedDarkRows = [];
{
  const noComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const re = /([^{}]+)\{([^{}]*)\}/g;
  // 浅色主题里已经给这些选择器重新铺了底色的，说明「深底」只是深色主题的形态，
  // 浅色主题下有另一套（.orb 就是：深色是 #161618 实心球，浅色换成白球）——不该按深底判。
  const lightOverridden = new Set();
  for (const sm of noComments.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const sel = sm[1].split(/[{}]/).pop().trim().replace(/\s+/g, ' ');
    if (!sel) continue;
    if (!/(?:^|;)\s*background(?:-color)?\s*:/.test(sm[2])) continue;
    for (const one of sel.split(',')) {
      const t = one.trim().replace(/:root\[data-theme=["']light["']\]\s*/g, '').replace(/\s+/g, ' ');
      if (t && t !== one.trim()) lightOverridden.add(t);
    }
  }
  let m;
  while ((m = re.exec(noComments))) {
    const sel = m[1].split(/[{}]/).pop().trim().replace(/\s+/g, ' ');
    if (!sel || sel.startsWith('@')) continue;
    const body = m[2];
    const bgDecl = body.match(/(?:^|;)\s*background(?:-color)?\s*:\s*([^;]+)/);
    if (!bgDecl || /var\(/.test(bgDecl[1])) continue; // 跟主题走的底色不在此列
    const bgCol = parseColor(bgDecl[1].trim());
    if (!bgCol || (bgCol.a ?? 1) < 1) continue;
    if (luminance(bgCol) > 0.06) continue; // 只认「写死的深底」
    const colorDecl = body.match(/(?:^|;)\s*color\s*:\s*([^;]+)/);
    if (!colorDecl) continue;
    if (!/var\(\s*--text(-2|-3)?\s*\)/.test(colorDecl[1])) continue;
    const sels = sel.split(',').map((x) => x.trim().replace(/\s+/g, ' ')).filter(Boolean);
    if (sels.length && sels.every((x) => lightOverridden.has(x))) continue; // 浅色主题另有底色
    fixedDarkRows.push({
      sel,
      color: colorDecl[1].trim(),
      bg: bgDecl[1].trim(),
      ratioLight: Math.round(contrast(resolveValue(colorDecl[1], light), bgCol) * 100) / 100,
    });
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

/* ---------------- 检查 5：玻璃层上的文字必须有衬底 ----------------
 *
 * 背景（0.4.11 的可读性事故）：弹层 `.popover` 与标签栏 `.titlebar` 的原生玻璃由
 * src-tauri/src/glass.rs 挂在 webview **之下**（behindWindow），只采得到窗口之外的像素，
 * 也就是桌面壁纸。这两层里一旦把网页底色让成 transparent，正文就是压在壁纸上——壁纸换成
 * 亮蓝色，灰色副标题（--text-3）当场消失，白字悬空。
 *
 * 所以凡是「承载文字 + 底下是 behindWindow 玻璃」的容器，必须声明一档近实底衬底：
 * 不透明度 >= GLASS_TEXT_MIN_ALPHA，并且把衬底压在三种最坏壁纸（纯白 / 纯黑 / 高饱和蓝）上，
 * 正文 >= 4.5:1、次要文字 >= 3:1（深浅两色都要过）。缺衬底或者衬底太透，这里直接报错。
 */
const GLASS_TEXT_MIN_ALPHA = 0.85;

/** 最坏情况壁纸：纯白、纯黑、高饱和蓝（用户截图里那张） */
const WALLPAPERS = [
  { name: '纯白', c: { r: 255, g: 255, b: 255, a: 1 } },
  { name: '纯黑', c: { r: 0, g: 0, b: 0, a: 1 } },
  { name: '高饱和蓝', c: { r: 30, g: 111, b: 255, a: 1 } },
];

const GLASS_TEXT_SURFACES = [
  {
    // 0.4.13 起弹层不再挂原生玻璃（Popover.tsx 不再调 nativeGlass），自己就是一块实底面板；
    // 这里继续把它列进来，是因为「正文底下必须有实底」这条要求对弹层依然成立（--pop 全不透明，天然过），
    // 将来谁再把它的底色让成 transparent / 半透明，这条检查会立刻报出来。
    sel: 'html.os-mac .popover',
    label: '弹层（设置 / 视频设置浮窗 / 各下拉菜单）',
    texts: ['--text', '--text-2', '--text-3'],
  },
  {
    sel: 'html.os-mac .titlebar.native',
    label: '标签栏（标签文字、服务器状态胶囊）',
    texts: ['--text', '--text-2'],
  },
  {
    sel: '.server-ind.offline',
    label: '顶部「离线」状态胶囊',
    texts: ['--offline-text'],
  },
];

/** 取某条选择器最后一条声明块（层叠里最后一条最接近生效值） */
function lastBlockFor(selector) {
  let body = null;
  const re = /([^{}]+)\{/g;
  let m;
  while ((m = re.exec(css))) {
    const prelude = m[1];
    // 前导部分可能是上一条规则的尾巴（`}` 之后），只取最后一行
    const sels = prelude
      .split('\n')
      .pop()
      .split(',')
      .map((s) => s.trim());
    let depth = 1;
    let i = re.lastIndex;
    const start = i;
    while (i < css.length && depth > 0) {
      if (css[i] === '{') depth++;
      else if (css[i] === '}') depth--;
      i++;
    }
    if (sels.includes(selector)) body = css.slice(start, i - 1);
    re.lastIndex = i;
  }
  return body;
}

function declOf(block, prop) {
  const re = new RegExp(`(?:^|[;{\\s])${prop}\\s*:\\s*([^;]+)`, 'i');
  const m = block?.match(re);
  return m ? m[1].trim() : null;
}

const glassTextRows = [];
for (const surface of GLASS_TEXT_SURFACES) {
  const block = lastBlockFor(surface.sel);
  let problem = null;
  let alpha = null;
  if (!block) {
    problem = `找不到 ${surface.sel} 的声明块`;
  } else {
    const raw = declOf(block, 'background-color') ?? declOf(block, 'background');
    const ref = raw?.match(/^var\((--[a-z0-9-]+)\)$/i);
    if (!raw || /^(transparent|none)$/i.test(raw)) {
      problem = `${surface.sel} 没有衬底（background: ${raw ?? '未声明'}），文字会直接压在壁纸上`;
    } else if (ref) {
      // token 在深/浅两套里各算一次：两边都必须够不透明
      for (const [themeName, tokens] of [
        ['dark', dark],
        ['light', light],
      ]) {
        const c = resolve(ref[1], tokens);
        if (!c) {
          problem = `${surface.sel} 的衬底 ${raw} 在 ${themeName} 主题里解析不出来`;
          continue;
        }
        if (c.a < GLASS_TEXT_MIN_ALPHA) {
          problem = `${surface.sel} 的衬底 ${raw} 在 ${themeName} 主题里只有 ${Math.round(c.a * 100)}% 不透明（下限 ${Math.round(GLASS_TEXT_MIN_ALPHA * 100)}%）`;
        }
        // 衬底压在三种最坏壁纸上，再逐档正文算对比度
        for (const wp of WALLPAPERS) {
          const base = flatten(c, wp.c);
          for (const t of surface.texts) {
            const fg = resolve(t, tokens);
            if (!fg) continue;
            const ratio = contrast(fg, base);
            const need = t === '--text' || t === '--offline-text' ? 4.5 : 3;
            if (ratio < need) {
              problem = `${surface.sel} 在 ${themeName} 主题 + ${wp.name}壁纸下：${t} 只有 ${ratio.toFixed(2)}:1（要求 ${need}:1）`;
            }
          }
        }
        if (themeName === 'dark') alpha = Math.round(c.a * 100) / 100;
      }
    } else {
      const c = parseColor(raw);
      if (!c) {
        problem = `${surface.sel} 的衬底 ${raw} 解析不出来`;
      } else if (c.a < GLASS_TEXT_MIN_ALPHA) {
        alpha = Math.round(c.a * 100) / 100;
        problem = `${surface.sel} 的衬底 ${raw} 只有 ${Math.round(c.a * 100)}% 不透明（下限 ${Math.round(GLASS_TEXT_MIN_ALPHA * 100)}%）`;
      } else {
        alpha = Math.round(c.a * 100) / 100;
      }
    }
  }
  glassTextRows.push({ sel: surface.sel, label: surface.label, alpha, problem });
}

/* ---------------- 报告 ---------------- */

const fails = contrastRows.filter((r) => !r.passAA);
const glassFails = glassTextRows.filter((r) => r.problem);
const brandFails = brandTextRows.filter((r) => !r.passAA);
const fixedDarkFails = fixedDarkRows;

const report = {
  css: relative(ROOT, CSS_PATH),
  tokenCount: { dark: dark.size, light: light.size },
  contrast: {
    total: contrastRows.length,
    fails,
    worst: [...contrastRows].sort((a, b) => a.ratio - b.ratio).slice(0, 8),
  },
  brandText: { rows: brandTextRows, fails: brandFails },
  fixedDarkText: { rows: fixedDarkRows, fails: fixedDarkFails },
  typography: { tiers: fontTiers, tierCount: fontTiers.length, under11px: tinyText },
  glassText: { minAlpha: GLASS_TEXT_MIN_ALPHA, rows: glassTextRows, fails: glassFails },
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
  L.push('【品牌底文字】自己铺 var(--brand*) 底的规则，文字色必须过 AA（白底白字的拦网）');
  L.push(`  检查规则 ${brandTextRows.length} 条，不通过 ${brandFails.length} 条`);
  for (const r of brandFails) {
    L.push(`  ❌ ${r.theme} ${r.sel} — color: ${r.color} / background: ${r.bg}（${r.ratio}:1）`);
  }
  L.push('');
  L.push('【固定深底文字】底色写死成深灰的容器，文字必须用 --on-dark，不许跟主题取色');
  L.push(`  检查规则 ${fixedDarkRows.length} 条，不通过 ${fixedDarkFails.length} 条`);
  for (const r of fixedDarkFails) {
    L.push(`  ❌ ${r.sel} — color: ${r.color} / background: ${r.bg}（浅色主题下仅 ${r.ratioLight}:1）`);
  }
  L.push('');
  L.push('【玻璃层文字衬底】behindWindow 玻璃上的文字必须有近实底衬底');
  L.push(`  不透明度下限 ${Math.round(GLASS_TEXT_MIN_ALPHA * 100)}%，且要在纯白/纯黑/高饱和蓝壁纸下达标`);
  for (const r of glassTextRows) {
    L.push(
      `  ${r.problem ? '❌' : '✅'} ${r.label}` +
        (r.alpha !== null ? `（衬底 ${Math.round(r.alpha * 100)}%）` : '') +
        (r.problem ? `\n     ${r.problem}` : ''),
    );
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

if (
  STRICT &&
  (fails.length > 0 ||
    glassFails.length > 0 ||
    brandFails.length > 0 ||
    fixedDarkFails.length > 0 ||
    !flags.prefersReducedMotion ||
    !flags.focusVisible)
) {
  process.exit(1);
}
