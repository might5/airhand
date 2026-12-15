import { Fragment, type CSSProperties, type ReactNode, type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { applyFullscreen, closeTab, fmtCode } from "../lib/actions";
import { BUFFER_LEVELS } from "../lib/avsync";
import { api, MOUSE_MODES, type MouseMode, type Platform } from "../lib/api";
import { type MsgKey, t, useT } from "../lib/i18n";
import { DismissLevel, useDismiss } from "../lib/dismiss";
import { LocalFiles } from "../lib/files";
import { errorText, noticeText, problemText, sessionStateText } from "../lib/messages";
import { useNativeBar } from "../lib/nativeBar";
import { CODEC_LABEL, codecMark } from "../lib/presets";
import type { RemoteSession } from "../lib/session";
import { store, useSession, useSessionTitle, useStore, type TouchMode } from "../lib/store";
import { useTouchable } from "../lib/touchable";
import {
  IconChevron,
  IconInfo,
  IconClipboard,
  IconCompact,
  IconCpu,
  IconExpand,
  IconGamepad,
  IconGrip,
  IconLock,
  IconLogout,
  IconMonitor,
  IconMouse,
  IconPointer,
  IconPopIn,
  IconPopOut,
  IconPower,
  IconRefresh,
  IconRestoreBar,
  IconShield,
  IconShieldOff,
  IconSparklesTV,
  IconTouch,
  IconTrackpad,
  IconWarn,
} from "./Icons";
import { SETTINGS_MENU } from "../lib/menu";
import { FloatingBall } from "./FloatingBall";
import { Popover } from "./Popover";
import { QualityPanel, fmtKbps } from "./QualityPanel";
import { UnlockDialog, UnlockStatus } from "./UnlockDialog";

/** 把会话的 canvas 挂到当前位置（同一时刻只会挂在一个地方） */
export function CanvasHost({ s, interactive }: { s: RemoteSession; interactive: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current!;
    s.attach(el);
    s.setInteractive(interactive);
    if (interactive) s.focus();
    return () => {
      s.setInteractive(false);
      s.detach();
    };
  }, [s, interactive]);
  return <div ref={ref} className={`canvas-host ${interactive && s.scaleMode === "native" ? "native" : ""}`} />;
}

type Combo = { label: MsgKey; keys: string[] };

const WINDOWS_COMBOS: Combo[] = [
  { label: "combo.winStart", keys: ["MetaLeft"] },
  { label: "combo.altTab", keys: ["AltLeft", "Tab"] },
  { label: "combo.winD", keys: ["MetaLeft", "KeyD"] },
  { label: "combo.winE", keys: ["MetaLeft", "KeyE"] },
  { label: "combo.winR", keys: ["MetaLeft", "KeyR"] },
  { label: "combo.taskManager", keys: ["ControlLeft", "ShiftLeft", "Escape"] },
  { label: "combo.altF4", keys: ["AltLeft", "F4"] },
  { label: "combo.printScreen", keys: ["PrintScreen"] },
];

// Linux 桌面（GNOME / KDE 等）的常用快捷键
const LINUX_COMBOS: Combo[] = [
  { label: "combo.super", keys: ["MetaLeft"] },
  { label: "combo.altTab", keys: ["AltLeft", "Tab"] },
  { label: "combo.superD", keys: ["MetaLeft", "KeyD"] },
  { label: "combo.terminal", keys: ["ControlLeft", "AltLeft", "KeyT"] },
  { label: "combo.altF2", keys: ["AltLeft", "F2"] },
  { label: "combo.superL", keys: ["MetaLeft", "KeyL"] },
  { label: "combo.altF4", keys: ["AltLeft", "F4"] },
  { label: "combo.printScreen", keys: ["PrintScreen"] },
];

// macOS 的常用快捷键（Command 键在对方那边就是 MetaLeft）
const MAC_COMBOS: Combo[] = [
  { label: "combo.cmdTab", keys: ["MetaLeft", "Tab"] },
  { label: "combo.spotlight", keys: ["MetaLeft", "Space"] },
  { label: "combo.missionControl", keys: ["ControlLeft", "ArrowUp"] },
  { label: "combo.forceQuit", keys: ["MetaLeft", "AltLeft", "Escape"] },
  { label: "combo.cmdQ", keys: ["MetaLeft", "KeyQ"] },
  { label: "combo.lockMac", keys: ["ControlLeft", "MetaLeft", "KeyQ"] },
  { label: "combo.screenshotMac", keys: ["MetaLeft", "ShiftLeft", "Digit5"] },
];

/** 被控端平台对应的快捷键。hello 之前不知道平台，按系统名称猜（Windows 报告 "Windows 11 ..."，macOS 报告 "macOS 15.3"） */
const combosFor = (platform: Platform | null, os: string) => {
  if (platform === "mac") return MAC_COMBOS;
  if (platform === "linux") return LINUX_COMBOS;
  if (platform === "windows") return WINDOWS_COMBOS;
  return os === "" || /windows/i.test(os) ? WINDOWS_COMBOS : /^macos/i.test(os) ? MAC_COMBOS : LINUX_COMBOS;
};

/** 工具栏上能展开的菜单。画质并进了「声音与画质」（audio），麦克风、光标都在别的菜单里，
 * 这里不留已经没有入口的项：类型里还留着的成员，编译器不会提醒它早就没人打开 */
type Menu =
  | null
  | "input"
  | "display"
  | "clipboard"
  | "audio"
  | "privacy"
  | "power"
  | "sessions";

/** 鼠标模式的图标（工具栏的鼠标按钮显示现在的） */
const MOUSE_ICONS: Record<MouseMode, typeof IconMouse> = { auto: IconMouse, desktop: IconPointer, game: IconGamepad };
/** 触摸方式（见 store 的 touchMode）：自动 / 触摸板 / 触屏 */
const TOUCH_MODES: TouchMode[] = ["auto", "trackpad", "touch"];

/** 顶端热区的高度（和 .hot-edge 一致） */
const HOT_EDGE = 6;
/** 鼠标从这个高度以内移出网页，也算移到了顶端（例如 macOS 的菜单栏常驻、带刘海的屏幕，网页顶端上面还有一条） */
const LEAVE_TOP = 48;
/**
 * 工具栏周围这一圈内不收起：跨过热区和工具栏之间的空隙；macOS 上的网页版全屏时鼠标碰到顶端，
 * 系统菜单栏和浏览器的工具栏会滑下来盖住工具栏，鼠标往下移出它们时还在这一圈里
 * （桌面版全屏时菜单栏不出现，见 src-tauri/src/fullscreen.rs）
 */
const KEEP_NEAR = 32;

/**
 * 全屏时悬浮工具栏的显示 / 收起。不用 CSS :hover：macOS 的系统菜单栏盖住顶端时网页就不算悬停了，
 * 工具栏会马上收起。这里只在鼠标明确离开（在网页里移到了工具栏附近以外）时才收起。
 * `win`：工具栏在哪个窗口里（弹出窗口的工具栏也用它，见 PopoutView）
 */
export function useToolbarReveal(active: boolean, toolbar: RefObject<HTMLElement | null>, win: Window = window) {
  // 全屏中切换到别的连接时会重新挂载，这时鼠标还在工具栏上：先显示
  const [revealed, setRevealed] = useState(active);
  const shown = useRef(active);
  useEffect(() => {
    const set = (v: boolean) => {
      shown.current = v;
      setRevealed(v);
    };
    if (!active) {
      set(false);
      return;
    }
    const near = (x: number, y: number) => {
      const r = toolbar.current?.getBoundingClientRect();
      return !!r && x >= r.left - KEEP_NEAR && x <= r.right + KEEP_NEAR && y <= r.bottom + KEEP_NEAR;
    };
    const onPointer = (e: PointerEvent) => {
      // 按着键拖动时（例如把远程的窗口拖到顶端）不弹出；触摸屏点一下顶端也能弹出
      if (e.clientY <= HOT_EDGE && (e.buttons === 0 || e.type === "pointerdown")) set(true);
      else if (shown.current && !near(e.clientX, e.clientY)) set(false);
    };
    const onLeave = (e: MouseEvent) => {
      if (e.relatedTarget) return; // 还在网页里
      set(e.clientY <= LEAVE_TOP && e.buttons === 0);
    };
    const doc = win.document;
    win.addEventListener("pointermove", onPointer);
    win.addEventListener("pointerdown", onPointer);
    doc.addEventListener("mouseout", onLeave);
    return () => {
      win.removeEventListener("pointermove", onPointer);
      win.removeEventListener("pointerdown", onPointer);
      doc.removeEventListener("mouseout", onLeave);
    };
  }, [active, toolbar, win]);
  return revealed;
}

/** 设备名被压缩时的保底宽度（像素）：圆点 + 两三个字，再窄就认不出是哪台机器了 */
const MIN_NAME_W = 96;
/** 地址栏胶囊的左右内边距（13px×2）、边框（1px×2）合计，以及设备名与统计项之间的间距（对齐 styles.css 的 .addr） */
const ADDR_PAD = 28;
const ADDR_GAP = 10;

