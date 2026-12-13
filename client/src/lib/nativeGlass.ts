// 功能层的原生玻璃矩形（macOS）：工具栏浮条、弹层、沉浸工具条这一层。
//
// 依据 docs/standards/01-native-materials.md 的 WEB-01 / A-01：功能层需要真实材质时由原生视图承担，
// 网页只负责算位置与交互。网页是单层合成，CSS 拿不到系统材质（backdrop-filter 只能模糊网页自身），
// 所以材质一律由 src-tauri/src/glass.rs 的矩形玻璃视图画，这里做的只有两件事：
//   1. 每帧量出元素在窗口里的位置 / 尺寸 / 圆角，报给原生命令 `glass_rect_sync`；
//   2. 原生玻璃挂上之后返回 true，让调用方给元素加 `.native` 类——样式表里那一条把底色、
//      描边、投影全部让位（transparent），玻璃由系统画在 webview 之下（见下），点击靠原生侧的
//      hitTest 穿透回来。
//
// 降级（G-04 / WEB-06）：系统开了「降低透明度」或「提高对比度」时不上报玻璃，网页层继续用实色；
// 非 macOS、非桌面版、以及元素被推出画面之外（收起态的工具栏）同样不上报。
import { invoke, isTauri } from "@tauri-apps/api/core";
import { useEffect, useState, type RefObject } from "react";
import { OS } from "./platform";

/**
 * 矩形玻璃总开关。三处（工具栏浮条、弹层、沉浸工具条）的接入、上报、让位、降级、销毁都已就位。
 *
 * 现在打开，靠的是「玻璃在内容之下」的合成路径：glass.rs 的 `rect_sync` 把矩形玻璃视图用
 * `addSubview:positioned:NSWindowBelow relativeTo:` 插到 WKWebView 的 **下层**，而不是像悬浮球
 * 那样盖在上面。于是同一处位置从下往上依次是：
 *
 *   NSWindow 背景（透明）→ 矩形玻璃（系统材质）→ WKWebView（网页画的文字、图标、远程画面）
 *
 * 玻璃不再压在网页内容之上，所以网页画的按钮文字不会被材质糊掉；网页这一侧只要把功能层元素的
 * 底色让位（`.native` 那条规则改成 transparent），材质就能从元素背后透出来。
 *
 * 网页是单层合成：整块 webview 只要在该处画了不透明像素（远程画面、卡片），玻璃就被挡住看不见。
 * 也就是说材质只出现在「网页没有铺不透明内容」的位置——这正是功能层让位规则要达到的状态；
 * 内容层（列表、卡片、远程画面）仍旧是实色，玻璃不会盖到画面上（没有错层）。
 *
 * 悬浮球不在这条链路上：它要接点击、图标由原生 SF Symbol 画，所以仍旧挂在 webview 之上。
 * 两类视图的层级在 glass.rs 里是两套代码，不要混。
 */
const ENABLED = true;

/** 只有 macOS 桌面版有这条原生后端（glass.rs 的 mac 模块） */
const AVAILABLE = ENABLED && isTauri() && OS === "mac";

/** 系统的两档降级（缓存下来，每帧只读 matches，不再重复解析媒体查询） */
const REDUCE = globalThis.matchMedia?.("(prefers-reduced-transparency: reduce)");
const CONTRAST = globalThis.matchMedia?.("(prefers-contrast: more)");
const degraded = () => !!(REDUCE?.matches || CONTRAST?.matches);

/** 圆角：CSS 写的是 px，原生要 pt（macOS 上 1 CSS px = 1 pt） */
function radiusOf(el: HTMLElement, height: number): number {
  const r = parseFloat(getComputedStyle(el).borderTopLeftRadius);
  if (!Number.isFinite(r)) return 0;
  // 圆角不会超过短边的一半，超了原生也不认
  return Math.max(0, Math.min(r, height / 2));
}

/**
 * 把一块网页元素的原生玻璃挂上 / 撤下。
 *
 * @param id     原生侧的标识（同一窗口内唯一；同一个元素换内容不用换 id）
 * @param ref    要挂玻璃的元素
 * @param active 这一层当前是否需要材质（收起 / 关闭时传 false，玻璃撤掉）
 * @param windowLabel 玻璃画在哪个 Tauri 窗口里；不传就是控制台窗口。弹出窗口的界面虽然由主窗口的 React
 *                渲染（portal），但窗口是另一个，必须点名，否则玻璃会画到主窗口顶上
 * @returns 是否已经由原生接管：true 时调用方给元素加 `.native`（让位），false 时保持网页实色
 */
export function useNativeGlass(
  id: string,
  ref: RefObject<HTMLElement | null>,
  active: boolean,
  windowLabel?: string,
): boolean {
  const [native, setNative] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!AVAILABLE || !active || !el) {
      setNative(false);
      return;
    }
    const view = el.ownerDocument.defaultView ?? window;
    let on = false;
    let raf = 0;
    /** 上一次报上去的位置，没变就不再发（工具栏展开动画一帧一个值，动画结束就静下来了） */
    let last: string | null = null;

    const hide = (destroy: boolean) => {
      void invoke("glass_rect_hide", { id, destroy, windowLabel: windowLabel ?? null }).catch(() => {});
    };

    /** 撤下玻璃：网页层回到实色（destroy=false 只隐藏，等下次同步复用） */
    const off = () => {
      if (!on) return;
      on = false;
      last = null;
      setNative(false);
      hide(false);
    };

    const tick = () => {
      raf = requestAnimationFrame(tick);
      // 系统要求降级：玻璃撤掉，实色兜底
      if (degraded()) {
        off();
        return;
      }
      const r = el.getBoundingClientRect();
      // 收起态的工具栏被 translate 推到画面外面了：不上报，也不让位
      if (r.width < 2 || r.height < 2 || r.bottom <= 0 || r.top >= view.innerHeight) {
        off();
        return;
      }
      const x = Math.round(r.left);
      const y = Math.round(r.top);
      const width = Math.round(r.width);
      const height = Math.round(r.height);
      const radius = radiusOf(el, height);
      const key = `${x},${y},${width},${height},${radius}`;
      if (!on) {
        on = true;
        // 先立起来：玻璃挂上之前元素不能还是实色，否则会闪一帧双底
        setNative(true);
      }
      if (key === last) return;
      last = key;
      void invoke("glass_rect_sync", { id, x, y, width, height, radius, windowLabel: windowLabel ?? null }).catch(
        () => {
          // 原生侧不可用（老系统、非 mac）：退回实色，不再每帧重试
          on = false;
          last = null;
          setNative(false);
        },
      );
    };

    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      if (on) {
        on = false;
        hide(true);
      }
      setNative(false);
    };
  }, [id, ref, active, windowLabel]);

  return native;
}
