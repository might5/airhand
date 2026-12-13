// 标题栏 / 标签栏里的图标按钮（macOS）：**整颗按钮交给系统画**。
//
// 以前这几颗按钮（多屏总览、工具栏收起、设置、新建标签）是网页用 CSS 拼出来的
// 「半透明圆 + 1px 描边 + 上沿内高光」，是 `docs/standards/01-native-materials.md`
// 的 G-02 / WEB-02 明令禁止的手工玻璃：那种盘永远差半口气——三种尺寸各自飘着、上沿高光
// 把光学重心顶上去、按下态的"凹面"也不是系统那套回弹。既然 HIG 说的是「控件自身就是一块
// Liquid Glass」，那就让 AppKit 画：`NSButton` + `bezelStyle = .glass`（macOS 26+）。
//
// 这个文件只做三件事：
//   1. 每帧量出这条标题栏里每颗按钮的位置（容器内坐标），连同 SF Symbol 名、开启态、
//      提示文字报给 `glass_title_buttons_sync`；几何与材质一行都不在这里定义；
//   2. 原生点击回来后，找到同一颗 DOM 按钮触发它原来的 onClick（`airhand-native-bar`
//      事件 + `click()`），业务逻辑一行不改；
//   3. 网页那层让位（容器上的 `.native`），让位由 styles.css 负责：底色 / 描边 / 内高光
//      一并撤掉，只留布局占位，图标本身也藏起来（由原生画），但按钮上的「有新版本」小点
//      仍旧由网页画——那不是材质，是状态标记。
//
// 降级（G-04 / WEB-06）：系统开「降低透明度」或「提高对比度」时不上原生，返回 false；
// 系统没有 Liquid Glass（macOS 26 以下）时原生命令会返回错误，这里也停在网页那侧，
// 那侧只有一档纯色悬停底，不是假玻璃。
import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useState, type RefObject } from "react";
import { OS } from "./platform";

/**
 * 原生按钮总开关。要一键回退成「纯网页绘制的图标按钮」：改 false，同时把
 * src-tauri/src/glass.rs 里 `mac::NATIVE_BARS` 改 false（两边成对，缺一边会出现
 * 「网页让位了、原生没画」的空白标题栏）。
 */
export const NATIVE_TITLE_BUTTONS = true;

const AVAILABLE = NATIVE_TITLE_BUTTONS && isTauri() && OS === "mac";

/** 系统的两档降级（缓存下来，每帧只读 matches） */
const REDUCE = globalThis.matchMedia?.("(prefers-reduced-transparency: reduce)");
const CONTRAST = globalThis.matchMedia?.("(prefers-contrast: more)");
const degraded = () => !!(REDUCE?.matches || CONTRAST?.matches);

/** 一套按钮共用一个容器（一条标题栏一个） */
const CONTAINER = "titlebar-buttons";

interface NativeButton {
  /** 动作名：与 DOM 上的 `data-native-btn` 一致，点回来靠它找按钮 */
  k: string;
  x: number;
  y: number;
  w: number;
  h: number;
  /** SF Symbol 名（DOM 上的 `data-sym`）；带文字的胶囊没有 */
  sym?: string;
  on: boolean;
  enabled: boolean;
  tip?: string;
  icon: number;
  /** 胶囊文字（DOM 上的 `data-native-text`）：有它就由 AppKit 画「圆点 + 文字」 */
  text?: string;
  /** 圆点颜色 rgba（0–255），从 `.dot` 的计算样式读 */
  dot?: [number, number, number, number];
  /** 文字颜色 rgba（0–255），从胶囊自身的 `color` 读 */
  tc?: [number, number, number, number];
}

/** 把计算样式里的 `rgb()/rgba()` 拆成 0–255 四元组；读不出来就返回 undefined */
function cssColor(v: string): [number, number, number, number] | undefined {
  const m = v.match(/rgba?\(([^)]+)\)/);
  if (!m) return undefined;
  const p = m[1].split(/[,/\s]+/).filter(Boolean).map(Number);
  if (p.length < 3 || p.slice(0, 3).some((n) => !Number.isFinite(n))) return undefined;
  return [p[0], p[1], p[2], Number.isFinite(p[3]) ? p[3] : 1];
}

/** 图标点尺寸：系统的玻璃按钮自己在盘里留内距，SF Symbol 按 17pt 画和系统标题栏图标同一档
 *  （36pt 盘 + 17pt 图标 = 系统的 36pt 托盘 + 17pt 图标，比例 0.47，与 Safari / 备忘录一致） */
const ICON_POINT = 17;

/** 胶囊里那颗圆点的直径：和网页 `.dot` 的 7px 一致（box-shadow 的光晕不算尺寸） */
const DOT_POINT = 7;

/**
 * 把这条标题栏里带 `data-native-btn` 的按钮翻译成原生清单。
 *
 * 几何一律相对容器左上角（容器 isFlipped，原生侧不用再翻一次）；滚出可视区的按钮直接丢掉，
 * 免得原生在容器外画出一颗裸按钮。所有按钮都带 SF Symbol 名——原生的玻璃层只画得了符号，
 * 网页手绘的 path 它认不出来。带文字的那颗（服务器状态）报的是文字，圆点由原生按网页实测的颜色画。
 */
