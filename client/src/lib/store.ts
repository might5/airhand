// 全局状态：标签（会话 / 新建连接 / 多屏总览）、我的设备、服务器状态等。
// "我的设备"保存在 config.toml 里（见 actions.ts 的 saveDevices）；画面增强、本地光标是这台电脑自己显示的偏好，
// 和对方无关，存在 WebView / 浏览器的 localStorage 里；其余只在控制台打开期间有效。
import { useCallback, useSyncExternalStore } from "react";
import type {
  AppInfo,
  Codec,
  Problem,
  QualitySettings,
  SavedDevice,
  ServerState,
  SettingsSnapshot,
  UpdateStatus,
} from "./api";
import { fmtCode } from "./devices";
import { ENHANCE_LEVELS, type EnhanceLevel } from "./enhance";
import type { RemoteSession } from "./session";

/** "new" = 新建连接标签，"grid" = 多屏总览，其余为会话 id */
export type View = "new" | "grid" | string;

/**
 * 「打开设置，并停在哪儿」（见 State 的 settingsTarget）。
 * category = 左侧分类的 id（SettingsPanel 里 LOCAL / SHARED 那些，如 "conn"）；
 * anchor = 内容区某个元素的 id，滚过去并闪一下（如连接偏好那一行，见 Route.tsx 的 ROUTE_PREF_ANCHOR）
 */
export interface SettingsTarget {
  category?: string;
  anchor?: string;
}

/** 新建连接标签里正在输入的内容（切到别的标签再回来时还在） */
export interface Draft {
  digits: string[];
  /** 配对码（对方要求配对时才显示这一栏，见 ConnectView） */
  pairing: string;
  busy: boolean;
  /** 保存类型而不是文字：切换语言后错误提示也跟着变 */
  error: Problem | null;
}

/**
 * 会话里的界面密度。
 * full = 标签栏 + 工具栏都在；compact = 顶部两条都收起来，只剩远程画面和一个悬浮球，点悬浮球弹出工具栏。
 */
export type Chrome = "full" | "compact";

/**
 * 触摸方式（网页版在平板、触摸屏上，见 touch.ts）。
 * trackpad = 手指当触摸板用：滑一下指针跟着走，画面上画一个本机指针（位置准确，手指不用压在指针上）；
 * touch = 触屏：手指按哪儿指针就到哪儿；
 * auto = 按被控端的系统来：手机、平板用触屏（它们本来就没有指针），电脑用触摸板。
 */
export type TouchMode = "auto" | "trackpad" | "touch";

/** 本次关闭的会话（Ctrl+Shift+T 重新打开最近关闭的一个） */
export interface Recent {
  code: string;
  /** 按地址直连的地址（这时 `code` 可能是空串，见 RemoteSession.direct） */
  direct?: string | null;
  name: string;
  settings: QualitySettings;
}

/** 认一条"最近关闭"：按地址连的看地址，否则看控制码（直连的会话没有控制码） */
const recentKey = (r: { code: string; direct?: string | null }) => (r.direct ? `direct:${r.direct}` : r.code);

/** 等用户确认的操作：关闭控制台 / 切换为被控端都会断开所有会话 */
export type Confirm = null | { kind: "close" | "toHost"; sessions: number };

