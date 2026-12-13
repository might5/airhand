// 原生工具条（macOS）：功能层的「玻璃 + 图标 + 文字」全部交给原生画。
//
// 为什么不用 nativeGlass.ts 那条路：矩形玻璃挂在 webview **之下**时，材质只出现在「网页没铺不透明
// 像素」的位置；工具栏浮条 / 沉浸工具条 / 弹出窗口工具条都压在用实底（--bg）画的舞台之上，玻璃
// 被网页挡住，透不出来。要让这三处真出材质，只能把顺序反过来：
//
//   NSWindow（透明）→ WKWebView（舞台、远程画面）→ 原生工具条（材质 + 原生内容）
//
// 玻璃盖在网页之上以后，网页画在那块位置的按钮文字会被材质糊掉（这就是上一轮看到的现象），所以
// 那一条工具条的图标和文字也必须由原生画：glass.rs 的 `BarView` 拿这里的清单在材质上绘制。
//
// 这个文件负责三件事：
//   1. 每帧量出工具条在窗口里的位置 / 尺寸 / 圆角，报给 `glass_bar_sync`；
//   2. 把工具条这一层 DOM「翻译」成原生绘制清单（底块 / 描边 / SF Symbol 图标 / 文字），
//      所有样式值都从 getComputedStyle 里读——高度、圆角、内距、字号、字重、颜色、间距全部
//      来自 styles.css 现有规则，这里不写死任何数字；
//   3. 原生点击回来时，找到同一个按钮触发它原来的 onClick（`airhand-native-bar` 事件 + `click()`），
//      业务逻辑一行不改。
//
// 网页这一侧的配合（styles.css 的 `.toolbar.native` / `.popout-bar.native`）：chrome 那几类元素
// visibility:hidden + pointer-events:none 让位，布局占位保留（尺寸、坐标照旧上报）；下拉菜单不进
// 原生绘制，仍旧由网页画，所以要让位能被 `.popover` 单独恢复——visibility 可以，opacity 不行
// （父级 opacity < 1 是整组合成，子元素无法局部恢复，菜单会被一起抹掉）。
//
// 降级（G-04 / WEB-06）：系统开了「降低透明度」或「提高对比度」时不上原生，返回 false，网页层
// 回到实色——不留空白，也不回退成「原生玻璃 + 网页实底」的错层。
import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useRef, useState, type RefObject } from "react";
import { OS } from "./platform";

/**
 * 原生工具条总开关。要一键回退成「纯网页实色」：把这里改成 false，
 * 同时把 src-tauri/src/glass.rs 里 `mac::NATIVE_BARS` 改成 false（两边成对，缺一边会出现
 * 「网页画了、原生不画」或「原生画了、网页也让位」的空白）。
 *
 * 只管会话浮条 / 沉浸工具条 / 弹出窗口顶栏。顶部标签栏玻璃看 nativeGlass.ts 的 `ENABLED`，
 * 标题栏那颗原生按钮看 nativeTitleButtons.ts 的 `NATIVE_TITLE_BUTTONS`，都不受这里影响。
 */
export const NATIVE_BARS = false;

const AVAILABLE = NATIVE_BARS && isTauri() && OS === "mac";

/** 系统的两档降级（缓存下来，每帧只读 matches） */
const REDUCE = globalThis.matchMedia?.("(prefers-reduced-transparency: reduce)");
const CONTRAST = globalThis.matchMedia?.("(prefers-contrast: more)");
const degraded = () => !!(REDUCE?.matches || CONTRAST?.matches);

type Rgba = [number, number, number, number];

/** 点击槽：工具条上「按下去会做事」的矩形区域，hover / 按下态由原生画 */
interface Slot {
  k: string;
  x: number;
  y: number;
  w: number;
  h: number;
  hover?: Rgba;
  hoverText?: Rgba;
  drag: boolean;
}

