import { type ReactNode, type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { closeTab, fmtCode, toggleFullscreen } from "../lib/actions";
import { BUFFER_LEVELS } from "../lib/avsync";
import { api, MOUSE_MODES, type MouseMode, type Platform } from "../lib/api";
import { type MsgKey, t, useT } from "../lib/i18n";
import { LocalFiles } from "../lib/files";
import { errorText, noticeText, problemText, sessionStateText } from "../lib/messages";
import { CODEC_LABEL, codecMark } from "../lib/presets";
import type { RemoteSession } from "../lib/session";
import { store, useSession, useSessionTitle, useStore, type TouchMode } from "../lib/store";
import { useTouchable } from "../lib/touchable";
import {
  IconChevron,
  IconClipboard,
  IconCpu,
  IconExpand,
  IconGamepad,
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
  IconShrink,
  IconSliders,
  IconTouch,
  IconTrackpad,
  IconVolume,
  IconVolumeOff,
  IconWarn,
} from "./Icons";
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

type Menu =
  | null
  | "quality"
  | "input"
  | "view"
  | "mouse"
  | "keys"
  | "display"
  | "clipboard"
  | "audio"
  | "mic"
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

/** 工具栏宽度不够摆下所有按钮（手机、竖屏、窄窗口）时返回 true，见下面的 tb-extra */
const NARROW_BAR = 640;

export function useNarrowToolbar(ref: RefObject<HTMLElement | null>) {
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    // 工具栏自己就是容器（见 styles.css 的 container-type）：拿它的宽度判断，不看窗口宽度
    const ro = new ResizeObserver(([e]) => setNarrow(e.contentRect.width < NARROW_BAR));
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return narrow;
}

/** 设备名被压缩时的保底宽度（像素）：圆点 + 两三个字，再窄就认不出是哪台机器了 */
const MIN_NAME_W = 96;

/** 状态条统计项「放不下才藏」。
 *
 *  以前是按地址栏宽度切几档（>560 全显示、<560 藏分辨率、<460 只留 fps 与延迟）：
 *  阈值是拍出来的，手机竖屏必然落进最窄那一档，明明还有几十像素富余也把码率藏了；
 *  而且判定的是容器宽度，跟设备名占了多少无关 —— 名字短的时候一样被砍。
 *
 *  现在改成真测量：`mirror` 是一份不可见、不参与布局的同一组项（宽度等于它们各自的固有宽度），
 *  拿 `.addr-stats` 真实分到的可用宽度去逐项塞，塞不下的打 `stat-off`。
 *  `data-must` 的项（帧率、延迟、编码软硬标识）先落位、永不隐藏；
 *  其余项按 DOM 顺序（= 优先级从左到右）依次尝试；一旦某项放不下，它右边的全部一起让位，
 *  所以隐藏顺序永远是「音画同步 → 直连/中转 → 分辨率 → 码率」，不会跳着留更靠后的项，也不横向滚动。
 */
function useStatFit(box: RefObject<HTMLDivElement | null>, mirror: RefObject<HTMLDivElement | null>) {
  const [off, setOff] = useState<string[]>([]);
  useLayoutEffect(() => {
    const b = box.current;
    const m = mirror.current;
    if (!b || !m) return;
    const fit = () => {
      const kids = Array.from(m.children) as HTMLElement[];
      // 没有统计项（断开 / 连接中，只有一个状态文字）：把上一轮的宽度地板撤掉，
      // 否则那条居中的状态文字会被硬撑到几百像素宽
      if (!kids.length) {
        b.style.minWidth = "";
        setOff((prev) => (prev.length ? [] : prev));
        return;
      }
      const cs = getComputedStyle(b);
      const gap = parseFloat(cs.columnGap) || 0;
      const width = kids.map((k) => k.getBoundingClientRect().width);
      // 第一轮：必须项（帧率、延迟、编码软硬）先落位 —— 它们之间各算一个间距
      let mustTotal = 0;
      const must: boolean[] = [];
      kids.forEach((k, i) => {
        const isMust = k.dataset.must === "1";
        must.push(isMust);
        if (isMust) mustTotal += (mustTotal > 0 ? gap : 0) + width[i];
      });
      // 量之前先把上一轮的地板清零：地板本身会挡住 flex 收缩，窗口从宽变窄时
      // 统计区就永远缩不回去，量出来的可用宽度只会越来越宽，该藏的项也就永远藏不掉。
      // 清零后拿到的是「设备名保持自然宽时统计区能分到多少」，这是与地板无关的稳定基准。
      b.style.minWidth = "0px";
      const avail = b.clientWidth;
      if (avail <= 0) return;
      // 设备名可以让位：名字自己有省略号，宁可短一点也别把统计数字挤没。
      // 能抢的宽度 = 名字当前宽 - 保底宽（保底 = 圆点 + 两三个字，还认得出是哪台机器）。
      // 这个「可用宽度 + 可抢宽度」化简后等于 内容宽 - 间距 - 保底宽，与名字当前多宽无关，
      // 所以不会出现「压了就多显示、多显示了又放开」的来回抖动。
      const nameEl = b.parentElement?.querySelector<HTMLElement>(".addr-title");
      const nameW = nameEl ? nameEl.getBoundingClientRect().width : 0;
      const cap = avail + Math.max(0, nameW - MIN_NAME_W);
      // 第二轮：可选项目按优先级（DOM 顺序）依次塞。一旦有一项塞不下，它右边的全部一起藏 ——
      // 保证隐藏顺序严格是「音画同步 → 直连/中转 → 分辨率 → 码率」，绝不跳过某项留着更靠后的
      let used = mustTotal;
      let blocked = false;
      const out: string[] = [];
      kids.forEach((k, i) => {
        if (must[i]) return;
        if (!blocked && width[i] > 0 && used + gap + width[i] <= cap) {
          used += gap + width[i];
          return;
        }
        blocked = true;
        out.push(k.dataset.key || String(i));
      });
      // 把统计区的地板钉在「最终要显示的那些项」的宽度上：flex 才会真的从设备名身上拿走空间
      const floor = `${Math.ceil(used)}px`;
      if (b.style.minWidth !== floor) b.style.minWidth = floor;
      setOff((prev) => (prev.join("\u0000") === out.join("\u0000") ? prev : out));
    };
    fit();
    // 只盯「.addr 的宽度」和「镜像的宽度」，绝不盯 .addr-stats 自己：
    // fit 会改它自己的 min-width，盯着它就会形成 ResizeObserver 自触发死循环。
    // .addr 的宽度由工具栏决定、不受内容影响，镜像是内容固有宽度的代理，两者足够覆盖所有变化。
    const ro = new ResizeObserver(() => fit());
    const host = b.parentElement;
    if (host) ro.observe(host);
    ro.observe(m);
    return () => ro.disconnect();
  }, [box, mirror]);
  return off;
}

export function SessionView({ s }: { s: RemoteSession }) {
  // 订阅语言切换（文案直接用导入的 t）
  useT();
  useSession(s);
  const immersive = useStore((st) => st.immersive);
  const multi = useStore((st) => st.sessions.length > 1);
  const title = useSessionTitle(s);
  const [menu, setMenu] = useState<Menu>(null);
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
  // 工具栏太窄（手机、竖屏、窄窗口）时只留常用的几个按钮，其余收进「更多」里：状态条不许顶出屏幕
  const narrow = useNarrowToolbar(toolbarRef);
  // 地址栏统计项：真量宽度决定谁留谁藏，不再按固定阈值整组砍掉（见 useStatFit）
  const statsRef = useRef<HTMLDivElement>(null);
  const statsMirrorRef = useRef<HTMLDivElement>(null);
  const statsOff = useStatFit(statsRef, statsMirrorRef);
  const [moreOpen, setMoreOpen] = useState(false);
  // 专注模式：工具栏默认收着，点悬浮球才出来；菜单开着的时候不收起（见下面的 CSS :has(.popover)）
  const compact = useStore((st) => st.chrome === "compact");
  /** 手指点过屏幕的会话里，鼠标菜单里还有触摸方式（见 lib/touchable.ts），手机被控端也要留着这个入口 */
  const touchable = useTouchable();
  // 两种情况下工具栏都浮在画面上：全屏、专注模式
  const overlay = immersive || compact;
  const [barOpen, setBarOpen] = useState(false);
  const shown = overlay ? (immersive ? reveal : barOpen) : true;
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
  useEffect(() => {
    if (!compact || !barOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      e.preventDefault();
      e.stopPropagation();
      setBarOpen(false);
      closeMenu();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [compact, barOpen, closeMenu]);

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

  const fullscreen = async () => {
    setMenu(null);
    await toggleFullscreen();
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
  const MouseIcon = MOUSE_ICONS[s.mouseMode];
  // 同时看着好几个显示器（多屏）
  const showingAll = s.allDisplays && s.shown.length > 1;
  const rtt = st.rttMs != null ? Math.round(st.rttMs) : null;
  const rttClass = rtt == null ? "" : rtt < 60 ? "good" : rtt < 150 ? "ok" : "bad";

  /** 地址栏统计项，数组顺序 = 从左到右的显示顺序 = 从右往左的隐藏优先级（末尾最先被藏）。
   *  must 的三项（帧率、延迟、编码软硬）任何宽度下都留着，其余项放不下才让位。 */
  const statItems: { key: string; must?: boolean; node: ReactNode }[] = [];
  if (live) {
    statItems.push(
      { key: "fps", must: true, node: <>{Math.round(st.fps)} fps</> },
      { key: "rtt", must: true, node: <span className={`rtt ${rttClass}`}>{rtt != null ? `${rtt} ms` : "— ms"}</span> },
      { key: "kbps", node: <>{fmtKbps(st.kbps)}</> },
    );
    if (s.encoder) {
      statItems.push({
        key: "codec",
        must: true,
        node: (
          <span className={`tag ${s.encoder.hardware ? "hw" : ""}`} title={s.encoder.name}>
            <IconCpu size={13} />
            <span className="tag-text">
              {CODEC_LABEL[s.encoder.codec]}{" "}
              <span className={s.encoder.hardware ? "codec-hw" : "codec-sw"}>{codecMark(s.encoder.hardware)}</span>
            </span>
          </span>
        ),
      });
    }
    if (st.width > 0) {
      // 带 px 单位：只给一串 "1440×810" 看不出这是对方画面的分辨率
      statItems.push({ key: "res", node: <span className="muted">{st.width}×{st.height} px</span> });
    }
    if (st.width > 0) {
      statItems.push({
        key: "path",
        node: (
          <span className="muted" title={t("session.pathTitle")}>
            {st.direct ? t("session.direct") : t("session.relayed")}
          </span>
        ),
      });
    }
    if (s.syncActive && s.syncStats.videoDelayMs >= 5) {
      statItems.push({
        key: "sync",
        node: (
          <span className="muted" title={t("session.syncTitle")}>
            {t("session.sync", { ms: Math.round(s.syncStats.videoDelayMs) })}
          </span>
        ),
      });
    }
  }

  return (
    <div className={`session-view ${immersive ? "immersive" : ""} ${overlay ? "bar-overlay" : ""}`}>
      {immersive && <div className="hot-edge" />}
      <header ref={toolbarRef} className={`toolbar ${shown ? "revealed" : ""}`}>
        {/* 像浏览器的地址栏：连的是哪台、现在怎么样 */}
        <div className={`addr ${overlay && multi ? "has-switch" : ""}`}>
          {overlay && multi ? (
            // 全屏时看不到标签栏：在这里切换到其它连接
            <div className="menu-anchor addr-switch">
              <button
                className={`addr-title switcher ${menu === "sessions" ? "on" : ""}`}
                title={t("session.switchSession")}
                onClick={() => toggleMenu("sessions")}
              >
                <span className={`dot ${s.state}`} />
                <span className="host">{title}</span>
                <IconChevron size={14} />
              </button>
              {menu === "sessions" && <SessionSwitcher current={s} onClose={closeMenu} />}
            </div>
          ) : (
            <div className="addr-title">
              <span className={`dot ${s.state}`} />
              <span className="host">{title}</span>
            </div>
          )}
          {/* 状态条上不显示控制码（安全码 / 六位数字码），其余运行信息照旧：帧率、延迟、码率、
              编码软硬标识、分辨率、直连/中转、音画同步延迟（Web / iOS / Android / TV 统一策略）。
              顺序即优先级：越靠右越先被藏，帧率、延迟、编码标识任何宽度下都在。
              断开、重连、连接中这类状态文字必须留着，否则出问题看不出原因。 */}
          <div className="addr-stats" ref={statsRef}>
            {live ? (
              statItems.map((it) => (
                <span key={it.key} className={statsOff.includes(it.key) ? "stat-off" : undefined}>
                  {it.node}
                </span>
              ))
            ) : (
              <span className="muted">{sessionStateText(s)}</span>
            )}
          </div>
          {/* 量固有宽度用：脱离文档流、不可见，只让 useStatFit 拿到每一项「本来要多宽」 */}
          <div className="addr-mirror" aria-hidden="true" ref={statsMirrorRef}>
            {statItems.map((it) => (
              <span key={it.key} data-key={it.key} data-must={it.must ? "1" : undefined}>
                {it.node}
              </span>
            ))}
          </div>
        </div>

        <div className="tb-right">
          {narrow && (
            <button
              className={`tb-btn icon ${moreOpen ? "on" : ""}`}
              title={moreOpen ? t("session.less") : t("session.more")}
              onClick={() => {
                setMenu(null);
                setMoreOpen((v) => !v);
              }}
            >
              <IconChevron size={16} style={{ transform: moreOpen ? "rotate(180deg)" : undefined }} />
            </button>
          )}
          {s.displays.length > 1 && (
            <div className="menu-anchor">
              <button className="tb-btn" onClick={() => toggleMenu("display")} title={t("session.switchDisplay")}>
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
                            title={popped ? t("session.popIn") : t("session.popOut")}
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

          <div className="menu-anchor">
            <button className={`tb-btn ${menu === "quality" ? "on" : ""}`} onClick={() => toggleMenu("quality")}>
              <IconSliders size={17} />
              <span>{t("session.quality")}</span>
            </button>
            {menu === "quality" && <QualityPanel s={s} onClose={closeMenu} />}
          </div>

          <div className={`tb-extra ${narrow && !moreOpen ? "collapsed" : ""}`}>
          <div className="menu-anchor">
            <button
              className={`tb-btn icon ${menu === "clipboard" ? "on" : ""}`}
              title={t("session.clipboard")}
              onClick={() => toggleMenu("clipboard")}
            >
              <IconClipboard size={17} />
              {s.clipboardSync && <span className="tb-dot" />}
            </button>
            {menu === "clipboard" && (
              <Dropdown onClose={closeMenu}>
                <label className="dd-item toggle">
                  <span>
                    {t("session.clipSync")}
                    <span className="muted small block">
                      {t(api.kind === "web" ? "session.clipSyncHintWeb" : "session.clipSyncHint")}
                    </span>
                    <span className="muted small block">
                      {t(api.kind === "web" ? "session.clipFilesHintWeb" : "session.clipFilesHint")}
                    </span>
                  </span>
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
                  <span>
                    {t("session.clipType")}
                    <span className="muted small block">{t("session.clipTypeHint")}</span>
                  </span>
                </button>
              </Dropdown>
            )}
          </div>
          </div>

          <div className="menu-anchor">
            <button
              className={`tb-btn icon ${menu === "audio" || menu === "mic" ? "on" : ""}`}
              title={
                s.micEnabled
                  ? `${s.audioEnabled ? t("session.sound") : t("session.soundMuted")} · ${t("session.micOn")}`
                  : s.audioEnabled
                    ? t("session.sound")
                    : t("session.soundMuted")
              }
              onClick={() => toggleMenu("audio")}
            >
              {s.audioEnabled ? <IconVolume size={17} /> : <IconVolumeOff size={17} />}
              {s.micEnabled && <MicBadge s={s} />}
              {s.audioEnabled && s.audioError !== null ? (
                <span className="tb-dot warn" />
              ) : (
                s.audioEnabled && s.avSync && <span className="tb-dot" />
              )}
            </button>
            {menu === "audio" && (
              <Dropdown onClose={closeMenu} className="audio-menu">
                <label className="dd-item toggle">
                  <span>
                    {t("session.playSound")}
                    <span className="muted small block">{audioHint(s)}</span>
                  </span>
                  <input
                    type="checkbox"
                    className="switch"
                    checked={s.audioEnabled}
                    onChange={(e) => s.setAudioEnabled(e.target.checked)}
                  />
                </label>
                <label className={`dd-item toggle ${s.audioEnabled ? "" : "disabled"}`}>
                  <span>
                    {t("session.avSync")}
                    <span className="muted small block">{t("session.avSyncHint")}</span>
                    <span className="muted small block">{syncHint(s)}</span>
                  </span>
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
                  <span>
                    {t("session.avBuffer")}
                    <span className="muted small block">{t("session.avBufferHint")}</span>
                  </span>
                  {/* 档位多（7 个）时分两行，窄窗口也放得下 */}
                  <div className="segmented wrap">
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
                {/* 麦克风收在声音菜单里：都是"听 / 说"的事，原来两个按钮各占一格 */}
                {s.micState !== null && s.micState !== "unsupported" && (
                  <>
                    <div className="dd-sep" />
                    <div className="dd-title pop-title">{t("session.mic")}</div>
                    <label className="dd-item toggle">
                      <span>
                        {t("mic.send")}
                        <span className="muted small block">{micHint(s)}</span>
                      </span>
                      <input
                        type="checkbox"
                        className="switch"
                        checked={s.micEnabled}
                        onChange={(e) => s.setMicEnabled(e.target.checked)}
                      />
                    </label>
                  </>
                )}
              </Dropdown>
            )}
          </div>
          <div className={`tb-extra ${narrow && !moreOpen ? "collapsed" : ""}`}>
          {s.privacyState !== null && (
            // 防窥模式：对方说了它的状态才显示（Windows、macOS 被控端）；开不了的也显示，在菜单里说明为什么
            <div className="menu-anchor">
              <button
                className={`tb-btn icon ${menu === "privacy" || privacyActive(s) ? "on" : ""}`}
                title={s.privacyState === "on" ? t("session.privacyOn") : t("session.privacy")}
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
                    <span>
                      {t("privacy.toggle")}
                      <span className="muted small block">{privacyHint(s)}</span>
                    </span>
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
            <div className="menu-anchor">
              <button
                className={`tb-btn icon ${menu === "input" || s.mouseMode === "game" ? "on" : ""}`}
                title={t("session.input", { mode: t(`mouse.${s.mouseMode}`) })}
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
                      <span>
                        {t("session.typing")}
                        <span className="muted small block">{t("session.typingHint")}</span>
                      </span>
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
          {/* 视图：专注模式、全屏、实际大小，原来三个按钮各占一格，收进一个菜单 */}
          <div className="menu-anchor">
            <button
              className={`tb-btn icon ${menu === "view" || compact || immersive ? "on" : ""}`}
              title={t("session.view")}
              onClick={() => toggleMenu("view")}
            >
              {compact ? <IconRestoreBar size={17} /> : immersive ? <IconShrink size={17} /> : <IconExpand size={17} />}
            </button>
            {menu === "view" && (
              <Dropdown onClose={closeMenu}>
                <div className="dd-title pop-title">{t("session.view")}</div>
                <label className="dd-item toggle">
                  <span>
                    {t("view.focus")}
                    <span className="muted small block">{t("view.focusHint")}</span>
                  </span>
                  <input
                    type="checkbox"
                    className="switch"
                    checked={compact}
                    onChange={(e) => {
                      closeMenu();
                      setBarOpen(false);
                      store.setChrome(e.target.checked ? "compact" : "full");
                    }}
                  />
                </label>
                <label className="dd-item toggle">
                  <span>
                    {t("session.fullscreen")}
                    <span className="muted small block">{t("view.fullscreenHint")}</span>
                  </span>
                  <input
                    type="checkbox"
                    className="switch"
                    checked={immersive}
                    onChange={() => {
                      closeMenu();
                      fullscreen();
                    }}
                  />
                </label>
                <label className="dd-item toggle">
                  <span>
                    {t("view.native")}
                    <span className="muted small block">{t("view.nativeHint")}</span>
                  </span>
                  <input
                    type="checkbox"
                    className="switch"
                    checked={s.scaleMode === "native"}
                    onChange={(e) => {
                      s.setScaleMode(e.target.checked ? "native" : "fit");
                      closeMenu();
                      s.focus();
                    }}
                  />
                </label>
              </Dropdown>
            )}
          </div>
          </div>
          <span className="tb-sep" />
          {/* 电源按钮：下一级是断开连接，桌面被控端还能让对方重开一次采集（画面静默失效时救画面） */}
          <div className="menu-anchor">
            <button
              className={`tb-btn icon danger ${menu === "power" ? "on" : ""}`}
              title={t("session.power")}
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
      </header>

      <div
        className={`stage ${dropping ? "dropping" : ""}`}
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
        <CanvasHost s={s} interactive={s.state === "live"} />
        {dropping && <div className="drop-hint">{t("session.dropFiles")}</div>}

        {/* 正在按新尺寸重排远端画面（手动点「适配当前窗口」、或自动模式下窗口变了）：给个说法，别让人以为卡住了 */}
        {s.resizing && s.state === "live" && (
          <div className="resize-hint" role="status">
            <span className="spinner tiny" />
            <div>
              <div>{t("session.resizing")}</div>
              <div className="muted small">{t("session.resizingHint")}</div>
            </div>
          </div>
        )}

        {s.state !== "live" && (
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
            ) : (
              <div className="overlay-card">
                <span className="spinner large" />
                <div className="overlay-title">
                  {s.state === "reconnecting" ? t("session.reconnecting") : t("session.connecting")}
                </div>
                {s.closedReason && <div className="muted small">{problemText(s.closedReason)}</div>}
                {s.retries > 0 && <div className="muted small">{t("session.attempt", { n: s.retries })}</div>}
              </div>
            )}
          </div>
        )}

        {s.notice && (
          <div className="notice" onClick={() => s.dismissNotice()}>
            <IconWarn size={16} />
            <span>{noticeText(s.notice)}</span>
          </div>
        )}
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
        {/* 解锁屏幕：正在投递、解开了、上次失败（见 unlock.ts 与 UnlockDialog） */}
        <UnlockStatus s={s} onAsk={(reason) => s.askUnlock(reason)} />
      </div>

      <UnlockDialog s={s} />

      {/* 专注模式：画面上只留这一个球，点开是工具栏，再点收起。可以拖，位置记在本机 */}
      {compact && !immersive && (
        <FloatingBall
          open={barOpen}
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

function audioHint(s: RemoteSession): string {
  if (!s.audioEnabled) return t("audio.muted");
  if (s.audioError !== null) return t("notice.audioFailed", { detail: s.audioError });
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