interface State {
  /** 顺序就是标签的顺序 */
  sessions: RemoteSession[];
  view: View;
  /** 新建连接标签（总在会话标签后面）；没有会话时一定有 */
  draft: Draft | null;
  recent: Recent[];
  /** 我的设备：连接过的电脑，最近连过的在前面 */
  devices: SavedDevice[];
  /** 我的设备能不能保存（桌面版：config.toml；网页版：控制台服务器上的 devices.json）；存不了时只在内存里，刷新后清空 */
  devicesSaved: boolean;
  confirm: Confirm;
  server: ServerState;
  /**
   * 最近一次连不上服务器的原因。断开后会自动重试（状态在 disconnected 和 connecting 之间来回），
   * 重试期间也保留它，界面就不会一会儿显示错误、一会儿又消失；连上后清除
   */
  serverProblem: Problem | null;
  /**
   * 刚在控制台里换了服务器设置：和控制端服务的连接会断开一下、马上重连（见 src-tauri/src/console.rs），
   * 这期间不算离线。连上服务器、出了别的问题（新服务器连不上等）、或者过了一会儿就不再是
   */
  switchingServer: boolean;
  app: AppInfo | null;
  /** 自动更新（桌面版）；网页版、还没读到时为 null */
  update: UpdateStatus | null;
  /** 这台电脑自己的设置（桌面版，见 api 的 SettingsSnapshot）；网页版、还没读到时为 null */
  settings: SettingsSnapshot | null;
  /** 上一次改设置失败的原因（写 config.toml 出错等），成功一次就清掉 */
  settingsProblem: Problem | null;
  decoders: Codec[];
  immersive: boolean;
  /** 会话里的界面密度：记在本地，下次打开还是上次选的 */
  chrome: Chrome;
  /** 窗口模式的工具栏有没有展开：记在本地（浮在画面上，不占画面尺寸） */
  barShown: boolean;
  /**
   * 原生菜单 / Command+, 要求打开设置面板：每次加一，设置按钮看到变了就展开。
   * 「连接偏好」这类入口要的不只是打开，还得落在某个分类、某一行上：附带的东西放 settingsTarget
   */
  settingsSignal: number;
  /**
   * 这次打开设置要落在哪：category 是左侧那个分类（如 "conn"），anchor 是内容里某个元素的 id
   * （没有锚点机制，就是自己挂上去的那个 id，见 Route.tsx 的 ROUTE_PREF_ANCHOR）。
   * 一次性：设置面板定位完就 consumeSettingsTarget 清掉，下次从菜单打开还是首页，不重复跳
   */
  settingsTarget: SettingsTarget | null;
  /**
   * 这只窗口只是托盘「设置…」开出来改设置的那只（见 src-tauri/src/lib.rs 的 open_settings）：
   * 只画设置面板，不画标签栏和连接页；关掉面板就等于关掉这只窗口
   */
  settingsOnly: boolean;
  /**
   * 当前展开的是哪个弹出层（工具栏菜单、标题栏的服务器详情 / 设置面板），null 是没有。
   * 全应用共用这一个值：弹出层之间必须互斥，点另一个按钮时先前那个先收回；
   * 各按钮不能各存一份开关状态，否则几块面板会同时浮在画面上
   */
  openMenu: string | null;
  /** 画面增强（所有会话通用，见 enhance.ts） */
  enhance: EnhanceLevel;
  /** 触摸方式：所有会话通用，记在本机（和手机端一样，见 store 的 setTouchMode） */
  touchMode: TouchMode;
  /**
   * 对方把光标画进了画面里时（拖动、缩放窗口等）也显示本机的光标：跟手，只是和画面里的那个一起有两个。
   * 关掉时只看画面里的。所有会话通用，默认打开（见 session.ts 的 applyCursor）
   */
  localCursor: boolean;
  /**
   * 自适应分辨率：被控端补屏用的虚拟显示器按这里窗口的大小建（见 airhand_proto 的 ControllerMsg::Adaptive）。
   * 由控制端打开 / 关掉，记在本机，所有会话通用，默认打开
   */
  adaptiveRes: boolean;
  /**
   * 自适应分辨率的"怎么更新"：自动（窗口变了就报）/ 手动（点一下「适配当前窗口」才报）。
   * 两种模式下被控端的自适应都是开着的，区别只在什么时候把窗口尺寸报给它，见 `RemoteSession.pushViewport`
   */
  adaptiveMode: AdaptiveMode;
  /**
   * 补屏要不要 HiDPI（默认打开，见 `RemoteSession.measureWindow`）：
   * 打开时报窗口的物理像素，被控端把点数取一半建成 2 倍屏——字大又清楚，代价是帧缓冲是点数的平方；
   * 关掉就报一半的像素、比例按 1 倍说，点数一样、帧缓冲只剩四分之一，画面放大后略软但省带宽与解码
   */
  hidpiRes: boolean;
}

/** 自适应分辨率的更新方式：自动跟窗口走 / 手动按按钮 */
export type AdaptiveMode = "auto" | "manual";

const MAX_RECENT = 8;
const ENHANCE_KEY = "airhand.enhance";
const LOCAL_CURSOR_KEY = "airhand.localCursor";
const CHROME_KEY = "airhand.chrome";
const BAR_SHOWN_KEY = "airhand.barShown";
const TOUCH_MODE_KEY = "airhand.touchMode";
const ADAPTIVE_RES_KEY = "airhand.adaptiveRes";
const ADAPTIVE_MODE_KEY = "airhand.adaptiveMode";
const HIDPI_RES_KEY = "airhand.hidpiRes";