/** 绘制项：按 DOM 顺序排列，原生按这个顺序一层层画上去 */
interface Item {
  t: "box" | "sym" | "txt";
  x: number;
  y: number;
  w: number;
  h: number;
  r?: number;
  fill?: Rgba;
  stroke?: [number, number, number, number, number];
  k?: string;
  s?: string;
  size?: number;
  weight?: number;
  color?: Rgba;
  align?: number;
  rot?: number;
  slot: number;
}

export interface BarData {
  items: Item[];
  slots: Slot[];
  /** 网页侧的深浅色判定：系统外观与网页主题可能不一致，材质跟着这一份走 */
  dark: boolean;
}

/** #rrggbb / rgb() / rgba() 都认；transparent / none / 空 一律当没有 */
function parseColor(v: string | null | undefined): Rgba | null {
  if (!v) return null;
  const s = v.trim();
  if (!s || s === "transparent" || s === "none") return null;
  if (s.startsWith("#")) {
    const h = s.slice(1);
    const n = h.length === 3 || h.length === 4 ? h.split("").map((c) => c + c).join("") : h;
    const r = parseInt(n.slice(0, 2), 16);
    const g = parseInt(n.slice(2, 4), 16);
    const b = parseInt(n.slice(4, 6), 16);
    const a = n.length >= 8 ? parseInt(n.slice(6, 8), 16) / 255 : 1;
    return Number.isFinite(r + g + b) ? [r, g, b, a] : null;
  }
  const m = s.match(/^rgba?\(([^)]+)\)$/i);
  if (m) {
    const p = m[1].split(/[\s,/]+/).filter(Boolean).map(Number);
    if (p.length < 3 || p.some((n) => !Number.isFinite(n))) return null;
    return [p[0], p[1], p[2], p.length > 3 ? p[3] : 1];
  }
  // WebKit 在 CSS Color 4 下会把 getComputedStyle 的颜色回成 `color(srgb 0.9 0.9 0.9)` /
  // `color(display-p3 …)`（本项目的颜色变量里就有 p3 写法）。不认这两种，取色就会一路失败，
  // 最后落到写死的白兜底上——浅色主题里就成了白底白字。这里按 0..1（或百分比）折算成 0..255。
  const m4 = s.match(/^color\(\s*([a-z0-9-]+)\s+([^)]+)\)$/i);
  if (m4) {
    const nums = m4[2]
      .split(/[\s,/]+/)
      .filter(Boolean)
      .map((t) => (t.endsWith("%") ? parseFloat(t) / 100 : Number(t)));
    if (nums.length < 3 || nums.slice(0, 3).some((n) => !Number.isFinite(n))) return null;
    const to255 = (v: number) => Math.max(0, Math.min(255, Math.round(v * 255)));
    // display-p3 的坐标差不多落在同一段 0..1 里，直接当 sRGB 用：略偏饱和，但比白字好得多
    const a = nums.length > 3 ? nums[3] : 1;
    return [to255(nums[0]), to255(nums[1]), to255(nums[2]), Number.isFinite(a) ? a : 1];
  }
  return null;
}

/** 现在是不是深色（看 `<html data-theme>`，跟随系统时 theme.ts 会把它写成当前外观） */
function darkNow(): boolean {
  const t = document.documentElement.dataset.theme;
  if (t === "dark") return true;
  if (t === "light") return false;
  return !!globalThis.matchMedia?.("(prefers-color-scheme: dark)").matches;
}

/** 主题指纹：`<html>` 上的 data-theme / class，加上系统外观，用来判断「颜色该重算了」 */
function themeKey(): string {
  const html = document.documentElement;
  const dark = globalThis.matchMedia?.("(prefers-color-scheme: dark)").matches ? "d" : "l";
  return `${html.dataset.theme ?? ""}|${html.getAttribute("class") ?? ""}|${dark}`;
}