/** 一个统计项的两套文案：dense 只写数值与单位，rich 带描述（大屏放得下时才用） */
type StatItem = { key: string; must?: boolean; dense: ReactNode; rich: ReactNode };

/** 工具栏一行之内的适配结果 */
type BarFit = {
  /** 当前藏起来的统计项 */
  off: string[];
  /** 统计项用丰富文案（大屏）还是紧凑文案 */
  rich: boolean;
  /** 被收进收纳区的按钮：按 DOM 顺序从最左端开始收，右端的电源、收纳按钮钉住不动 */
  hidden: string[];
};

/** 工具栏适配：一行之内决定「统计项藏哪几项、用紧凑还是丰富文案、按钮从哪一端收走哪几个」。
 *
 *  让位顺序（先到后）：
 *  ① 统计项从右往左逐个藏：直连/中转 → 编码软硬 → 码率/分辨率，
 *     直到这一行只剩帧率和延迟，同时设备名压到保底宽度；
 *  ② 这时还塞不下，才开始收工具栏按钮：左端先收（学 macOS 菜单栏，右端钉住）。
 *  ③ 展开收纳区时按钮全部回到这一行、向左侧铺开挤占信息栏，绝不下弹成第二块面板。
 *  宽度全部实测：`.addr-mirror` / `.tb-mirror` 是两份不可见、不占位的同一批内容，
 *  量出来就是各自的固有宽度；真实布局交给 flex，这里只判断「塞不塞得下」。
 *  任何宽度下都不换行：装不下就让位，所以工具栏永远只有一行。
 */
function useBarFit(refs: {
  bar: RefObject<HTMLElement | null>;
  name: RefObject<HTMLElement | null>;
  stats: RefObject<HTMLDivElement | null>;
  statsMirror: RefObject<HTMLDivElement | null>;
  tools: RefObject<HTMLDivElement | null>;
  toolsMirror: RefObject<HTMLDivElement | null>;
  toolsOpen: boolean;
  /** 设备名、按钮集合、语言等变化时重算（refs 本身是稳定的，指望不上它们触发） */
  sig: string;
}): BarFit {
  const { bar, name, stats, statsMirror, tools, toolsMirror, toolsOpen, sig } = refs;
  const [fit, setFit] = useState<BarFit>({ off: [], rich: false, hidden: [] });

  const run = useCallback(() => {
    const barEl = bar.current;
    const sm = statsMirror.current;
    const tm = toolsMirror.current;
    const toolsEl = tools.current;
    const statsEl = stats.current;
    if (!barEl || !sm || !tm || !toolsEl || !statsEl) return;
    const cs = getComputedStyle(barEl);
    // 一行能用的总宽（不含工具栏自己的左右内边距）
    const sliceW = barEl.clientWidth - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0);
    const barGap = parseFloat(cs.columnGap) || 0;
    if (sliceW <= 0) return;

    // 统计项两套文案各自的固有宽度
    const statsGap = parseFloat(getComputedStyle(sm).columnGap) || 0;
    const sets: Record<"dense" | "rich", { key: string; w: number; must: boolean }[]> = { dense: [], rich: [] };
    for (const k of Array.from(sm.children) as HTMLElement[]) {
      const mode = k.dataset.mode === "rich" ? "rich" : "dense";
      sets[mode].push({ key: k.dataset.key || "", w: k.getBoundingClientRect().width, must: k.dataset.must === "1" });
    }
    /** 必须项（只剩帧率、延迟）合起来多宽：信息栏压到底也留着这两项 */
    const mustW = (list: { w: number; must: boolean }[]) => {
      let n = 0;
      for (const it of list) if (it.must) n += (n > 0 ? statsGap : 0) + it.w;
      return n;
    };

    // 按钮的固有宽度：镜像里跟真实那一行同规则（宽屏带文字标签，窄屏只有图标）
    const toolsGap = parseFloat(getComputedStyle(tm).columnGap) || 0;
    const wid = new Map<string, number>();
    for (const k of Array.from(tm.children) as HTMLElement[]) wid.set(k.dataset.key || "", k.getBoundingClientRect().width);
    const order = Array.from(toolsEl.querySelectorAll<HTMLElement>("[data-tool]")).map((el) => el.dataset.tool || "");
    const moreW = wid.get("__more") || 32;
    /** 留下最后 keep 个按钮时，按钮区（含左端的收纳按钮）占多宽。
     *  学 macOS 菜单栏：右端钉住不动，放不下就从左端逐个收走，展开时再向左铺出来 */
    const toolsW = (keep: number) => {
      let total = 0;
      for (let i = order.length - keep; i < order.length; i++) {
        if (i < 0) continue;
        total += (total > 0 ? toolsGap : 0) + (wid.get(order[i]) || 0);
      }
      if (keep < order.length) total += (total > 0 ? toolsGap : 0) + moreW;
      return total;
    };
    /** 地址栏内部（设备名 + 统计项）能分到多宽 */
    const room = (keep: number) => sliceW - barGap - toolsW(keep) - ADDR_PAD;
    /** 按可用宽塞统计项：必须项先落位，其余按顺序从左往右，一旦塞不下右边的一起让位 */
    const pack = (list: { key: string; w: number; must: boolean }[], avail: number) => {
      let used = 0;
      let blocked = false;
      const off: string[] = [];
      for (const it of list) {
        if (it.must) {
          used += (used > 0 ? statsGap : 0) + it.w;
          continue;
        }
        if (!blocked && used + statsGap + it.w <= avail) {
          used += statsGap + it.w;
          continue;
        }
        blocked = true;
        off.push(it.key);
      }
      return { used, off, shown: list.length - off.length };
    };

    // ① 常态：先压信息栏——统计项一路藏到只剩帧率、延迟，设备名压到保底宽；
    //    连这样都还塞不下，才开始收按钮（从左端收），直到放得下
    let keep = 0;
    for (let k = order.length; k >= 0; k--) {
      keep = k;
      if (MIN_NAME_W + ADDR_GAP + mustW(sets.dense) <= room(k)) break;
    }
    const normalRoom = room(keep);
    // 设备名还可以再让出来的宽度：短名字本来就没多少可抢，所以这里不会来回抖动
    const nameNat = name.current ? name.current.scrollWidth : 0;
    const cap = normalRoom + Math.max(0, nameNat - MIN_NAME_W);
    const densePack = pack(sets.dense, cap);
    const richPack = sets.rich.length ? pack(sets.rich, cap) : densePack;
    // 大屏用带描述的那套：只要必须项也装得下、能显示的项不比重紧文案少
    const useRich = richPack.shown >= densePack.shown && mustW(sets.rich) <= cap && richPack.shown > 0;

    let next: BarFit = {
      off: useRich ? richPack.off : densePack.off,
      rich: useRich,
      // 收走的永远是最左端那几个：右端（电源、收纳按钮）钉住不动
      hidden: order.slice(0, order.length - keep),
    };
    let floor = useRich ? richPack.used : densePack.used;

    // ② 展开收纳区：收起来的按钮全部回到这一行，从右端往左铺开，左侧信息栏整段让位
    //    （统计项全藏、设备名随便压），不管多窄都只挤这一行，绝不下弹成第二块面板。
    if (toolsOpen) {
      next = { off: sets.dense.map((it) => it.key), rich: false, hidden: [] };
      floor = 0;
    }

    // flex 靠这个地板把宽度从设备名身上拿走，统计项才不会被压成一根线
    const floorPx = floor > 0 ? `${Math.ceil(floor)}px` : "";
    if (statsEl.style.minWidth !== floorPx) statsEl.style.minWidth = floorPx;

    setFit((prev) =>
      prev.off.join("\u0000") === next.off.join("\u0000") &&
      prev.rich === next.rich &&
      prev.hidden.join("\u0000") === next.hidden.join("\u0000")
        ? prev
        : next,
    );
  }, [bar, name, stats, statsMirror, tools, toolsMirror, toolsOpen, sig]);

  useLayoutEffect(() => run(), [run]);
  useLayoutEffect(() => {
    // 只盯工具栏宽度和两份镜像的宽度：改 stats 的 min-width 不会反过来动它们，不会自触发死循环
    const els = [bar.current, statsMirror.current, toolsMirror.current].filter((el): el is HTMLElement => !!el);
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", run);
      return () => window.removeEventListener("resize", run);
    }
    const ro = new ResizeObserver(() => run());
    for (const el of els) ro.observe(el);
    return () => ro.disconnect();
  }, [run]);
  return fit;
}