/** 上次选的界面密度（读不到就是完整界面） */
export function loadChrome(): Chrome {
  try {
    return globalThis.localStorage?.getItem(CHROME_KEY) === "compact" ? "compact" : "full";
  } catch {
    return "full";
  }
}

/**
 * 窗口模式的工具栏这次打不打开（读不到就是打开）。
 * 它浮在画面上面、不占画面高度，所以收起 / 展开都不会让画面重新适配 —— 画面尺寸照旧是
 * 「没有工具栏」时的那一块。见 SessionView 的 floatBar、styles.css 的 .float-bar。
 */
export function loadBarShown(): boolean {
  try {
    return globalThis.localStorage?.getItem(BAR_SHOWN_KEY) !== "0";
  } catch {
    return true;
  }
}

/** 上次选的画面增强（读不到就是关） */
export function loadEnhance(): EnhanceLevel {
  try {
    const v = globalThis.localStorage?.getItem(ENHANCE_KEY);
    return ENHANCE_LEVELS.find((l) => l === v) ?? "off";
  } catch {
    return "off";
  }
}

/** 上次选的触摸方式（读不到就是自动：电脑用触摸板，手机、平板用触屏） */
export function loadTouchMode(): TouchMode {
  try {
    const v = globalThis.localStorage?.getItem(TOUCH_MODE_KEY);
    return v === "trackpad" || v === "touch" ? v : "auto";
  } catch {
    return "auto";
  }
}

/** 本地光标的设置（读不到就是打开） */
export function loadLocalCursor(): boolean {
  try {
    return globalThis.localStorage?.getItem(LOCAL_CURSOR_KEY) !== "0";
  } catch {
    return true;
  }
}

/** 自适应分辨率（读不到或没存过就是开：被控端按这里窗口的大小建虚拟显示器） */
export function loadAdaptiveRes(): boolean {
  try {
    return globalThis.localStorage?.getItem(ADAPTIVE_RES_KEY) !== "0";
  } catch {
    return true;
  }
}

/**
 * 自适应分辨率的更新方式：读不到时按老设置来——以前那个开关关着的用户，给他"手动"
 * （他本来就是不想让窗口一动远端就跟着变），其余人默认自动
 */
export function loadAdaptiveMode(): AdaptiveMode {
  try {
    const v = globalThis.localStorage?.getItem(ADAPTIVE_MODE_KEY);
    if (v === "auto" || v === "manual") return v;
    return loadAdaptiveRes() ? "auto" : "manual";
  } catch {
    return "auto";
  }
}

/** 补屏要不要 HiDPI（读不到或没存过就是开：被控端建成 2 倍屏，字大又清楚） */
export function loadHidpiRes(): boolean {
  try {
    return globalThis.localStorage?.getItem(HIDPI_RES_KEY) !== "0";
  } catch {
    return true;
  }
}

/** 记下这台电脑的显示偏好 */
function saveLocal(key: string, value: string) {
  try {
    globalThis.localStorage?.setItem(key, value);
  } catch {
    // 存不了（例如浏览器禁用了存储）：只在这次有效
  }
}

export const emptyDraft = (): Draft => ({
  digits: Array(6).fill(""),
  pairing: "",
  busy: false,
  error: null,
});

/**
 * 这只窗口是不是托盘「设置…」单独开的那只 —— 建窗时由 Rust 注入
 * （见 src-tauri/src/lib.rs 里 initialization_script 的 `__AIRHAND_SETTINGS_ONLY__`）。
 *
 * 一定要在模块初始化时就读到它：take_pending_settings 是一句异步 invoke，等它回来时
 * 窗口往往已经画完第一帧了，那一帧要么是空控制台、要么面板还没开，看着就是「闪一下只剩红绿灯」。
 * 有了这个注入值，第一帧就是最终的设置窗口。网页版 / 普通控制台里它是 undefined。
 */
const BOOT_SETTINGS_ONLY =
  typeof window !== "undefined" &&
  (window as unknown as { __AIRHAND_SETTINGS_ONLY__?: boolean }).__AIRHAND_SETTINGS_ONLY__ ===
    true;