/**
 * 一段文字 / 一颗图标该用什么颜色。
 *
 * 先用自己的计算色；自己算不出来（`currentColor` 继承、`color()` 新语法解析失败、祖先才有色）
 * 就沿祖先向上找**实际**颜色，再退到主题变量 `--text`，最后才按外观取黑或白。
 * 绝不写死纯白：浅色主题下取色失败的按钮会被画成「白底白字」，整颗按钮看上去是空的，
 * 用户反馈的「有的按钮什么都不显示」就是这么来的。
 */
function textColorOf(el: Element): Rgba {
  const own = parseColor(getComputedStyle(el).color);
  if (own) return own;
  for (let p = el.parentElement; p; p = p.parentElement) {
    const c = parseColor(getComputedStyle(p).color);
    if (c) return c;
  }
  const v = parseColor(derefVar("var(--text)"));
  if (v) return v;
  return darkNow() ? [241, 240, 237, 1] : [27, 27, 30, 1];
}

/** 圆角：CSS 可能写 px 也可能写 %（状态点的 50%），百分比按短边折算 */
function radiusOf(cs: CSSStyleDeclaration, h: number): number {
  const raw = cs.borderTopLeftRadius || "0";
  const n = parseFloat(raw);
  if (!Number.isFinite(n)) return 0;
  const r = raw.includes("%") ? (h * n) / 100 : n;
  return Math.max(0, Math.min(r, h / 2));
}

/** 把 `var(--x)` 换成 :root 上的实际值（hover 规则里写的多是变量） */
function derefVar(v: string): string {
  const m = v.match(/var\(\s*(--[\w-]+)\s*(?:,\s*([^)]*))?\)/);
  if (!m) return v;
  const got = getComputedStyle(document.documentElement).getPropertyValue(m[1]).trim();
  return got || (m[2] ?? "").trim();
}

interface HoverRule {
  sel: string;
  fill: string | null;
  text: string | null;
}

let HOVER_RULES: HoverRule[] | null = null;

/** 收集样式表里所有 `:hover` 规则：hover 态的颜色写在 CSS 里，这里照着读，不另抄一份 */
function hoverRules(): HoverRule[] {
  if (HOVER_RULES) return HOVER_RULES;
  const out: HoverRule[] = [];
  const scan = (rules: CSSRuleList) => {
    for (const rule of Array.from(rules)) {
      const anyRule = rule as unknown as { selectorText?: string; style?: CSSStyleDeclaration; cssRules?: CSSRuleList };
      if (anyRule.cssRules) {
        try {
          scan(anyRule.cssRules);
        } catch {
          // 跨域样式表读不到，跳过
        }
      }
      if (!anyRule.selectorText || !anyRule.style) continue;
      if (!anyRule.selectorText.includes(":hover")) continue;
      const fill = anyRule.style.getPropertyValue("background-color") || anyRule.style.getPropertyValue("background") || null;
      const text = anyRule.style.getPropertyValue("color") || null;
      for (const sel of anyRule.selectorText.split(",")) {
        const one = sel.trim();
        if (!one.includes(":hover")) continue;
        out.push({ sel: one.replace(/:hover/g, ""), fill, text });
      }
    }
  };
  for (const sheet of Array.from(document.styleSheets)) {
    try {
      scan(sheet.cssRules);
    } catch {
      // 跨域样式表读不到，跳过
    }
  }
  HOVER_RULES = out;
  return out;
}

/** 某个按钮的 hover 底色 / 文字色：取第一条能匹配上它的 :hover 规则 */
function hoverStyleFor(el: Element): { fill?: Rgba; text?: Rgba } {
  for (const rule of hoverRules()) {
    let hit = false;
    try {
      hit = el.matches(rule.sel);
    } catch {
      hit = false;
    }
    if (!hit) continue;
    const fill = parseColor(derefVar(rule.fill ?? ""));
    const text = parseColor(derefVar(rule.text ?? ""));
    if (fill || text) return { fill: fill ?? undefined, text: text ?? undefined };
  }
  return {};
}

