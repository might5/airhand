#!/usr/bin/env node
/**
 * Airhand 材质合规检查器（零依赖，node >= 18 直接跑）
 *
 * 对应 AGENTS.md 第二条守则「禁用假玻璃，材质必须来自系统原生 API」，
 * 逐条落地 docs/standards/01-native-materials.md 第 6 节的判定规则。
 *
 * 用法：
 *   node scripts/check-native-materials.mjs            # 打印报告
 *   node scripts/check-native-materials.mjs --json     # 输出 JSON，供 CI 消费
 *   node scripts/check-native-materials.mjs --strict   # 有 error 时退出码 1（CI / pre-commit 用这个）
 *
 * 检查项：
 *   NM-01 假玻璃三件套（backdrop-filter:blur + 顶部高光 + 白色渐变）同规则块出现
 *   NM-02 webview 内实绘 backdrop-filter（值非 none）
 *   NM-03 glass 术语违规（CSS token / 类名把非玻璃叫成 glass）
 *   NM-04 原生材质入口越权（新增未登记入口需先更新 BASELINE 并 code review）
 *   NM-05 系统材质用法白名单（UIBlurEffect 必须是 .system* 系列）
 *   NM-06 SwiftUI 自绘模糊用于外观层
 *   NM-07 三个降级分支齐全（reduced-transparency / contrast / reduced-motion）
 *   NM-08 Android 自绘模糊（Modifier.blur / RenderEffect）只允许过场过渡态，须显式豁免
 *   NM-09 Windows 端是否申请了系统背景材质（缺失则报告，不阻断）
 *
 * 豁免机制：在命中的同一行或上一行写 `materials-allow: 原因` 即可跳过该行，
 * 豁免数会单独统计，便于 review 时集中复核。
 */

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const args = process.argv.slice(2);
const AS_JSON = args.includes('--json');
const STRICT = args.includes('--strict');

/** 扫描根：四个平台的全部实现面 */
const SCAN_ROOTS = [
  'client/src',
  'web',
  'client/src-tauri/src',
  'ios',
  'android',
];

const SCAN_EXT = new Set(['.css', '.scss', '.html', '.ts', '.tsx', '.js', '.jsx', '.vue', '.swift', '.rs', '.kt', '.xml']);
const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', 'target', '.git', 'Pods', '.gradle', 'generated']);

/**
 * NM-04 基线：合法的原生材质入口。
 * 只有这些 (文件, API) 组合允许存在；新增组合会报 error，必须先在本表登记并 code review。
 * 登记原则见 docs/standards/01-native-materials.md 第 3 节「入口唯一性」。
 */
const BASELINE_ENTRIES = [
  // macOS 端：唯一玻璃入口
  { file: 'client/src-tauri/src/glass.rs', api: 'NSGlassEffectView', reason: 'macOS 26+ 主路径' },
  { file: 'client/src-tauri/src/glass.rs', api: 'NSVisualEffectView', reason: 'macOS 26 以下回退' },
  // iOS 端：SwiftUI GlassEffect 封装 + 会话遮罩
  { file: 'ios/Airhand/UI/Theme.swift', api: 'glassEffect', reason: 'iOS 玻璃唯一封装层' },
  { file: 'ios/Airhand/UI/Theme.swift', api: 'glassEffectID', reason: '玻璃形变配对标识' },
  { file: 'ios/Airhand/Session/SessionController.swift', api: 'UIBlurEffect', reason: '会话遮罩系统材质' },
];