function collect(el: HTMLElement): NativeButton[] | null {
  const base = el.getBoundingClientRect();
  if (base.width < 2 || base.height < 2) return null;
  const out: NativeButton[] = [];
  for (const node of el.querySelectorAll<HTMLElement>("[data-native-btn]")) {
    // 符号名挂在按钮自己身上，或在它里面那颗 svg 上（Icons.tsx 的 base() 统一写 data-sym）；
    // 状态胶囊没有符号，给的是文字（`data-native-text`）
    const sym = node.dataset.sym ?? node.querySelector<SVGElement>("svg[data-sym]")?.dataset.sym;
    const k = node.dataset.nativeBtn;
    const text = node.dataset.nativeText;
    if (!k || (!sym && !text)) continue;
    // 收起 / 隐藏的按钮不报：`display:none` 的 rect 是 0，直接跳过
    const r = node.getBoundingClientRect();
    if (r.width < 6 || r.height < 6) continue;
    if (r.right <= base.left + 1 || r.left >= base.right - 1) continue;
    // 胶囊的颜色一律取计算样式：主题（深/浅）与状态（绿/黄/红）都落在 CSS 变量里，
    // 网页这边不重复一份色值，原生拿到什么就画什么。
    const tc = text ? cssColor(getComputedStyle(node).color) : undefined;
    const dotEl = text ? node.querySelector<HTMLElement>(".dot") : null;
    const dot = dotEl ? cssColor(getComputedStyle(dotEl).backgroundColor) : undefined;
    out.push({
      k,
      x: Math.round(r.left - base.left),
      y: Math.round(r.top - base.top),
      w: Math.round(r.width),
      h: Math.round(r.height),
      sym,
      ...(text ? { text } : {}),
      ...(dot ? { dot } : {}),
      ...(tc ? { tc } : {}),
      // 开启态：`.on` / aria-pressed（多屏总览、工具栏收起）/ aria-expanded（设置面板展开）
      on:
        node.classList.contains("on") ||
        node.getAttribute("aria-pressed") === "true" ||
        node.getAttribute("aria-expanded") === "true",
      enabled: !node.hasAttribute("disabled") && node.getAttribute("aria-disabled") !== "true",
      tip: node.getAttribute("title") ?? node.getAttribute("aria-label") ?? undefined,
      icon: text ? DOT_POINT : ICON_POINT,
    });
  }
  return out.length ? out : null;
}

/**
 * 让这条标题栏里的图标按钮由系统原生绘制。
 *
 * 返回 `native`：true 表示原生已经把按钮画上屏，网页那层应当让位（容器的 `.native`）。
 * 拿不到原生（非 macOS、系统降级、旧系统没有 Liquid Glass、报错）时一直是 false，
 * 网页照旧画自己那颗按钮——只是没有盘，只有一档纯色悬停底。
 */
export function useNativeTitleButtons(
  ref: RefObject<HTMLElement | null>,
  active = true,
): boolean {
  const [native, setNative] = useState(false);

  useEffect(() => {
    if (!AVAILABLE || !active) {
      setNative(false);
      return;
    }
    const el = ref.current;
    if (!el) return;

    let raf = 0;
    let on = false;
    let dead = false;
    let lastKey = "";

    const hide = () => {
      void invoke("glass_title_buttons_hide", { id: CONTAINER, destroy: true, windowLabel: null });
    };
    const off = () => {
      if (!on) return;
      on = false;
      hide();
      setNative(false);
    };

    // 原生点击 → 触发同一颗按钮原来的 onClick
    const unlisten = listen<{ id: string; action: string }>("airhand-native-bar", (e) => {
      if (e.payload?.id !== CONTAINER) return;
      const k = e.payload.action;
      if (!k) return;
      const hit = el.querySelector<HTMLElement>(`[data-native-btn="${k}"]`);
      if (!hit) {
        if (import.meta.env.DEV) console.warn(`[nativeTitleButtons] 收到原生点击 "${k}"，但 DOM 里找不回对应按钮`);
        return;
      }
      hit.click();
    });

    const tick = () => {
      raf = requestAnimationFrame(tick);
      if (dead) return;
      if (degraded()) {
        off();
        return;
      }
      const r = el.getBoundingClientRect();
      const view = el.ownerDocument.defaultView ?? window;
      if (r.width < 2 || r.height < 2 || r.bottom <= 0 || r.top >= view.innerHeight) {
        off();
        return;
      }
      const items = collect(el);
      if (!items) {
        off();
        return;
      }
      const json = JSON.stringify({ items });
      const geo = `${Math.round(r.left)},${Math.round(r.top)},${Math.round(r.width)},${Math.round(r.height)}`;
      const key = `${geo}|${json}`;
      if (key === lastKey) return;
      lastKey = key;
      void invoke("glass_title_buttons_sync", {
        id: CONTAINER,
        x: Math.round(r.left),
        y: Math.round(r.top),
        width: Math.round(r.width),
        height: Math.round(r.height),
        json,
        windowLabel: null,
      })
        .then(() => {
          on = true;
          setNative(true);
        })
        .catch(() => {
          // 旧系统没有 Liquid Glass 按钮、或视图还没建好：停在网页那侧，不再反复重试
          dead = true;
          on = false;
          setNative(false);
        });
    };
    raf = requestAnimationFrame(tick);

    return () => {
      cancelAnimationFrame(raf);
      void unlisten.then((f) => f());
      if (on) hide();
      on = false;
    };
  }, [ref, active]);

  return native;
}