/**
 * 只让位 chrome：弹层（`.popover`，即下拉菜单 / 画质面板 / 主菜单 / 服务器面板）与量宽度用的
 * 镜像区一律不进原生绘制。
 *
 * 弹层必须留在网页上画：它们挂在 webview 里，工具条让位后由 styles.css 单独恢复可见
 * （见 `.toolbar.native .popover`）。要是这里不跳过，原生会把菜单再画一遍，网页那份也在，
 * 菜单字上就会叠出双影。
 */
function skipped(el: Element): boolean {
  return !!el.closest(".popover, .dropdown, .tb-mirror, .addr-mirror, [data-native-skip]");
}

/**
 * 点击槽的 key → DOM 上那颗按钮。原生点击回来时按这里找目标，`compileBar` 的自检也用同一套，
 * 保证「原生画出来的每一颗」都点得回去：两边用的选择器必须一站到底，任何一边漏一处，
 * 结果都是「原生画得好好的，按下去毫无反应」。
 *
 * 顺序：外壳 `[data-tool]` 里的 button → 外壳自身 → 直接挂在按钮上的 `[data-native-action]`；
 * 跳过 `skipped()`（菜单里的同名元素、镜像区），避免点到一个根本不可见的副本上。
 */
function findAction(root: HTMLElement, k: string): HTMLElement | null {
  const sels = [`[data-tool="${k}"] button`, `[data-tool="${k}"]`, `[data-native-action="${k}"]`];
  for (const sel of sels) {
    for (const el of Array.from(root.querySelectorAll<HTMLElement>(sel))) {
      if (!skipped(el)) return el;
    }
  }
  return null;
}

/** 同一个 key 只提醒一次，别在每帧重编译时刷屏 */
const WARNED = new Set<string>();

/**
 * 自检（仅开发模式）：原生画出来的每个点击槽，都要能找回同一颗 DOM 按钮。
 * 找不到就说明 `data-tool` / `data-native-action` 与 `findAction` 对不上——点了不会有反应。
 */
function verifySlots(root: HTMLElement, slots: Slot[]) {
  for (const s of slots) {
    if (!s.k || WARNED.has(s.k)) continue;
    if (findAction(root, s.k)) continue;
    WARNED.add(s.k);
    console.warn(`[nativeBar] 点击槽 "${s.k}" 找不回对应按钮：原生会画出来，但点下去不会触发任何 onClick`);
  }
}

/** transform 里的旋转角（度的倍数）：收纳箭头的 rotate(90deg) 就靠它 */
function rotationOf(transform: string): number {
  if (!transform || transform === "none") return 0;
  const m = transform.match(/matrix\(([^)]+)\)/);
  if (!m) return 0;
  const p = m[1].split(",").map(Number);
  if (p.length < 4 || p.some((n) => !Number.isFinite(n))) return 0;
  const deg = (Math.atan2(p[1], p[0]) * 180) / Math.PI;
  return Math.abs(deg) < 0.5 ? 0 : Math.round(deg * 10) / 10;
}

/**
 * 把一条工具条翻译成原生绘制清单。
 * 只读 DOM 与 getComputedStyle，不改任何样式；返回 null 表示这条工具条现在不该画（尺寸为 0）。
 */