let state: State = {
  sessions: [],
  view: "new",
  draft: emptyDraft(),
  recent: [],
  devices: [],
  devicesSaved: false,
  confirm: null,
  server: { state: "connecting" },
  serverProblem: null,
  switchingServer: false,
  app: null,
  update: null,
  settings: null,
  settingsProblem: null,
  decoders: ["h264"],
  immersive: false,
  chrome: loadChrome(),
  barShown: loadBarShown(),
  settingsSignal: 0,
  settingsTarget: null,
  settingsOnly: BOOT_SETTINGS_ONLY,
  // 这只窗口只为改设置开的，面板就得是第一帧的样子：直接同步成「打开」，不等 take_pending_settings
  // 那句异步 invoke（见 main.tsx）。否则窗口一露出来先是空控制台甚至一片空白，要再点一次托盘才出现
  openMenu: BOOT_SETTINGS_ONLY ? "app:settings" : null,
  enhance: loadEnhance(),
  adaptiveRes: loadAdaptiveRes(),
  adaptiveMode: loadAdaptiveMode(),
  hidpiRes: loadHidpiRes(),
  touchMode: loadTouchMode(),
  localCursor: loadLocalCursor(),
};

const listeners = new Set<() => void>();

/** 换了服务器设置之后最多这么久不算离线（见 switchingServer） */
const SWITCHING_MS = 15_000;
let switchingTimer: ReturnType<typeof setTimeout> | undefined;

function set(patch: Partial<State>) {
  state = { ...state, ...patch };
  syncVisibility();
  for (const l of listeners) l();
}

/** 只有正在显示的会话保持全帧率；只有当前查看的会话（不含多屏总览）播放声音 */
function syncVisibility() {
  for (const s of state.sessions) {
    s.setVisible(state.view === "grid" || state.view === s.id);
    s.setForeground(state.view === s.id);
  }
}

/** 多屏总览标签：两台以上才有意义；正在看的时候不消失 */
export const showGrid = (st: State) => st.sessions.length >= 2 || (st.view === "grid" && st.sessions.length > 0);

/**
 * 给用户看的服务器状态：连不上之后在重试的，连上之前都算离线（不在「离线」和「连接中」之间来回跳）；
 * 只有第一次连接（还没出过问题）时是连接中
 */
export type ServerStatus = "connected" | "connecting" | "offline";
export const serverStatus = (st: State): ServerStatus =>
  st.server.state === "connected" ? "connected" : st.serverProblem ? "offline" : "connecting";

/** 标签切换（Ctrl+Tab / Ctrl+数字）的顺序：多屏总览不在标签栏里，但仍是能用键盘切到的视图 */
export function tabOrder(st: State = state): View[] {
  return [...(showGrid(st) ? ["grid"] : []), ...st.sessions.map((s) => s.id), ...(st.draft ? ["new"] : [])];
}