/** 系统材质 API 特征（用于 NM-04 入口扫描） */
const NATIVE_APIS = [
  { api: 'NSGlassEffectView', re: /NSGlassEffectView/g },
  { api: 'NSVisualEffectView', re: /NSVisualEffectView/g },
  { api: 'glassEffectID', re: /\.glassEffectID\s*\(/g },
  { api: 'glassEffect', re: /\.glassEffect\s*\(/g },
  { api: 'UIBlurEffect', re: /UIBlurEffect\s*\(/g },
  { api: 'UIGlassEffect', re: /UIGlassEffect\s*\(/g },
  { api: 'Material', re: /Material\.(ultraThin|thin|regular|thick|ultraThick|bar)\b/g },
  { api: 'WindowMaterial', re: /WindowMaterial\./g },
];

const findings = [];   // { level:'error'|'warn', id, file, line, message, sample }
const allowances = []; // 豁免记录

function add(level, id, file, line, message, sample) {
  findings.push({ level, id, file, line, message, sample });
}

function walk(dir, out = []) {
  let st;
  try {
    st = statSync(dir);
  } catch {
    return out;
  }
  if (st.isFile()) {
    if (SCAN_EXT.has(extname(dir))) out.push(dir);
    return out;
  }
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    walk(join(dir, name), out);
  }
  return out;
}

/** 去掉注释，避免文档/注释里的示例文字被当成实现代码 */
function stripComments(text, ext) {
  if (['.css', '.scss'].includes(ext)) return text.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
  if (['.rs', '.swift', '.kt', '.ts', '.tsx', '.js', '.jsx', '.vue'].includes(ext)) {
    return text
      .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
      .replace(/(^|[^:])\/\/[^\n]*/g, (m, p1) => p1 + ' '.repeat(m.length - p1.length));
  }
  if (['.html', '.xml'].includes(ext)) return text.replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, ' '));
  return text;
}

function lineOf(text, index) {
  let n = 1;
  for (let i = 0; i < index && i < text.length; i++) if (text[i] === '\n') n++;
  return n;
}

function isAllowed(lines, lineNo) {
  const cur = lines[lineNo - 1] || '';
  const prev = lines[lineNo - 2] || '';
  return /materials-allow\s*:/.test(cur) || /materials-allow\s*:/.test(prev);
}

/* ---------------- 收集源文件 ---------------- */

const files = [];
for (const rel of SCAN_ROOTS) walk(join(ROOT, rel), files);

const cssFiles = files.filter((f) => ['.css', '.scss'].includes(extname(f)));
const swiftFiles = files.filter((f) => extname(f) === '.swift');
const webviewFiles = files.filter((f) => ['.css', '.scss', '.tsx', '.ts', '.html', '.vue', '.jsx'].includes(extname(f))
  && !f.includes('/src-tauri/'));

/* ---------------- NM-01 假玻璃三件套 ---------------- */

const FAKE_GLASS = [
  { key: 'blur', re: /backdrop-filter\s*:\s*blur\s*\(|backdrop-filter\s*:\s*[^;]*blur\s*\(/ },
  { key: 'highlight', re: /inset\s+0\s+1px\s+0\s+rgba\(\s*255/ },
  { key: 'whiteGradient', re: /linear-gradient\(\s*180deg\s*,\s*rgba\(\s*255\s*,\s*255\s*,\s*255/ },
];

let fakeGlassRules = 0;
for (const file of cssFiles) {
  const raw = readFileSync(file, 'utf8');
  const text = stripComments(raw, extname(file));
  const lines = text.split('\n');
  // 按 { } 切出规则块
  const blockRe = /\{([^{}]*)\}/g;
  let m;
  while ((m = blockRe.exec(text))) {
    const body = m[1];
    const hits = FAKE_GLASS.filter((g) => g.re.test(body));
    if (hits.length !== FAKE_GLASS.length) continue;
    const line = lineOf(text, m.index);
    if (isAllowed(lines, line)) {
      allowances.push({ id: 'NM-01', file: rel(file), line });
      continue;
    }
    fakeGlassRules++;
    add('error', 'NM-01', rel(file), line,
      '检测到假玻璃三件套（blur + 顶部内高光 + 白色渐变）同块出现，请改用系统原生材质',
      body.trim().slice(0, 120).replace(/\s+/g, ' '));
  }
}

/* ---------------- NM-02 webview 实绘 backdrop-filter ---------------- */

let liveBackdropFilters = 0;
for (const file of webviewFiles) {
  const raw = readFileSync(file, 'utf8');
  const text = stripComments(raw, extname(file));
  const lines = text.split('\n');
  const re = /(-webkit-)?backdrop-filter\s*:\s*([^;}\n]+)/g;
  let m;
  while ((m = re.exec(text))) {
    const value = m[2].trim();
    const line = lineOf(text, m.index);
    // 只允许降级用的 none
    if (/^none\b/i.test(value)) continue;
    if (isAllowed(lines, line)) {
      allowances.push({ id: 'NM-02', file: rel(file), line });
      continue;
    }
    liveBackdropFilters++;
    add('error', 'NM-02', rel(file), line,
      `webview 内实绘 backdrop-filter（${value}）属假玻璃，玻璃必须由原生层提供`,
      lines[line - 1].trim().slice(0, 120));
  }
}

/* ---------------- NM-03 glass 术语违规 ---------------- */

let glassTerms = 0;
for (const file of files) {
  const raw = readFileSync(file, 'utf8');
  const text = stripComments(raw, extname(file));
  const lines = text.split('\n');
  lines.forEach((ln, i) => {
    const lineNo = i + 1;
    // 3a：CSS 自定义属性把不透明色块叫 glass
    const tokenHit = ln.match(/--glass(-\d+)?\s*:/);
    // 3b：类名/选择器把非系统材质叫 glass（.glass-xxx / class="glass"）
    const classHit = ln.match(/\.glass(-\d+)?\s*[,{:]|class(Name)?\s*=\s*["'{][^"'}\n]*\bglass(-\d+)?\b/);
    if (!tokenHit && !classHit) return;
    if (isAllowed(lines, lineNo)) {
      allowances.push({ id: 'NM-03', file: rel(file), line: lineNo });
      return;
    }
    glassTerms++;
    add('error', 'NM-03', rel(file), lineNo,
      tokenHit
        ? 'CSS token 用 --glass-* 命名但存的是不透明色，属术语违规，应改为 --surface-*'
        : '类名/属性把非系统材质命名为 glass，属术语违规（守则 2.2 第 7 条）',
      ln.trim().slice(0, 120));
  });
}

/* ---------------- NM-04 原生材质入口越权 / NM-05 用法白名单 ---------------- */

const seenEntries = new Map(); // "file::api" -> {file, api, lines:[], allowed, reason}
for (const file of files) {
  const ext = extname(file);
  if (!['.rs', '.swift', '.kt'].includes(ext)) continue;
  const raw = readFileSync(file, 'utf8');
  const text = stripComments(raw, ext);
  const lines = text.split('\n');
  for (const { api, re } of NATIVE_APIS) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(text))) {
      const line = lineOf(text, m.index);
      if (isAllowed(lines, line)) {
        allowances.push({ id: 'NM-04', file: rel(file), line });
        continue;
      }
      const key = `${rel(file)}::${api}`;
      if (!seenEntries.has(key)) {
        const base = BASELINE_ENTRIES.find((e) => e.file === rel(file) && e.api === api);
        seenEntries.set(key, { file: rel(file), api, lines: [], allowed: !!base, reason: base?.reason });
      }
      seenEntries.get(key).lines.push(line);
    }
  }
}

const unregisteredEntries = [];
for (const entry of seenEntries.values()) {
  if (entry.allowed) continue;
  unregisteredEntries.push(entry);
  add('error', 'NM-04', entry.file, entry.lines[0],
    `新增原生材质入口 ${entry.api}（共 ${entry.lines.length} 处），须先登记到本脚本 BASELINE_ENTRIES 并 code review`,
    `行号 ${entry.lines.slice(0, 6).join(', ')}`);
}

// 基线里登记了但代码里已不存在 → 提示同步基线（非阻断）
const staleBaseline = [];
for (const base of BASELINE_ENTRIES) {
  if (!seenEntries.has(`${base.file}::${base.api}`)) {
    staleBaseline.push(base);
    add('warn', 'NM-04', base.file, 0,
      `基线登记的 ${base.api} 已不存在，请同步 BASELINE_ENTRIES`, base.reason);
  }
}

// NM-05：UIBlurEffect 只允许 .system* 系统材质
let badBlurEffects = 0;
for (const file of swiftFiles) {
  const raw = readFileSync(file, 'utf8');
  const text = stripComments(raw, '.swift');
  const lines = text.split('\n');
  const re = /UIBlurEffect\s*\(\s*style\s*:\s*([^)]+)\)/g;
  let m;
  while ((m = re.exec(text))) {
    const style = m[1].trim();
    if (/^\.system[A-Za-z]*Material/.test(style) || /^\.systemMaterial/.test(style)) continue;
    const line = lineOf(text, m.index);
    if (isAllowed(lines, line)) {
      allowances.push({ id: 'NM-05', file: rel(file), line });
      continue;
    }
    badBlurEffects++;
    add('error', 'NM-05', rel(file), line,
      `UIBlurEffect 使用了非系统材质样式（${style}），iOS 只允许 .system*Material 系列`,
      lines[line - 1].trim().slice(0, 120));
  }
}

/* ---------------- NM-06 SwiftUI 自绘模糊用于外观层 ---------------- */

let swiftBlurs = 0;
for (const file of swiftFiles) {
  const raw = readFileSync(file, 'utf8');
  const text = stripComments(raw, '.swift');
  const lines = text.split('\n');
  // 豁免注释写在注释里，去注释后的文本已经不剩它，所以判断豁免要用原文行
  const rawLines = raw.split('\n');
  lines.forEach((ln, i) => {
    if (!/\.blur\s*\(\s*radius\s*:/.test(ln)) return;
    const lineNo = i + 1;
    if (isAllowed(rawLines, lineNo)) {
      allowances.push({ id: 'NM-06', file: rel(file), line: lineNo });
      return;
    }
    swiftBlurs++;
    add('warn', 'NM-06', rel(file), lineNo,
      'SwiftUI 自绘 .blur(radius:) 若用于外观层则属假玻璃，请确认只用于内容/光晕',
      ln.trim().slice(0, 120));
  });
}

/* ---------------- NM-07 三个降级分支齐全 ---------------- */

const webCss = cssFiles.map((f) => readFileSync(f, 'utf8')).join('\n');
const degradeFlags = {
  'prefers-reduced-transparency': /prefers-reduced-transparency/.test(webCss),
  'prefers-contrast': /prefers-contrast/.test(webCss),
  'prefers-reduced-motion': /prefers-reduced-motion/.test(webCss),
};
const missingDegrade = Object.entries(degradeFlags).filter(([, v]) => !v).map(([k]) => k);
if (missingDegrade.length) {
  add('error', 'NM-07', 'client/src/styles.css', 0,
    `缺少降级分支：${missingDegrade.join(' / ')}（守则 2.2 要求透明/对比/动效三档均可降级）`);
}

/* ---------------- NM-08 Android 自绘模糊（RenderEffect） ---------------- *
 * Android 的 Modifier.blur 底下就是 RenderEffect。守则 2.1 只对「过场过渡态」开口子
 * （2.2-8：动画结束即复原、API 31 以下压暗兜底、不得用于静止功能层），
 * 所以每一处都必须写 materials-allow 说明用途，不允许裸用。 */

const ktFiles = files.filter((f) => extname(f) === '.kt');
let androidBlurs = 0;
for (const file of ktFiles) {
  const raw = readFileSync(file, 'utf8');
  const lines = stripComments(raw, '.kt').split('\n');
  const rawLines = raw.split('\n');
  lines.forEach((ln, i) => {
    if (!/\.blur\s*\(/.test(ln)) return;
    const lineNo = i + 1;
    if (isAllowed(rawLines, lineNo)) {
      allowances.push({ id: 'NM-08', file: rel(file), line: lineNo });
      return;
    }
    androidBlurs++;
    add('error', 'NM-08', rel(file), lineNo,
      'Android 自绘模糊未说明用途：守则 2.1 只允许过场过渡态（2.2-8），须在上一行写 materials-allow: 原因',
      ln.trim().slice(0, 120));
  });
}

/* ---------------- NM-09 Windows 系统背景材质 ---------------- *
 * 守则 2.1 的 Windows 行要求背景材质来自系统 API（Mica / Acrylic，经 DWMWA_SYSTEMBACKDROP_TYPE）。
 * 这一项只在 Windows 上才有实现，本机跑不到，所以缺了就报告一条 warn，不阻断合并——
 * 目的是让「Windows 端整端没有系统材质」这件事每次检查都被看见，而不是靠人想起来。 */

/* 材料申请入口：直接调 DwmSetWindowAttribute 算，走 tauri 封装的 set_effects 也算
 * （Tauri 2 在 Windows 上把 WindowEffectsConfig 翻成 DWMWA_SYSTEMBACKDROP_TYPE，等价路径）。
 * 别只认裸 API 名：走框架封装才是这个项目实际该用的写法。 */
const WIN_MATERIAL = /DWMWA_SYSTEMBACKDROP_TYPE|DwmSetWindowAttribute|SystemBackdrop|WindowEffectsConfig|WindowEffect::|EffectsBuilder|\.set_effects\s*\(|Effect::(Mica|MicaDark|MicaLight|Acrylic|Tabbed|Blur)\b/;
const winMaterials = [];
for (const file of files.filter((f) => extname(f) === '.rs')) {
  const lines = stripComments(readFileSync(file, 'utf8'), '.rs').split('\n');
  lines.forEach((ln, i) => {
    if (WIN_MATERIAL.test(ln)) winMaterials.push({ file: rel(file), line: i + 1, sample: ln.trim().slice(0, 120) });
  });
}
if (!winMaterials.length) {
  add('warn', 'NM-09', 'client/src-tauri/src', 0,
    'Windows 端未申请系统背景材质（找不到 set_effects / WindowEffectsConfig / DwmSetWindowAttribute）：守则 2.1 Windows 行未落实，当前为 decorations(false) + 前端自绘标题栏');
}

/* ---------------- 输出 ---------------- */

const errors = findings.filter((f) => f.level === 'error');
const warns = findings.filter((f) => f.level === 'warn');

const report = {
  date: new Date().toISOString().slice(0, 10),
  scanned: {
    files: files.length,
    css: cssFiles.length,
    swift: swiftFiles.length,
    webview: webviewFiles.length,
    roots: SCAN_ROOTS.filter((r) => files.some((f) => f.includes(`/${r.split('/')[0]}/`))),
  },
  checks: {
    nm01: { id: 'NM-01', name: '假玻璃三件套', violations: fakeGlassRules },
    nm02: { id: 'NM-02', name: 'webview 实绘 backdrop-filter', violations: liveBackdropFilters },
    nm03: { id: 'NM-03', name: 'glass 术语违规', violations: glassTerms },
    nm04: { id: 'NM-04', name: '原生材质入口越权', violations: unregisteredEntries.length, entries: [...seenEntries.values()].filter((e) => e.allowed) },
    nm05: { id: 'NM-05', name: 'UIBlurEffect 用法白名单', violations: badBlurEffects },
    nm06: { id: 'NM-06', name: 'SwiftUI 自绘模糊', violations: swiftBlurs },
    nm07: { id: 'NM-07', name: '降级分支齐全', missing: missingDegrade },
    nm08: { id: 'NM-08', name: 'Android 自绘模糊', violations: androidBlurs },
    nm09: { id: 'NM-09', name: 'Windows 系统背景材质', entries: winMaterials.length, found: winMaterials },
  },
  allowances,
  findings,
  summary: { errors: errors.length, warns: warns.length },
};

if (AS_JSON) {
  console.log(JSON.stringify(report, null, 2));
} else {
  const L = [];
  L.push('Airhand 材质合规检查 · ' + report.date);
  L.push('='.repeat(64));
  L.push('');
  L.push(`【扫描范围】${report.scanned.roots.join(' / ')}`);
  L.push(`  ${report.scanned.files} 个源文件（CSS ${report.scanned.css} / Swift ${report.scanned.swift}）`);
  L.push('');
  const line = (c) => (c.violations ? '❌' : '✅');
  L.push(`${line(report.checks.nm01)} NM-01 假玻璃三件套            违规 ${report.checks.nm01.violations}`);
  L.push(`${line(report.checks.nm02)} NM-02 webview 实绘 backdrop-filter  违规 ${report.checks.nm02.violations}`);
  L.push(`${line(report.checks.nm03)} NM-03 glass 术语违规          违规 ${report.checks.nm03.violations}`);
  L.push(`${line(report.checks.nm04)} NM-04 原生材质入口越权        未登记 ${report.checks.nm04.violations}`);
  L.push(`${line(report.checks.nm05)} NM-05 UIBlurEffect 用法白名单  违规 ${report.checks.nm05.violations}`);
  L.push(`${line(report.checks.nm06)} NM-06 SwiftUI 自绘模糊        可疑 ${report.checks.nm06.violations}`);
  L.push(`${missingDegrade.length ? '❌' : '✅'} NM-07 降级分支齐全            ${missingDegrade.length ? '缺 ' + missingDegrade.join(' / ') : 'reduced-transparency / contrast / motion 齐全'}`);
  L.push(`${androidBlurs ? '❌' : '✅'} NM-08 Android 自绘模糊        未豁免 ${androidBlurs}（过场过渡态须标 materials-allow）`);
  L.push(`${winMaterials.length ? '✅' : '⚠️ '} NM-09 Windows 系统背景材质     ${winMaterials.length ? '已申请 ' + winMaterials.length + ' 处' : '未申请（守则 2.1 Windows 行未落实）'}`);
  L.push('');
  L.push('【已登记的原生材质入口】');
  if (!report.checks.nm04.entries.length) L.push('  无');
  for (const e of report.checks.nm04.entries) {
    L.push(`  ${e.api.padEnd(18)} ${e.file}  (${e.lines.length} 处) — ${e.reason || ''}`);
  }
  L.push('');
  if (findings.length) {
    L.push('【问题清单】');
    for (const f of findings) {
      const loc = f.line ? `${f.file}:${f.line}` : f.file;
      L.push(`  ${f.level === 'error' ? '[ERROR]' : '[warn ]'} ${f.id}  ${loc}`);
      L.push(`          ${f.message}`);
      if (f.sample) L.push(`          > ${f.sample}`);
    }
    L.push('');
  }
  if (allowances.length) {
    L.push(`【豁免】${allowances.length} 处（materials-allow 注释，review 时请集中复核）`);
    for (const a of allowances.slice(0, 20)) L.push(`  ${a.id}  ${a.file}:${a.line}`);
    L.push('');
  }
  L.push(`【结论】error ${errors.length} / warn ${warns.length} → ${errors.length ? '不通过' : '通过'}`);
  console.log(L.join('\n'));
}

if (STRICT && errors.length > 0) process.exit(1);

function rel(p) {
  return relative(ROOT, p);
}