export function compileBar(root: HTMLElement): BarData | null {
  const rr = root.getBoundingClientRect();
  if (rr.width < 2 || rr.height < 2) return null;
  const items: Item[] = [];
  const slots: Slot[] = [];
  const round = (v: number) => Math.round(v * 10) / 10;
  const rel = (r: DOMRect) => ({
    x: round(r.left - rr.left),
    y: round(r.top - rr.top),
    w: round(r.width),
    h: round(r.height),
  });
  const inside = (g: { x: number; y: number; w: number; h: number }) =>
    g.x + g.w > 0.5 && g.x < rr.width - 0.5 && g.y + g.h > 0.5 && g.y < rr.height - 0.5;

  // 1) 点击槽：`[data-tool]` 是按钮组的外壳，视觉与 hover 用里面那颗 button；
  //    `[data-native-action]` 直接挂在那颗按钮上（弹出窗口工具条那种没有菜单的单颗按钮）
  for (const host of Array.from(root.querySelectorAll<HTMLElement>("[data-tool], [data-native-action]"))) {
    const key = host.dataset.tool ?? host.dataset.nativeAction ?? "";
    if (!key || key === "__sep" || skipped(host)) continue;
    const el = host.tagName === "BUTTON" ? host : (host.querySelector("button") ?? host);
    if (!el.getClientRects().length) continue;
    const g = rel(el.getBoundingClientRect());
    if (g.w < 4 || g.h < 4 || !inside(g)) continue;
    const hv = hoverStyleFor(el);
    slots.push({ k: key, ...g, hover: hv.fill, hoverText: hv.text, drag: false });
  }
  // 2) 拖拽槽：隐藏状态栏时窗口上唯一的可拖区域（按住它由原生发起一次窗口拖动）
  for (const el of Array.from(root.querySelectorAll<HTMLElement>("[data-native-drag]"))) {
    if (!el.getClientRects().length) continue;
    const g = rel(el.getBoundingClientRect());
    if (g.w < 4 || g.h < 4 || !inside(g)) continue;
    slots.push({ k: "", ...g, drag: true });
  }

  /** 一项画在哪个槽里（用于 hover 反查）；不在槽里返回 -1 */
  const slotAt = (g: { x: number; y: number; w: number; h: number }) => {
    const cx = g.x + g.w / 2;
    const cy = g.y + g.h / 2;
    for (let i = 0; i < slots.length; i++) {
      const s = slots[i];
      if (cx >= s.x && cx <= s.x + s.w && cy >= s.y && cy <= s.y + s.h) return i;
    }
    return -1;
  };

  const elementItems = (el: HTMLElement) => {
    const cs = getComputedStyle(el);
    // 只认 display:none。`visibility: hidden` 必须照常采集——网页那层正是靠它让位（见 styles.css
    // 的 `.toolbar.native`），而 visibility 不影响布局，尺寸、颜色、字号都量得到；让位后还跳过它，
    // 就等于「原生什么都没画、网页也藏了」，工具条整条消失。
    if (cs.display === "none") return;
    if (!el.getClientRects().length) return;
    const g = rel(el.getBoundingClientRect());
    if (g.w < 1 || g.h < 1 || !inside(g)) return;
    const radius = radiusOf(cs, g.h);
    const fill = parseColor(cs.backgroundColor);
    if (fill && fill[3] > 0.02) items.push({ t: "box", ...g, r: radius, fill, slot: slotAt(g) });
    const bw = parseFloat(cs.borderTopWidth);
    const bc = parseColor(cs.borderTopColor);
    if (bw > 0.2 && bc && bc[3] > 0.02) {
      items.push({ t: "box", ...g, r: radius, stroke: [bc[0], bc[1], bc[2], bc[3], bw], slot: slotAt(g) });
    }
    // 图标：图标组件在 Icons.tsx 里带上了 data-sym（SF Symbol 名）
    const sym = el.getAttribute("data-sym");
    if (sym) {
      const color = textColorOf(el);
      items.push({ t: "sym", ...g, k: sym, color, rot: rotationOf(cs.transform), slot: slotAt(g) });
    }
  };

  const textItems = (node: Text) => {
    const text = node.textContent?.trim();
    const parent = node.parentElement;
    if (!text || !parent || skipped(parent)) return;
    const cs = getComputedStyle(parent);
    // 同上：`visibility: hidden` 是网页让位的手段，不是「不该画」——文字仍要由原生画出来
    if (cs.display === "none") return;
    const range = document.createRange();
    range.selectNodeContents(node);
    const rects = Array.from(range.getClientRects()).filter((r) => r.width > 0.5 && r.height > 0.5);
    if (!rects.length) return;
    const pr = parent.getBoundingClientRect();
    // 省略号截断：字体几乎一样时按原生画也不会更长，但保险起见夹到父盒子的右边界
    const clipped = cs.overflow === "hidden" || cs.textOverflow === "ellipsis";
    const color = textColorOf(parent);
    const size = parseFloat(cs.fontSize) || 13;
    const weight = parseFloat(cs.fontWeight) || 400;
    for (const q of rects) {
      const g = rel(q);
      if (!inside(g)) continue;
      const w = clipped ? Math.min(g.w, pr.right - q.left) : g.w;
      items.push({
        t: "txt",
        x: g.x,
        // 行盒比字形高一点，上下各放 1px 让原生按同样的行盒居中
        y: round(g.y - 1),
        w: round(Math.max(w, 1)),
        h: round(g.h + 2),
        s: text,
        size,
        weight,
        color,
        align: 0,
        slot: slotAt(g),
      });
    }
  };

  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      textItems(node as Text);
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as HTMLElement;
    if (skipped(el)) return;
    elementItems(el);
    el.childNodes.forEach(walk);
  };
  root.childNodes.forEach(walk);

  // 开发模式自检：每个点击槽都要能找回 DOM 按钮，否则「原生画得出来、点下去没反应」
  if (import.meta.env.DEV) verifySlots(root, slots);

  return { items, slots, dark: darkNow() };
}