export function SessionView({ s }: { s: RemoteSession }) {
  // 订阅语言切换（文案直接用导入的 t）
  useT();
  useSession(s);
  const immersive = useStore((st) => st.immersive);
  const multi = useStore((st) => st.sessions.length > 1);
  const title = useSessionTitle(s);
  // 工具栏上这些菜单和标题栏的设置 / 服务器详情共用一个开关（store 的 openMenu，全应用一份）：
  // 同一时刻只允许一个展开，点另一个按钮时先前那个先收回，不会几块面板一起浮在画面上
  const menu = useStore((st) => st.openMenu) as Menu;
  // 设置面板开着的时候画面不接键鼠：面板里的输入、Esc、Cmd+, 都留在自己这边（见 SettingsHost）
  const settingsPanelOpen = useStore((st) => st.openMenu === SETTINGS_MENU);
  const setMenu = (m: Menu | ((cur: Menu) => Menu)) => {
    const cur = store.get().openMenu as Menu;
    store.setOpenMenu(typeof m === "function" ? m(cur) : m);
  };
  /** 电源菜单里点了「断开连接」：先亮成确认态，再点一次才真的断开 */
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  /** 被控端是桌面系统（mac / Windows / Linux）时才能在菜单里让对方重建一次采集 */
  const canRebuildScreen =
    s.hostPlatform === "mac" || s.hostPlatform === "windows" || s.hostPlatform === "linux";
  const [toast, setToast] = useState<string | null>(null);
  /** 正在往画面上拖文件 */
  const [dropping, setDropping] = useState(false);
  // 对方要求配对码、或者对方的身份变了（要重新配对）时输入的配对码
  const [pairing, setPairing] = useState("");
  const needsPairing =
    s.state === "closed" &&
    (s.closedReason?.kind === "pairingRequired" ||
      s.closedReason?.kind === "pairingFailed" ||
      s.closedReason?.kind === "pairingUnavailable" ||
      s.closedReason?.kind === "hostKeyChanged");
  const toolbarRef = useRef<HTMLElement>(null);
  const reveal = useToolbarReveal(immersive, toolbarRef);

  // 信息栏只有一行：宽度不够时先丢 直连/中转 → 编码软硬 → 码率/分辨率，再把设备名压短，
  // 最后才把左侧按钮逐个收进收纳区（右端的电源、收纳按钮钉住不动）
  const nameRef = useRef<HTMLSpanElement>(null);
  const statsRef = useRef<HTMLDivElement>(null);
  const statsMirrorRef = useRef<HTMLDivElement>(null);
  const toolsRef = useRef<HTMLDivElement>(null);
  const toolsMirrorRef = useRef<HTMLDivElement>(null);
  const toolsRightRef = useRef<HTMLDivElement>(null);
  /** 收纳区展开：收起来的按钮全部回到这一行；窄到这一行放不下时，按钮浮成工具栏下方的一块面板 */
  const [toolsOpen, setToolsOpen] = useState(false);
  const bar = useBarFit({
    bar: toolbarRef,
    name: nameRef,
    stats: statsRef,
    statsMirror: statsMirrorRef,
    tools: toolsRef,
    toolsMirror: toolsMirrorRef,
    toolsOpen,
    // 名字、按钮集合、文案变了要重算（refs 是稳定的，指望不上它们触发）
    sig: `${title}|${s.allDisplays}|${s.displays.length}|${s.privacyState !== null}|${s.encoder ? `${s.encoder.codec}${s.encoder.name}` : ""}|${s.hostPlatform}`,
  });
  // 点外面、按 Esc 收起收纳区（和别的菜单一致）
  useEffect(() => {
    if (!toolsOpen) return;
    const out = (e: PointerEvent) => {
      const box = toolsRightRef.current;
      if (box && !box.contains(e.target as Node)) setToolsOpen(false);
    };
    // 推迟一轮：点收纳按钮的那次点击不算「点外面」
    const timer = window.setTimeout(() => window.addEventListener("pointerdown", out), 0);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("pointerdown", out);
    };
  }, [toolsOpen]);
  // Esc / 返回键先收收纳区（它比上面的弹出层浅，见 lib/dismiss.ts）
  useDismiss("session-tools", toolsOpen, DismissLevel.bar, () => setToolsOpen(false));
  // 专注模式：工具栏默认收着，点悬浮球才出来；菜单开着的时候不收起（见下面的 CSS :has(.popover)）
  const compact = useStore((st) => st.chrome === "compact");
  /** 手指点过屏幕的会话里，鼠标菜单里还有触摸方式（见 lib/touchable.ts），手机被控端也要留着这个入口 */
  const touchable = useTouchable();
  // 工具栏浮在画面上：全屏、专注模式，以及窗口模式（窗口模式由右上角齿轮旁的按钮控制展开 / 收起）。
  // 三种模式一律走绝对定位的浮条（见 styles.css 的 .session-view.bar-overlay / .float-bar .toolbar）：
  // 画面那一块永远是「没有工具栏」时的尺寸，展开 / 收起只是把工具栏平移进出画面，
  // 不占高度、不裁画面，远端不会被拉着重新适配
  const overlay = immersive || compact;
  const floatBar = !overlay;
  const barShown = useStore((st) => st.barShown);
  // 浮在画面上的工具栏到底多高：宽窗口是一行（46px），窄窗口折成两行就更高。
  // 画面顶部的提示列按这个实测值往下让（见 styles.css 的 `--top-safe`），
  // 写死 46px 的话窄窗口一折行，提示又被那条信息栏压住
  const [barHeight, setBarHeight] = useState(0);
  useLayoutEffect(() => {
    const el = toolbarRef.current;
    if (!el) {
      setBarHeight(0);
      return;
    }
    // 收起态工具栏只是被平移到画面外面，高度照量（要的就是它展开后的高度）
    const measure = () => setBarHeight(el.offsetHeight);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [overlay, floatBar]);
  const [barOpen, setBarOpen] = useState(false);
  // 窗口模式看设置里的偏好（右上角按钮切换）；全屏看鼠标有没有碰到顶端；专注模式看悬浮球
  const shown = overlay ? (immersive ? reveal : barOpen) : barShown;
  // 工具栏浮条 / 沉浸工具条：macOS 上这一条整块交给原生画——材质 + 图标 + 文字（见 lib/nativeBar.ts）。
  // 为什么不是 nativeGlass：玻璃挂在 webview 之下时被舞台实底挡住，透不出来；改成玻璃压在网页之上以后，
  // 网页画的按钮文字会被材质糊掉，所以这一条的图标和文字也必须由原生画。
  // 只有真的露出来的时候才挂——收起时那条被平移到画面外面去了，原生侧不该跟过去
  const toolbarNative = useNativeBar("session-bar", toolbarRef, shown);
  // 菜单关掉后键盘回到远程画面（例如按 Esc 关掉画质面板后接着打字）
  const closeMenu = useCallback(() => {
    setMenu(null);
    setConfirmDisconnect(false);
    s.focus();
  }, [s]);
  const toggleMenu = (m: Menu) => {
    setConfirmDisconnect(false);
    setMenu((cur) => (cur === m ? null : m));
  };

  // 专注模式：按 Esc 收起工具栏，接着就能直接操作远程画面
  // 专注模式：Esc 收起工具栏，接着就能直接操作远程画面（键盘还给远程，见 closeMenu）
  useDismiss("session-focus-bar", compact && barOpen, DismissLevel.bar, () => {
    setBarOpen(false);
    closeMenu();
  });

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 2400);
    return () => clearTimeout(t);
  }, [toast]);

  // 第一次锁定鼠标时（自动模式里被控端隐藏光标、进入游戏模式）提示怎么放开：
  // 全屏时 Esc 发给了对方，指针也碰不到顶端叫出工具栏
  const pointerLocked = s.pointerLocked;
  const lockHinted = useRef(false);
  useEffect(() => {
    if (!pointerLocked || lockHinted.current) return;
    lockHinted.current = true;
    setToast(t("session.mouseLocked"));
  }, [pointerLocked]);

  // 三种显示模式互斥，工具栏上三个按钮按「专注 → 窗口 → 全屏」排，点哪个切到哪个，当前那个高亮
  const viewMode: "focus" | "window" | "fullscreen" = immersive ? "fullscreen" : compact ? "focus" : "window";
  const setViewMode = async (mode: "focus" | "window" | "fullscreen") => {
    if (mode === viewMode) return;
    setMenu(null);
    // 离开全屏：先把原生窗口全屏退掉，再改标签栏 / 工具栏的形态
    if (immersive && mode !== "fullscreen") {
      store.setImmersive(false);
      await applyFullscreen(false);
    }
    if (mode === "focus") {
      store.setChrome("compact");
      setBarOpen(false);
    } else {
      store.setChrome("full");
      if (mode === "window") {
        // 窗口模式：工具栏回到窗口里的那一条，切过来就展开，不然点了像没反应
        store.setBarShown(true);
      } else {
        store.setImmersive(true);
        await applyFullscreen(true);
      }
    }
    s.focus();
  };

  const typeClipboard = async () => {
    try {
      const text = await api.localClipboardText();
      if (!text) return setToast(t("session.noClipboard"));
      s.sendText(text);
      setToast(t("session.typed", { n: text.length }));
    } catch (e) {
      setToast(errorText(e));
    }
    s.focus();
  };

  const st = s.stats;
  const live = s.state === "live";
  /** 过场还在等画面（连接中，或者刚连上但第一帧还没画上屏）：球里不摆方向和尺寸 */
  const connecting = !live || !s.painted;
  // 过场是不是"还在等画面"：首帧没到，或者首帧刚上来还没稳住（建屏期间画面区域还会变几回，
  // 见 RemoteSession.firstStable）。这两种都不写尺寸、不摆横竖屏图标，文案就是"等待画面…"
  const waitingFrame = !live || !s.painted || !s.firstStable;
  const MouseIcon = MOUSE_ICONS[s.mouseMode];
  // 同时看着好几个显示器（多屏）
  const showingAll = s.allDisplays && s.shown.length > 1;
  const rtt = st.rttMs != null ? Math.round(st.rttMs) : null;
  const rttClass = rtt == null ? "" : rtt < 60 ? "good" : rtt < 150 ? "ok" : "bad";

  /** 地址栏统计项：数组顺序 = 从左到右的显示顺序 = 从右往左的让位优先级（末尾的先让）。
   *  让位次序（窗口由宽到窄）：直连/中转 → 编码软硬 → 码率/分辨率 → 设备名被压短，最后才收工具栏按钮。
   *  must 只留帧率、延迟两项：信息栏先一路压到只剩这两项（名字同时被压短），压不动了才开始收按钮。
   *  每项备两套文案：dense 只写数值与单位，rich 带描述——大屏放得下就用 rich，别让前面空一片。 */
  const statItems: StatItem[] = [];
  if (live) {
    statItems.push(
      { key: "fps", must: true, dense: <>{Math.round(st.fps)} fps</>, rich: <>{t("session.statFps", { n: Math.round(st.fps) })}</> },
      {
        key: "rtt",
        must: true,
        dense: <span className={`rtt ${rttClass}`}>{rtt != null ? `${rtt} ms` : "— ms"}</span>,
        rich: <span className={`rtt ${rttClass}`}>{t("session.statRtt", { n: rtt ?? "—" })}</span>,
      },
      { key: "kbps", dense: <>{fmtKbps(st.kbps)}</>, rich: <>{t("session.statKbps", { v: fmtKbps(st.kbps) })}</> },
    );
    if (st.width > 0) {
      statItems.push({
        key: "res",
        dense: <span className="muted">{st.width}×{st.height} px</span>,
        rich: <span className="muted">{t("session.statRes", { w: st.width, h: st.height })}</span>,
      });
    }
    if (s.encoder) {
      const enc = s.encoder;
      // 硬 / 软标识排在码率、分辨率之后：让位次序是 直连/中转 → 编码软硬 → 码率/分辨率
      // 紧凑文案用一个字，大屏换成完整的「硬件编码」
      const tag = (body: ReactNode) => (
        <span className={`tag ${enc.hardware ? "hw" : ""}`} title={enc.name}>
          <IconCpu size={13} />
          <span className="tag-text">{body}</span>
        </span>
      );
      statItems.push({
        key: "codec",
        dense: tag(
          <>
            {CODEC_LABEL[enc.codec]}{" "}
            <span className={enc.hardware ? "codec-hw" : "codec-sw"}>{codecMark(enc.hardware)}</span>
          </>,
        ),
        rich: tag(`${CODEC_LABEL[enc.codec]} ${t(enc.hardware ? "session.hwEncoding" : "session.swEncoding")}`),
      });
    }
    if (st.width > 0) {
      statItems.push({
        key: "path",
        dense: (
          <span className="muted" title={t("session.pathTitle")}>
            {st.direct ? t("session.direct") : t("session.relayed")}
          </span>
        ),
        rich: (
          <span className="muted" title={t("session.pathTitle")}>
            {st.direct ? t("session.directFull") : t("session.relayedFull")}
          </span>
        ),
      });
    }
    if (s.syncActive && s.syncStats.videoDelayMs >= 5) {
      const ms = Math.round(s.syncStats.videoDelayMs);
      statItems.push({
        key: "sync",
        dense: (
          <span className="muted" title={t("session.syncTitle")}>
            {t("session.sync", { ms })}
          </span>
        ),
        rich: (
          <span className="muted" title={t("session.syncTitle")}>
            {t("session.syncFull", { ms })}
          </span>
        ),
      });
    }
  }

  /** 被收进收纳区的按钮：先藏起来，展开时整排铺回这一行（从右往左压过去，永远只有一行） */
  const toolOff = (key: string) => (bar.hidden.includes(key) ? "tb-off" : "");

  return (
    <div
      className={`session-view ${immersive ? "immersive" : ""} ${overlay ? "bar-overlay" : "float-bar"} ${floatBar && !barShown ? "bar-hidden" : ""}`}
      style={barHeight > 0 ? ({ "--bar-h": `${barHeight}px` } as CSSProperties) : undefined}
    >
      {immersive && <div className="hot-edge" />}
      <header ref={toolbarRef} className={`toolbar ${shown ? "revealed" : ""} ${toolbarNative ? "native" : ""}`}>
        {/* 像浏览器的地址栏：连的是哪台、现在怎么样 */}
        <div className={`addr ${overlay && multi ? "has-switch" : ""}`}>
          {overlay && multi ? (
            // 全屏时看不到标签栏：在这里切换到其它连接
            <div className="menu-anchor addr-switch" data-tool="sessions">
              <button
                className={`addr-title switcher ${menu === "sessions" ? "on" : ""}`}
                title={t("session.switchSession")} aria-label={t("session.switchSession")}
                onClick={() => toggleMenu("sessions")}
              >
                <span className={`dot ${s.state}`} />
                <span className="host" ref={nameRef}>{title}</span>
                <IconChevron size={14} />
              </button>
              {menu === "sessions" && <SessionSwitcher current={s} onClose={closeMenu} />}
            </div>
          ) : (
            <div className="addr-title">
              <span className={`dot ${s.state}`} />
              <span className="host" ref={nameRef}>{title}</span>
            </div>
          )}
          {/* 状态条上不显示控制码（安全码 / 六位数字码），其余运行信息照旧：帧率、延迟、码率、
              编码软硬标识、分辨率、直连/中转、音画同步延迟（Web / iOS / Android / TV 统一策略）。
              顺序即优先级：越靠右越先被藏。窗口由宽到窄依次让掉 直连/中转 → 编码软硬 → 码率/分辨率，
              设备名压短之后才轮到右侧按钮收进收纳区；只有帧率、延迟任何宽度下都在。
              断开、重连、连接中这类状态文字必须留着，否则出问题看不出原因。 */}
          <div className={`addr-stats ${bar.rich ? "rich" : ""}`} ref={statsRef}>
            {live ? (
              // 两套文案都渲染，靠 CSS 显示其中一套：这样换文案时高度、间距都不跳
              statItems.map((it) => (
                <span key={it.key} className={bar.off.includes(it.key) ? "stat-off" : undefined}>
                  <span className="stat-dense">{it.dense}</span>
                  <span className="stat-rich">{it.rich}</span>
                </span>
              ))
            ) : (
              <span className="muted">{sessionStateText(s)}</span>
            )}
          </div>
          {/* 量固有宽度用：脱离文档流、不可见，只让 useBarFit 拿到每一项「本来要多宽」（两套文案各量一次） */}
          <div className="addr-mirror" aria-hidden="true" ref={statsMirrorRef}>
            {statItems.map((it) => (
              <Fragment key={it.key}>
                <span data-key={it.key} data-mode="dense" data-must={it.must ? "1" : undefined}>
                  {it.dense}
                </span>
                <span data-key={it.key} data-mode="rich" data-must={it.must ? "1" : undefined}>
                  {it.rich}
                </span>
              </Fragment>
            ))}
          </div>
        </div>

        <div className={`tb-right ${toolsOpen ? "tools-open" : ""}`} ref={toolsRightRef}>
          {/* 收纳按钮：钉在最左端（学 macOS 菜单栏：右边不动，塞不下的从左边收走）。
              收着的时候它躺在按钮组左边，点一下把收起来的按钮从左边铺回这一行，再点收起 */}
          <div className={`menu-anchor tb-more ${bar.hidden.length > 0 || toolsOpen ? "" : "hide"}`} data-tool="__more">
            <button
              className={`tb-btn icon ${toolsOpen ? "on" : ""}`}
              title={toolsOpen ? t("session.toolsLess") : t("session.toolsMore", { n: bar.hidden.length })} aria-label={toolsOpen ? t("session.toolsLess") : t("session.toolsMore", { n: bar.hidden.length })}
              onClick={() => {
                setMenu(null);
                setToolsOpen((v) => !v);
              }}
            >
              {/* 箭头指的就是展开方向：收着时朝左（提示「向左铺开」），铺开后朝右（提示「收回右侧」）。
                  原来朝下 / 朝上，看着像会向下弹出一块面板，其实这一排永远只在同一行里向左铺 */}
              <IconChevron size={16} style={{ transform: toolsOpen ? "rotate(-90deg)" : "rotate(90deg)" }} />
            </button>
          </div>
          <div className="tb-tools" ref={toolsRef}>
            {s.displays.length > 1 && (
              <div className={`menu-anchor ${toolOff("display")}`} data-tool="display">
                <button className="tb-btn" onClick={() => toggleMenu("display")} title={t("session.switchDisplay")} aria-label={t("session.switchDisplay")}>
                  <IconMonitor size={17} />
                  <span>
                    {showingAll ? t("session.allDisplays") : t("session.display", { n: s.currentDisplay + 1 })}
                  </span>
                  <IconChevron size={14} />
                </button>
                {menu === "display" && (
                  <Dropdown onClose={closeMenu} className="display-menu">
                    {s.displays.map((d) => {
                      const popped = s.isPopped(d.index);
                      const canPop = s.canPopOut(d.index);
                      return (
                        <div key={d.index} className="dd-row">
                          <button
                            className={`dd-item ${(showingAll ? s.shown.includes(d.index) : d.index === s.currentDisplay) ? "active" : ""}`}
                            onClick={() => {
                              // 点一个显示器：只看它；它在单独的窗口里时切到那个窗口
                              if (popped) {
                                setMenu(null);
                                s.focusPopout(d.index);
                                return;
                              }
                              s.selectDisplay(d.index);
                              closeMenu();
                            }}
                          >
                            <span>
                              {t("session.display", { n: d.index + 1 })}
                              {d.primary ? t("session.primary") : ""}
                              {popped && <span className="muted small block">{t("session.inWindow")}</span>}
                            </span>
                            <span className="muted small">
                              {d.width}×{d.height}
                            </span>
                          </button>
                          {(popped || canPop) && (
                            // 放到单独的窗口里 / 放回来（要在点击里开窗口：浏览器只在用户操作里让开）
                            <button
                              className="dd-icon"
                              title={popped ? t("session.popIn") : t("session.popOut")} aria-label={popped ? t("session.popIn") : t("session.popOut")}
                              onClick={() => {
                                if (popped) {
                                  s.dockDisplay(d.index);
                                  closeMenu();
                                } else {
                                  setMenu(null);
                                  if (!s.popOut(d.index)) setToast(t("session.popOutFailed"));
                                }
                              }}
                            >
                              {popped ? <IconPopIn size={16} /> : <IconPopOut size={16} />}
                            </button>
                          )}
                        </div>
                      );
                    })}
                    {s.canShowAll && (
                      <>
                        <div className="dd-sep" />
                        <label className="dd-item toggle">
                          <span>
                            {t("session.showAll")}
                            <span className="muted small block">{t("session.showAllHint")}</span>
                            {s.displays.length > s.maxStreams && (
                              <span className="muted small block">{t("session.showAllLimit", { n: s.maxStreams })}</span>
                            )}
                          </span>
                          <input
                            type="checkbox"
                            className="switch"
                            checked={s.allDisplays}
                            onChange={(e) => {
                              s.setAllDisplays(e.target.checked);
                              s.focus();
                            }}
                          />
                        </label>
                        <div className="dd-foot muted small">{t("session.popOutHint")}</div>
                      </>
                    )}
                  </Dropdown>
                )}
              </div>
            )}

            <div className={`menu-anchor ${toolOff("clipboard")}`} data-tool="clipboard">
              <button
                className={`tb-btn icon ${menu === "clipboard" ? "on" : ""}`}
                title={t("session.clipboard")} aria-label={t("session.clipboard")}
                onClick={() => toggleMenu("clipboard")}
              >
                <IconClipboard size={17} />
                {s.clipboardSync && <span className="tb-dot" />}
              </button>
              {menu === "clipboard" && (
                <Dropdown onClose={closeMenu}>
                  <label className="dd-item toggle">
                    <Hint
                      text={t("session.clipSync")}
                      hint={`${t(api.kind === "web" ? "session.clipSyncHintWeb" : "session.clipSyncHint")} · ${
                        t(api.kind === "web" ? "session.clipFilesHintWeb" : "session.clipFilesHint")
                      }`}
                    />
                    <input
                      type="checkbox"
                      className="switch"
                      checked={s.clipboardSync}
                      onChange={(e) => s.setClipboardSync(e.target.checked)}
                    />
                  </label>
                  <button
                    className="dd-item"
                    onClick={() => {
                      closeMenu();
                      void typeClipboard();
                    }}
                  >
                    <Hint text={t("session.clipType")} hint={t("session.clipTypeHint")} />
                  </button>
                </Dropdown>
              )}
            </div>

            <div className={`menu-anchor ${toolOff("audio")}`} data-tool="audio">
              <button
                className={`tb-btn icon ${menu === "audio" ? "on" : ""}`}
                title={
                  s.micEnabled
                    ? `${t("session.av")} · ${s.audioEnabled ? t("session.sound") : t("session.soundMuted")} · ${t("session.micOn")}`
                    : `${t("session.av")} · ${s.audioEnabled ? t("session.sound") : t("session.soundMuted")}`
                } aria-label={
                  s.micEnabled
                    ? `${t("session.av")} · ${s.audioEnabled ? t("session.sound") : t("session.soundMuted")} · ${t("session.micOn")}`
                    : `${t("session.av")} · ${s.audioEnabled ? t("session.sound") : t("session.soundMuted")}`
                }
                onClick={() => toggleMenu("audio")}
              >
                <IconSparklesTV size={17} />
                {s.micEnabled && <MicBadge s={s} />}
                {s.audioEnabled && s.audioError !== null ? (
                  <span className="tb-dot warn" />
                ) : s.audioEnabled ? (
                  s.avSync && <span className="tb-dot" />
                ) : (
                  <span className="tb-dot off" />
                )}
              </button>
              {menu === "audio" && (
                <Dropdown onClose={closeMenu} className="audio-menu av-menu">
                  <label className="dd-item toggle">
                    <Hint text={t("session.playSound")} hint={audioHint(s)} warn={s.audioError !== null} />
                    <input
                      type="checkbox"
                      className="switch"
                      checked={s.audioEnabled}
                      onChange={(e) => s.setAudioEnabled(e.target.checked)}
                    />
                  </label>
                  {/* 麦克风紧跟播放：听 → 说 → 对齐 → 缓冲，和 iOS 那颗「声音与画质」面板同一顺序。
                      说明全部收进标题后的 ⓘ（悬停看），菜单里一行一项；出问题时那行提示照样显示 */}
                  {(s.micState !== null && s.micState !== "unsupported") || s.muteLocal !== null ? (
                    <>
                      <div className="dd-sep" />
                      {s.micState !== null && s.micState !== "unsupported" && (
                        <>
                          <div className="dd-title pop-title">{t("session.mic")}</div>
                          <label className="dd-item toggle">
                            <Hint text={t("mic.send")} hint={micHint(s)} warn={micProblem(s)} />
                            <input
                              type="checkbox"
                              className="switch"
                              checked={s.micEnabled}
                              onChange={(e) => s.setMicEnabled(e.target.checked)}
                            />
                          </label>
                        </>
                      )}
                      {/* 被控端是 macOS 14.2 以上才有这一项（它自己在 hello 之后会说）：没有就不显示这一行 */}
                      {s.muteLocal !== null && (
                        <label className="dd-item toggle">
                          <Hint text={t("muteLocal.toggle")} hint={t("muteLocal.hint")} />
                          <input
                            type="checkbox"
                            className="switch"
                            checked={s.muteLocal === true}
                            onChange={(e) => s.setMuteLocal(e.target.checked)}
                          />
                        </label>
                      )}
                    </>
                  ) : null}
                  <div className="dd-sep" />
                  <label className={`dd-item toggle ${s.audioEnabled ? "" : "disabled"}`}>
                    <Hint
                      text={t("session.avSync")}
                      hint={`${t("session.avSyncHint")} · ${syncHint(s)}`}
                      warn={s.audioEnabled && s.avSync && s.syncStats.skewMs === null}
                    />
                    <input
                      type="checkbox"
                      className="switch"
                      checked={s.avSync}
                      disabled={!s.audioEnabled}
                      onChange={(e) => s.setAvSync(e.target.checked)}
                    />
                  </label>
                  {/* 同步时的缓冲档位：声音多缓冲一点吸收网络抖动，画面跟着推迟同样多（对齐不变，只是操作反馈变慢） */}
                  <div className={`dd-item dd-col ${s.audioEnabled && s.avSync ? "" : "disabled"}`}>
                    <Hint text={t("session.avBuffer")} hint={t("session.avBufferHint")} />
                    <div className="segmented">
                      {BUFFER_LEVELS.map((ms) => (
                        <button
                          key={ms}
                          className={s.avBufferMs === ms ? "active" : ""}
                          disabled={!s.audioEnabled || !s.avSync}
                          onClick={() => s.setAvBufferMs(ms)}
                        >
                          {ms === 0 ? t("session.avBufferOff") : t("session.avBufferLevel", { ms })}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="dd-sep" />
                  <QualityPanel s={s} embed onClose={closeMenu} />
                </Dropdown>
              )}
            </div>
            {s.privacyState !== null && (
              // 防窥模式：对方说了它的状态才显示（Windows、macOS 被控端）；开不了的也显示，在菜单里说明为什么
              <div className={`menu-anchor ${toolOff("privacy")}`} data-tool="privacy">
                <button
                  className={`tb-btn icon ${menu === "privacy" || privacyActive(s) ? "on" : ""}`}
                  title={s.privacyState === "on" ? t("session.privacyOn") : t("session.privacy")} aria-label={s.privacyState === "on" ? t("session.privacyOn") : t("session.privacy")}
                  onClick={() => toggleMenu("privacy")}
                >
                  {privacyActive(s) ? <IconShield size={17} /> : <IconShieldOff size={17} />}
                  {s.privacyState === "failed" ? (
                    <span className="tb-dot warn" />
                  ) : (
                    s.privacyState === "on" && <span className="tb-dot" />
                  )}
                </button>
                {menu === "privacy" && (
                  <Dropdown onClose={closeMenu} className="audio-menu">
                    <label className={`dd-item toggle ${privacyUsable(s) ? "" : "disabled"}`}>
                      <Hint
                        text={t("privacy.toggle")}
                        hint={privacyHint(s)}
                        warn={!privacyUsable(s) || s.privacyState === "failed"}
                      />
                      <input
                        type="checkbox"
                        className="switch"
                        checked={privacyActive(s)}
                        disabled={!privacyUsable(s)}
                        onChange={(e) => s.setPrivacy(e.target.checked)}
                      />
                    </label>
                    {privacyUsable(s) && (
                      <>
                        <div className="dd-sep" />
                        <div className="dd-foot muted small">{t("privacy.note")}</div>
                      </>
                    )}
                  </Dropdown>
                )}
              </div>
            )}
            {((s.hostPlatform !== "android" && s.hostPlatform !== "ios") || touchable || true) && (
              // 输入：鼠标模式、触摸方式、快捷键、系统操作……原来鼠标、键盘两个按钮，合成一个
              <div className={`menu-anchor ${toolOff("input")}`} data-tool="input">
                <button
                  className={`tb-btn icon ${menu === "input" || s.mouseMode === "game" ? "on" : ""}`}
                  title={t("session.input", { mode: t(`mouse.${s.mouseMode}`) })} aria-label={t("session.input", { mode: t(`mouse.${s.mouseMode}`) })}
                  onClick={() => toggleMenu("input")}
                >
                  <MouseIcon size={17} />
                </button>
                {menu === "input" && (
                  <Dropdown onClose={closeMenu} className="mouse-menu">
                    {((s.hostPlatform !== "android" && s.hostPlatform !== "ios") || touchable) && (
                      <>
                        <MouseItems s={s} onClose={closeMenu} />
                        <div className="dd-sep" />
                      </>
                    )}
                    <div className="dd-title pop-title">{t("session.shortcuts")}</div>

                  {s.hostActions.length > 0
                    ? // 手机：系统操作（返回、主页……），对方列出了哪些就显示哪些
                      s.hostActions.map((a) => (
                        <button
                          key={a}
                          className="dd-item"
                          onClick={() => {
                            s.sendSystem(a);
                            closeMenu();
                            s.focus();
                          }}
                        >
                          {t(`action.${a}` as const)}
                        </button>
                      ))
                    : combosFor(s.hostPlatform, s.hostOs).map((c) => (
                        <button
                          key={c.label}
                          className="dd-item"
                          onClick={() => {
                            s.sendCombo(c.keys);
                            closeMenu();
                            s.focus();
                          }}
                        >
                          {t(c.label)}
                        </button>
                      ))}
                  {s.hostPlatform === "mac" && (
                    <>
                      <div className="dd-sep" />
                      <label className="dd-item toggle">
                        <span>{t("session.swapCtrlCommand")}</span>
                        <input
                          type="checkbox"
                          className="switch"
                          checked={s.swapCtrlCommand}
                          onChange={(e) => {
                            s.setSwapCtrlCommand(e.target.checked);
                            closeMenu();
                            s.focus();
                          }}
                        />
                      </label>
                    </>
                  )}
                  {touchable && (
                    <>
                      <div className="dd-sep" />
                      {/* 触摸屏没有实体键盘：画面不是输入框，系统键盘不会自己弹出来，只能从这里打开 */}
                      <label className="dd-item toggle">
                        <Hint text={t("session.typing")} hint={t("session.typingHint")} />
                        <input
                          type="checkbox"
                          className="switch"
                          checked={s.keypadOpen}
                          onChange={(e) => {
                            // 键位焦点要交给软键盘的输入框，所以不能走 closeMenu（它会把焦点还给画面）
                            setMenu(null);
                            if (e.target.checked) s.openKeyboard();
                            else s.closeKeyboard();
                          }}
                        />
                      </label>
                    </>
                  )}
                  {/* 对方允许远程解锁时才出现：不自动解锁时装了密码也能从这里手动来一下 */}
                  {s.unlockable && (
                    <>
                      <div className="dd-sep" />
                      <button
                        className="dd-item"
                        onClick={() => {
                          closeMenu();
                          s.askUnlock(null);
                        }}
                      >
                        <IconLock size={18} />
                        <span>{t("unlock.menu")}</span>
                      </button>
                      <button
                        className="dd-item"
                        onClick={() => {
                          closeMenu();
                          void s.forgetUnlockPassword().then(() => setToast(t("unlock.cleared")));
                        }}
                      >
                        <span className="muted">{t("unlock.clearSaved")}</span>
                      </button>
                    </>
                  )}
                  </Dropdown>
                )}
              </div>
            )}
            {/* 三种显示模式各占一格按钮，按「专注 → 窗口 → 全屏」排（跟 macOS 菜单栏右上角那排开关一个手感：
                点一下切过去、当前那个高亮）。原来跟在后面的「实际大小（1:1）」已按用户要求移除：
                这一排只留显示模式，缩放方式回到默认的自适应（见 lib/session.ts 的 scaleMode） */}
            <button
              className={`tb-btn icon ${toolOff("focus")} ${viewMode === "focus" ? "on" : ""}`}
              data-tool="focus"
              title={t("view.focus")} aria-label={t("view.focus")}
              onClick={() => void setViewMode("focus")}
            >
              <IconCompact size={17} />
            </button>
            <button
              className={`tb-btn icon ${toolOff("window")} ${viewMode === "window" ? "on" : ""}`}
              data-tool="window"
              title={t("view.window")} aria-label={t("view.window")}
              onClick={() => void setViewMode("window")}
            >
              <IconRestoreBar size={17} />
            </button>
            <button
              className={`tb-btn icon ${toolOff("fullscreen")} ${viewMode === "fullscreen" ? "on" : ""}`}
              data-tool="fullscreen"
              title={t("session.fullscreen")} aria-label={t("session.fullscreen")}
              onClick={() => void setViewMode("fullscreen")}
            >
              <IconExpand size={17} />
            </button>
            <span className={`tb-sep ${toolOff("__sep")}`} data-tool="__sep" />
            {/* 电源按钮：下一级是断开连接，桌面被控端还能让对方重开一次采集（画面静默失效时救画面） */}
            <div className={`menu-anchor ${toolOff("power")}`} data-tool="power">
              <button
                className={`tb-btn icon power ${menu === "power" ? "on" : ""}`}
                title={t("session.power")} aria-label={t("session.power")}
                onClick={() => toggleMenu("power")}
              >
                <IconPower size={17} />
              </button>
              {menu === "power" && (
                <Dropdown onClose={closeMenu} className="power-menu">
                  {canRebuildScreen && (
                    <>
                      <button
                        className="dd-item"
                        onClick={() => {
                          s.sendSystem("restartCapture");
                          // 过场跟着这条命令一起挂上：被控端重启采集这段时间画面本来就是断的
                          s.rebuildCaptureHint();
                          closeMenu();
                          setToast(t("session.restartCaptureSent"));
                          s.focus();
                        }}
                      >
                        <span className="dd-label">
                          <IconRefresh size={14} />
                          {t("session.restartCapture")}
                        </span>
                      </button>
                      {/* 重建画面是救图像，断开连接是结束会话：中间分开，免得点错 */}
                      <div className="dd-sep" />
                    </>
                  )}
                  <button
                    className={`dd-item ${confirmDisconnect ? "danger" : ""}`}
                    onClick={() => {
                      // 断开是对会话的破坏性操作：先变成确认态，再点一次才真的断开
                      if (!confirmDisconnect) {
                        setConfirmDisconnect(true);
                        return;
                      }
                      closeMenu();
                      closeTab(s.id);
                    }}
                  >
                    <span className="dd-label">
                      <IconLogout size={14} />
                      {t(confirmDisconnect ? "session.disconnectConfirm" : "session.disconnect")}
                    </span>
                  </button>
                </Dropdown>
              )}
            </div>
          </div>
          {/* 量按钮固有宽度用：脱离文档流、不可见，只让 useBarFit 知道每个按钮本来要多宽 */}
          <div className="tb-mirror" aria-hidden="true" ref={toolsMirrorRef}>
            {s.displays.length > 1 && (
              <button className="tb-btn" data-key="display">
                <IconMonitor size={17} />
                <span>{showingAll ? t("session.allDisplays") : t("session.display", { n: s.currentDisplay + 1 })}</span>
                <IconChevron size={14} />
              </button>
            )}
            <button className="tb-btn icon" data-key="clipboard"><IconClipboard size={17} /></button>
            <button className="tb-btn icon" data-key="audio"><IconSparklesTV size={17} /></button>
            {s.privacyState !== null && <button className="tb-btn icon" data-key="privacy"><IconShield size={17} /></button>}
            <button className="tb-btn icon" data-key="input"><MouseIcon size={17} /></button>
            <button className="tb-btn icon" data-key="focus"><IconCompact size={17} /></button>
            <button className="tb-btn icon" data-key="window"><IconRestoreBar size={17} /></button>
            <button className="tb-btn icon" data-key="fullscreen"><IconExpand size={17} /></button>
            <span className="tb-sep" data-key="__sep" />
            <button className="tb-btn icon power" data-key="power"><IconPower size={17} /></button>
            <button className="tb-btn icon" data-key="__more"><IconChevron size={16} /></button>
          </div>
          {/* 专注模式把标题栏也收起来了，窗口上就没有能拖的地方（画面上的按下全发给对方）：
              按住这个抓手由 Tauri 发起一次原生拖动（见 backend/tauri.ts 的 startDragging）。
              不带 data-tool，不参与收纳，永远留在这一行 */}
          {compact && api.frame && (
            <button
              className="tb-btn icon tb-grip"
              // 原生工具条里这颗按钮不发光标点击，按下去由 glass.rs 发起一次窗口拖动（见 BarSlot.drag）
              data-native-drag="1"
              title={t("session.dragWindow")} aria-label={t("session.dragWindow")}
              onPointerDown={(e) => {
                if (e.button !== 0) return;
                e.preventDefault();
                // 别让 window 上「点外面收起工具栏」的那次判断看到这一下
                e.stopPropagation();
                void api.frame?.startDragging();
              }}
            >
              <IconGrip size={17} />
            </button>
          )}
        </div>
      </header>

      <div
        // `turning`：换尺寸 / 重建画面时糊掉旧画面；首次连接（含重连）时也从一开始就糊上，
        // 一直盖到第一帧画面真的画上屏（见 RemoteSession.turning）
        className={`stage ${dropping ? "dropping" : ""} ${s.turning ? "turning" : ""}`}
        // 拖到画面上的文件（文件夹也行）：放进对方的剪贴板，在对方那里粘贴（见 files.ts）。桌面版的窗口里拖放由 Tauri 接管
        onDragOver={(e) => {
          if (api.kind !== "web" || !live || !e.dataTransfer.types.includes("Files")) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = "copy";
          if (!dropping) setDropping(true);
        }}
        onDragLeave={(e) => {
          if (e.currentTarget === e.target) setDropping(false);
        }}
        onDrop={(e) => {
          if (api.kind !== "web" || !live) return;
          e.preventDefault();
          setDropping(false);
          const files = LocalFiles.fromDataTransfer(e.dataTransfer);
          if (files && s.offerFiles(files)) setToast(t("session.filesOffered"));
        }}
      >
        {/* 设置面板开着时不把键鼠交给远程画面：面板里的输入、Esc、Cmd+, 都留在自己这边 */}
        <CanvasHost s={s} interactive={s.state === "live" && !settingsPanelOpen} />
        {dropping && <div className="drop-hint">{t("session.dropFiles")}</div>}

        {/* 过场层：连接中（首次连接 / 重连，一直盖到第一帧上屏）、换尺寸、重建画面都用这一套——
            画面整个糊掉 + 一层深色玻璃，正中一颗玻璃球。
            这一层常驻挂载（进出都有过渡，收场时不会突然消失），`.on` 的时候才拦触摸。
            和 iOS 的 TurnOrb、Android 的 TurnOrb 是同一套观感与参数（见 styles.css 的 --turn-*） */}
        <div className={`turn-layer ${s.turning ? "on" : ""}`} aria-hidden={!s.turning}>
          <div className="turn-veil" />
          <div
            className="turn-orb"
            role="status"
            aria-live="polite"
            title={t("session.resizingHint")}
          >
            <div className="turn-rings">
              <span className="turn-ring outer" />
              <span className="turn-ring inner" />
              {/* 连接中还没有"要转去哪个方向"：不摆那张横竖屏图标，只留两颗轨道 */}
              {!waitingFrame && (
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"
                     strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  {s.resizingLandscape
                    ? <rect x="2.5" y="6.5" width="19" height="11" rx="2.6" />
                    : <rect x="6.5" y="2.5" width="11" height="19" rx="2.6" />}
                </svg>
              )}
            </div>
            {s.resizeSize && !waitingFrame && <div className="turn-size">{s.resizeSize}</div>}
            <div className="turn-label">
              {s.state !== "live"
                ? (s.state === "reconnecting" ? t("session.reconnecting") : t("session.connecting"))
                : waitingFrame
                  ? t("session.turnFirstFrame")
                  : s.rebuilding
                    ? (s.resizingSlow ? t("session.rebuildWaiting") : t("session.rebuildFitting"))
                    : (s.resizingSlow ? t("session.turnWaiting") : t("session.turnFitting"))}
            </div>
          </div>
          {/* 连接中把原先那张浮层卡片里的两条小字（上次断开的原因、第几次重试）挪到球下面：
              放在球**外面**，球本身固定正方形，字多字少都不改它的长宽 */}
          {connecting && (s.closedReason || s.retries > 0) && (
            <div className="turn-notes">
              {s.closedReason && <div className="turn-note">{problemText(s.closedReason)}</div>}
              {s.retries > 0 && <div className="turn-note">{t("session.attempt", { n: s.retries })}</div>}
            </div>
          )}
        </div>

        {/* 连接中（connecting / reconnecting）不摆这张卡片：交给上面的过场层，一直盖到第一帧上屏 */}
        {(s.state === "closed" || s.state === "waiting") && (
          <div className="stage-overlay">
            {s.state === "closed" ? (
              <div className="overlay-card">
                <IconWarn size={28} />
                <div className="overlay-title">{s.retries > 0 ? t("session.reconnectFailed") : t("session.lost")}</div>
                <div className="muted">{s.closedReason ? problemText(s.closedReason) : t("session.ended")}</div>
                {needsPairing && (
                  <input
                    className="pairing-input"
                    value={pairing}
                    inputMode="numeric"
                    autoComplete="off"
                    placeholder="000 000"
                    aria-label={t("connect.pairing")}
                    autoFocus
                    onChange={(e) => setPairing(e.target.value.replace(/\D/g, "").slice(0, 6))}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && pairing.length === 6) s.pairWith(pairing);
                    }}
                  />
                )}
                <div className="overlay-actions">
                  {needsPairing ? (
                    <button className="primary-btn small" disabled={pairing.length !== 6} onClick={() => s.pairWith(pairing)}>
                      <IconRefresh size={16} />
                      {t("session.pairAndReconnect")}
                    </button>
                  ) : (
                    <button className="primary-btn small" onClick={() => s.reconnect()}>
                      <IconRefresh size={16} />
                      {t("session.reconnect")}
                    </button>
                  )}
                  <button className="ghost-btn" onClick={() => closeTab(s.id)}>
                    {t("session.close")}
                  </button>
                </div>
              </div>
            ) : s.state === "waiting" ? (
              <div className="overlay-card">
                <span className="spinner large" />
                <div className="overlay-title">{t("session.waiting")}</div>
                <div className="muted small">{t("session.waitingHint")}</div>
                <div className="overlay-actions">
                  <button className="ghost-btn" onClick={() => closeTab(s.id)}>
                    {t("session.close")}
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        )}

        {/* 画面顶部那一列提示：解锁摆在最上面（要用户动手的那两种带按钮），其余通知排在下面 */}
        <div className="top-stack">
          <UnlockStatus
            s={s}
            onAsk={(reason) => s.askUnlock(reason)}
            onRetry={(reason) => void s.retryUnlock(reason)}
          />
          {s.notice && (
            <div className="notice" onClick={() => s.dismissNotice()}>
              <IconWarn size={16} />
              <span>{noticeText(s.notice)}</span>
            </div>
          )}
        </div>
        {live && s.gamePaused && <div className="lock-hint">{t("session.clickToLock")}</div>}
        {s.remoteFiles && (
          <div className="files-bar">
            <span className="files-bar-text">
              {s.download
                ? t("session.downloading", {
                    pct: s.download.total > 0 ? Math.floor((s.download.done * 100) / s.download.total) : 0,
                  })
                : t("session.remoteFiles", {
                    n: s.remoteFiles.items.length,
                    names: s.remoteFiles.items
                      .slice(0, 3)
                      .map((i) => i.path[0])
                      .join("、")
                      .concat(s.remoteFiles.items.length > 3 ? "…" : ""),
                  })}
            </span>
            <button className="primary-btn small" disabled={s.download !== null} onClick={() => void s.downloadRemoteFiles()}>
              {t("session.download")}
            </button>
            <button className="ghost-btn small" disabled={s.download !== null} onClick={() => s.dismissRemoteFiles()}>
              ✕
            </button>
          </div>
        )}
        {toast && <div className="toast">{toast}</div>}
      </div>

      <UnlockDialog s={s} />

      {/* 专注模式：画面上只留这一个球，点开是工具栏，再点收起。可以拖，位置记在本机 */}
      {compact && !immersive && (
        <FloatingBall
          open={barOpen}
          anchor={toolbarRef}
          title={barOpen ? t("session.collapseBar") : t("session.showBar")}
          onToggle={() => {
            setBarOpen((v) => !v);
            if (barOpen) closeMenu();
            s.focus();
          }}
        />
      )}
    </div>
  );
}

/**
 * 鼠标菜单：三种模式（点了马上生效，游戏模式马上锁定指针）、画面里有光标时显不显示本机光标、怎么放开鼠标；
 * 手指点过屏幕的会话里还有触摸方式（触屏 / 触摸板 / 自动，见 touch.ts）。
 * 被控端是手机时没有鼠标模式，这里只剩触摸方式。
 */
/** 鼠标模式 / 本机光标 / 触摸方式（原来是一个独立的「鼠标」菜单，现在内嵌进「输入」菜单） */
function MouseItems({ s, onClose }: { s: RemoteSession; onClose: () => void }) {
  const localCursor = useStore((st) => st.localCursor);
  const touchable = useTouchable();
  const touchMode = useStore((st) => st.touchMode);
  // 手机是被点的那一头：没有鼠标模式，也没有本机光标可放
  const hasMouse = s.hostPlatform !== "android" && s.hostPlatform !== "ios";
  const game = s.mouseMode === "game";
  return (
    <>
      <div className="dd-title pop-title">{t("mouse.title")}</div>
      {hasMouse && (
        <>
          {MOUSE_MODES.map((m) => {
            const Icon = MOUSE_ICONS[m];
            return (
              <button
                key={m}
                className={`dd-item mode ${s.mouseMode === m ? "active" : ""}`}
                onClick={() => {
                  // 在点击里换：游戏模式要马上锁定指针，浏览器只在用户操作里让锁定
                  s.setMouseMode(m);
                  onClose();
                }}
              >
                <Icon size={18} />
                <span>
                  {t(`mouse.${m}`)}
                  <span className="muted small block">{t(`mouse.${m}.hint`)}</span>
                </span>
              </button>
            );
          })}
          <div className="dd-sep" />
          <label className={`dd-item toggle ${game ? "disabled" : ""}`}>
            <span>
              {t("mouse.localCursor")}
              <span className="muted small block">{t(game ? "mouse.localCursor.game" : "mouse.localCursor.hint")}</span>
            </span>
            <input
              type="checkbox"
              className="switch"
              checked={localCursor}
              disabled={game}
              onChange={(e) => store.setLocalCursor(e.target.checked)}
            />
          </label>
        </>
      )}
      {touchable && (
        <>
          <div className="dd-sep" />
          <div className="dd-title pop-title">{t("touch.menu")}</div>
          {TOUCH_MODES.map((m) => (
            <button
              key={m}
              className={`dd-item mode ${touchMode === m ? "active" : ""}`}
              onClick={() => {
                // 换方式：正在按着的手势作废，本机画的指针先收起来（见 touch.ts）
                store.setTouchMode(m);
                onClose();
              }}
            >
              {m === "touch" ? <IconTouch size={18} /> : <IconTrackpad size={18} />}
              <span>
                {t(`touch.${m}`)}
                <span className="muted small block">{t(`touch.${m}.hint`)}</span>
              </span>
            </button>
          ))}
        </>
      )}
      {hasMouse && (
        <>
          <div className="dd-sep" />
          <div className="dd-foot muted small">{t("mouse.footer")}</div>
        </>
      )}
    </>
  );
}

/** 声音按钮右上角的小角标：麦克风开着时亮一下（两个功能合成一个按钮后的状态提示） */
function MicBadge({ s }: { s: RemoteSession }) {
  return <span className={`tb-mic ${micProblem(s) ? "warn" : s.micLive ? "live" : ""}`} aria-hidden />;
}

/**
 * 菜单行里的说明入口：说明与常态信息收进标题后的 ⓘ（桌面端就是鼠标悬停看 title），
 * 菜单里只留一行标题 —— 和画质面板的 `Label` 同一套做法。
 * `warn` 为真时（声音采集失败、麦克风没准备好、同步还没测到偏移）那行提示照样显示：
 * 出了问题不能只藏在悬停里。
 */
function Hint({ text, hint, warn }: { text: string; hint?: string; warn?: boolean }) {
  return (
    <span className="dd-hint">
      <span className="dd-hint-line" title={hint ?? text}>
        <span className="ellipsis">{text}</span>
        {hint && <IconInfo size={12} />}
      </span>
      {warn && hint && <span className="muted small block">{hint}</span>}
    </span>
  );
}

function audioHint(s: RemoteSession): string {
  if (!s.audioEnabled) return t("audio.muted");
  // 被控端"无法采集声音"的提示全平台去掉了（见 session.ts 的 audioFailed）：菜单里只说声音状态和抖动缓冲
  const st = s.audio.stats;
  return st ? t("audio.jitter", { ms: Math.round(st.targetMs) }) : t("audio.remote");
}

/** 麦克风打开了、但声音没发过去（本机采集不了，或者对方现在接不了） */
function micProblem(s: RemoteSession): boolean {
  return s.micError !== null || (s.micEnabled && s.micState !== "ready");
}

function micHint(s: RemoteSession): string {
  if (s.micError !== null) return t(`mic.local.${s.micError}` as const);
  const device = s.hostPlatform === "windows" ? "Steam Streaming Microphone" : "Airhand Microphone";
  switch (s.micState) {
    case "noDevice":
      return t("mic.noDevice");
    case "steamMissing":
      return t("mic.steamMissing");
    case "preparing":
      return s.hostPlatform === "windows" ? t("mic.preparingSteam") : t("mic.preparing");
    case "setupFailed":
      return t("mic.setupFailed", { detail: s.micDetail ?? "—" });
    case "busy":
      return t("mic.busy");
    case "failed":
      return t("mic.failed", { device, detail: s.micDetail ?? "—" });
    default: {
      const hint = t(s.micLive ? "mic.live" : "mic.ready", { device });
      return s.hostPlatform === "mac" ? `${hint} ${t("mic.macPermission")}` : hint;
    }
  }
}

/** 防窥模式开着或者正在打开 */
function privacyActive(s: RemoteSession): boolean {
  return s.privacyState === "on" || s.privacyState === "starting";
}

/** 对方能开防窥模式（Windows 装了虚拟显示器驱动、Mac 允许了辅助功能，设置也允许） */
function privacyUsable(s: RemoteSession): boolean {
  return s.privacyState !== "unavailable" && s.privacyState !== "notAllowed";
}

/** 防窥模式现在怎么样。对方是 Mac 时不换虚拟显示器，开不了的原因也不一样 */
function privacyHint(s: RemoteSession): string {
  const mac = s.hostPlatform === "mac";
  switch (s.privacyState) {
    case "unavailable":
      return t(mac ? "privacy.unavailableMac" : "privacy.unavailable");
    case "notAllowed":
      return t("privacy.notAllowed");
    case "starting":
      return t(mac ? "privacy.startingMac" : "privacy.starting");
    case "on":
      return t("privacy.on");
    case "failed":
      return t("privacy.failed", { detail: s.privacyDetail ?? "—" });
    default:
      return t(mac ? "privacy.offMac" : "privacy.off");
  }
}

function syncHint(s: RemoteSession): string {
  if (!s.audioEnabled) return t("sync.needSound");
  const { skewMs, videoDelayMs, extraMs } = s.syncStats;
  if (skewMs === null) return t("sync.waiting");
  const skew = Math.round(skewMs);
  if (!s.avSync) return skew >= 0 ? t("sync.audioLate", { ms: skew }) : t("sync.videoLate", { ms: -skew });
  const before = skew >= 0 ? t("sync.wasAudioLate", { ms: skew }) : t("sync.wasVideoLate", { ms: -skew });
  // 缓冲档位会让声音一直多等它：说成「缓冲」而不是「在等画面」（多出来的正是吸收网络抖动的余量）
  if (extraMs > 0)
    return t(s.avBufferMs > 0 && extraMs <= s.avBufferMs + 10 ? "sync.buffered" : "sync.audioDelayed", {
      ms: Math.round(extraMs),
      before,
    });
  return t("sync.videoDelayed", { ms: Math.round(videoDelayMs), before });
}

/** 全屏时切换到其它连接（标签栏藏起来了），仍然保持全屏 */
function SessionSwitcher({ current, onClose }: { current: RemoteSession; onClose: () => void }) {
  const sessions = useStore((st) => st.sessions);
  return (
    <Dropdown onClose={onClose} className="left session-menu">
      {sessions.map((x) => (
        <SwitcherItem
          key={x.id}
          s={x}
          active={x === current}
          onPick={() => {
            onClose();
            store.setView(x.id);
          }}
        />
      ))}
    </Dropdown>
  );
}

function SwitcherItem({ s, active, onPick }: { s: RemoteSession; active: boolean; onPick: () => void }) {
  useSession(s);
  const title = useSessionTitle(s);
  return (
    <button className={`dd-item ${active ? "active" : ""}`} onClick={onPick}>
      <span className="dd-main">
        <span className={`dot ${s.state}`} />
        <span className="ellipsis">{title}</span>
      </span>
      <span className="muted small">{s.state === "live" ? fmtCode(s.code) : sessionStateText(s)}</span>
    </button>
  );
}

function Dropdown({ children, onClose, className = "" }: { children: ReactNode; onClose: () => void; className?: string }) {
  return (
    <Popover className={`dropdown ${className}`} onClose={onClose}>
      {children}
    </Popover>
  );
}