export const store = {
  get: () => state,
  subscribe: (fn: () => void) => {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
  setServer: (server: ServerState) => {
    const was = state.server.state;
    // 换服务器时和控制端服务断开的那一下不算问题；连上了、或者新服务器有问题，就照常显示
    const lost = server.state === "disconnected" && server.reason.kind === "consoleLost";
    const switchingServer = state.switchingServer && (server.state === "connecting" || lost);
    const serverProblem =
      server.state === "disconnected"
        ? switchingServer
          ? null
          : server.reason
        : server.state === "connected"
          ? null
          : state.serverProblem;
    set({ server, serverProblem, switchingServer });
    if (server.state === "connected" && was !== "connected") for (const s of state.sessions) s.serverConnected();
  },
  /** 刚在控制台里换了服务器设置：之前的问题是旧服务器的，不算了；重连期间不算离线（见 switchingServer） */
  serverSwitched: () => {
    clearTimeout(switchingTimer);
    switchingTimer = setTimeout(() => {
      if (state.switchingServer) set({ switchingServer: false });
    }, SWITCHING_MS);
    set({ switchingServer: true, serverProblem: null });
  },
  /** 在等的被控端重新上线了（见 RemoteSession.hostOnline） */
  hostOnline: (code: number) => {
    for (const s of state.sessions) s.hostOnline(code);
  },
  setApp: (app: AppInfo) => set({ app }),
  setUpdate: (update: UpdateStatus) => set({ update }),
  /** 设置：Rust 端读完 / 改完之后发过来的那一份（见 lib/settings.ts） */
  setSettings: (settings: SettingsSnapshot) => set({ settings, settingsProblem: null }),
  setSettingsProblem: (settingsProblem: Problem | null) => set({ settingsProblem }),
  setDecoders: (decoders: Codec[]) => set({ decoders }),
  setView: (view: View) => {
    if (view === "new" && !state.draft) return store.newTab();
    set({ view, immersive: view === "new" || view === "grid" ? false : state.immersive });
  },
  setImmersive: (immersive: boolean) => set({ immersive }),
  /** 界面密度：记在本机，下次打开控制台还是上次选的 */
  setChrome: (chrome: Chrome) => {
    if (chrome === state.chrome) return;
    saveLocal(CHROME_KEY, chrome);
    set({ chrome });
  },
  /**
   * 要求打开设置面板（原生菜单的「设置…」、Command+,）：设置按钮自己听着。
   * 传 target 就顺便说明停在哪个分类、滚到哪一行（会话里的「连接偏好」走这条）
   */
  askSettings: (target?: SettingsTarget) =>
    set({ settingsTarget: target ?? null, settingsSignal: state.settingsSignal + 1 }),
  /** 设置面板定位完把 target 清掉：一次性，别让下次打开菜单又跳过去 */
  consumeSettingsTarget: () => {
    if (state.settingsTarget) set({ settingsTarget: null });
  },
  /**
   * 这只窗口是不是「只改设置」的那只（见 State 的 settingsOnly）。
   * 换成整只控制台时（托盘「打开控制台」）Rust 会发事件回来，这里跟着改
   */
  setSettingsOnly: (settingsOnly: boolean) => {
    if (settingsOnly === state.settingsOnly) return;
    set({ settingsOnly });
  },
  /**
   * 谁家的弹出层当前展开着（见 State 的 openMenu）。
   * key 传 null 表示收起；传别的 key 就是「先收回原来那个、再展开这个」，一步到位，不会两块面板同时在
   */
  setOpenMenu: (openMenu: string | null) => {
    if (openMenu === state.openMenu) return;
    set({ openMenu });
  },
  /** 窗口模式的工具栏展开 / 收起：只改可见性，不碰画面尺寸 */
  setBarShown: (barShown: boolean) => {
    if (barShown === state.barShown) return;
    saveLocal(BAR_SHOWN_KEY, barShown ? "1" : "0");
    set({ barShown });
  },
  /** 自适应分辨率：记下来，所有会话马上把开关状态发给被控端 */
  setAdaptiveMode: (adaptiveMode: AdaptiveMode) => {
    if (adaptiveMode === state.adaptiveMode) return;
    saveLocal(ADAPTIVE_MODE_KEY, adaptiveMode);
    // 两种模式下被控端都要开着自适应（它得按我们报的尺寸建虚拟屏），所以开关跟着置上
    saveLocal(ADAPTIVE_RES_KEY, "1");
    set({ adaptiveMode, adaptiveRes: true });
    // 切到自动：马上按当前窗口报一次，被控端立刻对齐；
    // 切到手动：也报一次（once），把对方就地冻结在当前尺寸上，之后拖窗口不报，等用户点「适配当前窗口」
    for (const s of state.sessions) s.applyAdaptiveMode();
  },
  setAdaptiveRes: (adaptiveRes: boolean) => {
    if (adaptiveRes === state.adaptiveRes) return;
    saveLocal(ADAPTIVE_RES_KEY, adaptiveRes ? "1" : "0");
    set({ adaptiveRes });
    for (const s of state.sessions) s.pushAdaptive();
  },
  /** 补屏清不清楚由用户定：记下来，所有会话马上按新开关重报一次窗口尺寸（被控端跟着重建补屏） */
  setHidpiRes: (hidpiRes: boolean) => {
    if (hidpiRes === state.hidpiRes) return;
    saveLocal(HIDPI_RES_KEY, hidpiRes ? "1" : "0");
    set({ hidpiRes });
    for (const s of state.sessions) s.applyHidpiRes();
  },
  /** 画面增强：记下来，所有会话马上按它重画 */
  setEnhance: (enhance: EnhanceLevel) => {
    if (enhance === state.enhance) return;
    saveLocal(ENHANCE_KEY, enhance);
    set({ enhance });
    for (const s of state.sessions) s.refreshLayout();
  },
  /** 触摸方式：记下来，所有会话马上按它处理手指 */
  setTouchMode: (touchMode: TouchMode) => {
    if (touchMode === state.touchMode) return;
    saveLocal(TOUCH_MODE_KEY, touchMode);
    set({ touchMode });
    for (const s of state.sessions) s.setTouchMode(touchMode);
  },
  /** 画面里有光标时显不显示本机的光标：记下来，所有会话马上换指针 */
  setLocalCursor: (localCursor: boolean) => {
    if (localCursor === state.localCursor) return;
    saveLocal(LOCAL_CURSOR_KEY, localCursor ? "1" : "0");
    set({ localCursor });
    for (const s of state.sessions) s.refreshCursor();
  },

  // ── 标签 ──

  /** 打开新建连接标签（已经有了就切过去） */
  newTab: () => set({ draft: state.draft ?? emptyDraft(), view: "new", immersive: false }),
  patchDraft: (patch: Partial<Draft>) => {
    if (state.draft) set({ draft: { ...state.draft, ...patch } });
  },
  /** 关闭新建连接标签。没有会话时它是唯一的标签，不能关 */
  closeDraft: () => {
    if (!state.draft || state.sessions.length === 0) return;
    // 它在最右边：关掉后显示左边那个
    const view = state.view === "new" ? state.sessions[state.sessions.length - 1].id : state.view;
    set({ draft: null, view });
  },
  /** 连上了：新建连接标签变成这个会话的标签 */
  add: (s: RemoteSession) =>
    set({
      sessions: [...state.sessions, s],
      view: s.id,
      draft: null,
      recent: state.recent.filter((r) => recentKey(r) !== recentKey(s)),
    }),
  /** 关闭会话标签（断开连接）。和浏览器一样，关掉当前标签后显示右边的，没有就显示左边的 */
  remove: (id: string) => {
    const idx = state.sessions.findIndex((s) => s.id === id);
    if (idx < 0) return;
    const s = state.sessions[idx];
    s.dispose();
    const sessions = state.sessions.filter((x) => x.id !== id);
    const recent = [
      { code: s.code, direct: s.direct, name: s.hostName, settings: s.settings },
      ...state.recent.filter((r) => recentKey(r) !== recentKey(s)),
    ].slice(0, MAX_RECENT);
    let { view, draft } = state;
    if (sessions.length === 0) {
      draft = draft ?? emptyDraft();
      view = "new";
    } else if (view === id) {
      view = sessions[idx]?.id ?? (draft ? "new" : sessions[idx - 1].id);
    }
    set({ sessions, view, draft, recent, immersive: view === state.view ? state.immersive : false });
  },
  /** 拖动标签：把会话移到第 `to` 个（只在会话之间排序） */
  move: (id: string, to: number) => {
    const from = state.sessions.findIndex((s) => s.id === id);
    if (from < 0 || from === to || to < 0 || to >= state.sessions.length) return;
    const sessions = [...state.sessions];
    const [s] = sessions.splice(from, 1);
    sessions.splice(to, 0, s);
    set({ sessions });
  },
  /** 切到相邻的标签（循环） */
  cycle: (delta: number) => {
    const tabs = tabOrder();
    const i = tabs.indexOf(state.view);
    store.setView(tabs[(i + delta + tabs.length) % tabs.length]);
  },
  /** Ctrl+1…8 切到第 n 个标签，Ctrl+9 切到最后一个（和浏览器一样） */
  selectTab: (n: number) => {
    const tabs = tabOrder();
    const v = n >= 9 ? tabs[tabs.length - 1] : tabs[n - 1];
    if (v) store.setView(v);
  },
  setDevices: (devices: SavedDevice[], saved = state.devicesSaved) => set({ devices, devicesSaved: saved }),

  setConfirm: (confirm: Confirm) => set({ confirm }),
};

export function useStore<T>(select: (s: State) => T): T {
  return useSyncExternalStore(store.subscribe, () => select(state));
}

/** 会话显示的名字：在我的设备里起过名字就用它，否则用对方的设备名，都没有就是控制码 */
export function useSessionTitle(s: RemoteSession): string {
  const alias = useStore((st) => st.devices.find((d) => d.code === s.code)?.alias ?? null);
  return alias || s.hostName || fmtCode(s.code);
}

/** 订阅单个会话的变化 */
export function useSession(s: RemoteSession | undefined): number {
  const sub = useCallback(
    (fn: () => void) => {
      if (!s) return () => {};
      const off = s.subscribe(fn);
      return () => void off();
    },
    [s],
  );
  const get = useCallback(() => (s ? s.getVersion() : 0), [s]);
  return useSyncExternalStore(sub, get);
}