/**
 * 把一条工具条交给原生绘制（材质 + 图标 + 文字）。
 *
 * @param id 原生侧标识（同一窗口内唯一；同一个位置换内容不用换 id）
 * @param ref 工具条元素（`.toolbar` / `.popout-bar`）
 * @param active 这一层要不要出现（收起 / 隐藏时传 false，原生的东西撤掉、网页回到实色）
 * @param windowLabel 画在哪个窗口里（弹出窗口必须点名，否则会画到主窗口上）
 * @returns true 表示已由原生接管：调用方给元素加 `.native`，网页的 chrome 让位
 */
export function useNativeBar(
  id: string,
  ref: RefObject<HTMLElement | null>,
  active: boolean,
  windowLabel?: string,
): boolean {
  const [native, setNative] = useState(false);
  // 原生内容视图里是否已经挂过内容。放在 ref 里（而不是 effect 内的局部变量）：收起/展开会让
  // effect 重跑，局部变量一重跑就归零，于是展开时又得「等内容 IPC 回来才让位」——那段时间网页
  // 实色工具条已经滑进来了，正是要消掉的那一帧。视图本身是跨 effect 保留的（hide 只 setHidden），
  // 所以内容标记也必须跟着一起保留。
  const contentedRef = useRef(false);

  useEffect(() => {
    const el = ref.current;
    if (!AVAILABLE || !active || !el) {
      setNative(false);
      if (AVAILABLE && !active) {
        // 收起：网页那条已经平移走了，原生这一层必须立刻藏起来——留着就是「点了收起，工具条还浮在
        // 原处」。这里只 setHidden，**不销毁**：视图和它里面的内容留着，下次展开首帧 sync 一下
        // 就能直接上屏，不必等内容 IPC 往返，也就没有「先闪一段网页实色工具条」的窗口期。
        // cleanup 里已经发过一次，这里幂等再发一次，防止 React 少跑 / 丢掉先前那次卸载
        void invoke("glass_bar_hide", { id, destroy: false, windowLabel: windowLabel ?? null }).catch(() => {});
      }
      return;
    }
    let on = false;
    let raf = 0;
    let dirty = true;
    let lastGeo = "";
    let lastGeoBasic = "";
    let lastRadius = 0;
    // 工具条展开 / 收起是 0.2s 的 transform 过渡（见 styles.css 的 .float-bar .toolbar）。
    //
    // 这里踩过两次坑，两条约束必须同时满足：
    //   1) 过渡期间**必须**逐帧跟着原生走。曾经为了省 IPC 改成「停稳前不接管」，结果展开时网页
    //      那条实色工具条先自己滑进来（`.native` 还没加上、网页 chrome 没让位），200ms 后才切成
    //      原生玻璃 —— 观感就是「先弹出个旧版工具条，然后才变成玻璃」。
    //   2) 过渡期间**绝不能**每帧重发内容。上一版每帧 sync 之后都清 lastJson + dirty，于是下一帧
    //      全量 compileBar（读遍每颗按钮的 getComputedStyle）再发一次 content，主线程被 200ms 打满，
    //      工具条一顿一顿。现在 sync 的回调只看 `created`：内容视图是新建的才补发一次内容，
    //      视图本来就在（收起时只是 setHidden，内容仍挂在里面）就什么都不用发，直接让位。
    //
    // 收起 → 再展开能「第一帧就是玻璃」，靠的是收起时只 hide(false) 不销毁：视图与 BarData 都留着，
    // 展开首帧 sync 一下 setHidden:false 就能立刻上屏，不必等 IPC 往返后才让位。
    let lastJson = "";

    const hide = (destroy: boolean) => {
      void invoke("glass_bar_hide", { id, destroy, windowLabel: windowLabel ?? null }).catch(() => {});
    };
    const off = () => {
      if (!on) return;
      on = false;
      lastGeo = "";
      lastGeoBasic = "";
      lastJson = "";
      setNative(false);
      hide(false);
    };

    // 原生点击 → 触发同一颗按钮原来的 onClick（业务逻辑一行不改）
    const unlisten = listen<{ id: string; action: string }>("airhand-native-bar", (e) => {
      if (e.payload?.id !== id) return;
      const k = e.payload.action;
      if (!k) return;
      // 和 compileBar 的采集用同一套查法：原生画了哪颗，这里就得点回哪颗
      const hit = findAction(el, k);
      if (!hit) {
        if (import.meta.env.DEV) console.warn(`[nativeBar] 收到原生点击 "${k}"，但 DOM 里找不回对应按钮`);
        return;
      }
      if (import.meta.env.DEV) console.debug(`[nativeBar] 原生点击 "${k}" → click()`, hit);
      hit.click();
    });

    // 主题指纹：`<html data-theme>`、`<html class>`、系统外观，任一变化都必须重发一次内容。
    // 只观察工具条自己是不够的——切主题写的是 `<html data-theme>`（见 lib/theme.ts 的 apply()），
    // 那是工具条的**祖先**，MutationObserver 看不到，结果原生工具条一直用旧主题的文字色 / 描边 /
    // 高亮画，直到某个 class 恰好变了才刷新。
    let lastTheme = themeKey();
    const reflush = () => {
      lastJson = "";
      // 主题换了：圆角也可能跟着换（--radius 那组），几何缓存一并作废
      lastGeoBasic = "";
      // hover 规则里读出的颜色也丢掉重扫，别拿旧主题那套接着用
      HOVER_RULES = null;
      dirty = true;
    };

    const observer = new MutationObserver(() => {
      dirty = true;
    });
    observer.observe(el, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      // aria-pressed 是「收起 / 打开工具栏」这类开关按钮画高亮用的：漏了它，按下后原生那层
      // 不会重画，按钮看着像点了没反应
      attributeFilter: [
        "class",
        "style",
        "aria-label",
        "aria-pressed",
        "aria-expanded",
        "aria-selected",
        "data-state",
        "data-theme",
        "data-sym",
        "disabled",
        "hidden",
        "title",
      ],
    });
    // 祖先上的主题变化（`<html data-theme>` / class / style）
    const themeObserver = new MutationObserver(reflush);
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "style", "data-theme"],
    });
    // 系统外观切换（跟随系统时正是这条路）：matchMedia 的 change 与 html 属性都监听，
    // 两条路任一条能到，主题变化就不会漏
    const darkMedia = globalThis.matchMedia?.("(prefers-color-scheme: dark)");
    darkMedia?.addEventListener("change", reflush);
    const resizer = new ResizeObserver(() => {
      dirty = true;
    });
    resizer.observe(el);

    const tick = () => {
      raf = requestAnimationFrame(tick);
      if (degraded()) {
        off();
        return;
      }
      const r = el.getBoundingClientRect();
      // 注意：不再因为「元素在视口之外」就撤掉原生层。展开动画的起点就在视口上方
      // （`translateY(-100% - 16px)`），要是那时撤掉，工具条滑进来的前一段时间只有网页实色那条，
      // 之后才切成原生玻璃——就是「先弹旧工具条再变玻璃」。让原生在屏幕外待命、跟着动画逐帧挪进来，
      // 入场全程看到的都是玻璃。只有尺寸真的塌陷（元素被藏起来 / 卸载）才撤。
      if (r.width < 2 || r.height < 2) {
        off();
        return;
      }
      const x = Math.round(r.left);
      const y = Math.round(r.top);
      const width = Math.round(r.width);
      const height = Math.round(r.height);
      const basic = `${x},${y},${width},${height}`;
      if (basic !== lastGeoBasic) {
        // 尺寸变了才重算圆角：getComputedStyle 会强制样式重算，逐帧调用是白花的钱
        lastGeoBasic = basic;
        lastRadius = radiusOf(getComputedStyle(el), height);
      }
      const geo = `${basic},${lastRadius}`;
      // 让位（`.native` → visibility hidden + pointer-events none）不在这里做：网页整块藏起来必须等
      // 原生把材质和内容都画上屏（见下面 `glass_bar_content` 的 then）。反过来的话网页先消失、
      // 原生还没画出内容，中间会闪一帧空白工具条。
      if (!on) on = true;
      if (geo !== lastGeo) {
        lastGeo = geo;
        void invoke<boolean>("glass_bar_sync", {
          id,
          x,
          y,
          width,
          height,
          radius: lastRadius,
          windowLabel: windowLabel ?? null,
        })
          .then((created) => {
            if (created || !contentedRef.current) {
              // 内容视图本次新建（或内容未知）：清单必须补发一遍，否则原生层是块空白玻璃
              lastJson = "";
              dirty = true;
              return;
            }
            // 视图和内容都还在（收起时只是 setHidden）：立刻让位，展开动画从第一帧起就是原生玻璃，
            // 不再出现「网页实色工具条先滑进来」的那一段
            if (!on) on = true;
            setNative(true);
          })
          .catch(() => {
            on = false;
            lastGeo = "";
            lastJson = "";
            setNative(false);
          });
      }
      // 每帧自检一次主题指纹：不依赖 MutationObserver 是否恰好看见（属性可能在壳层、
      // 也可能是系统外观直接换的），指纹一变就强制重发，颜色立刻跟上新主题
      const tk = themeKey();
      if (tk !== lastTheme) {
        lastTheme = tk;
        reflush();
      }
      if (!dirty) return;
      dirty = false;
      const data = compileBar(el);
      if (!data) return;
      const json = JSON.stringify(data);
      if (json === lastJson) return;
      lastJson = json;
      void invoke("glass_bar_content", { id, json, windowLabel: windowLabel ?? null })
        .then(() => {
          // 材质与内容都上屏了，这时才让网页那层退场（`.native` → visibility hidden）：提前让位会闪一帧空白
          contentedRef.current = true;
          setNative(true);
        })
        .catch(() => {
          // 原生视图还没建出来：下一步 sync 完成后会重发（网页这时仍可见，不会出现空白）
          lastJson = "";
          dirty = true;
        });
    };
    raf = requestAnimationFrame(tick);

    return () => {
      cancelAnimationFrame(raf);
      observer.disconnect();
      themeObserver.disconnect();
      darkMedia?.removeEventListener("change", reflush);
      resizer.disconnect();
      void unlisten.then((f) => f());
      on = false;
      // 同样只藏不摘：active 翻转会先跑 cleanup 再跑新 effect，这里 destroy 掉就等于「每次收起都
      // 把原生工具条删了」，下次展开又得重建 + 重发内容，第一帧必然是网页实色那条。真要卸载时
      // 残留的也只是一层 hidden 视图，窗口关掉就一起没了。
      hide(false);
      setNative(false);
    };
  }, [id, ref, active, windowLabel]);

  return native;
}
