// 远程会话：输入采集 + 光标同步 + 自动重连；画面和声音在控制台的 Worker 里解码、绘制（见 console.ts）。
//
// 性能要点：
// * 画面是被控端打好的媒体包，经 WebSocket 原样进到 Worker（桌面版和网页版一样，零 JSON），
//   读一下头就把码流切片交给 VideoDecoder，画到 OffscreenCanvas 上：主线程忙的时候也不耽误；
// * 鼠标三种模式（自动 / 桌面 / 游戏，见 input.ts），按设备记住：自动模式在被控端隐藏光标时（游戏里转视角等）
//   改发相对移动并锁定本机指针；游戏模式一直这样，并让被控端把光标画进画面里（QualitySettings.drawCursor）；
// * 解码器 optimizeForLatency，帧解码后立即绘制到 desynchronized Canvas，不排队等 vsync；
// * 鼠标移动按 8ms 合并，按键/点击立即发送；
// * 不可见的会话自动降到 5fps，节省带宽与对端 CPU；
// * 画面只缩放一次：按画面在窗口里显示的大小请求分辨率，收到后按 1:1 显示（见 fit.ts）；
// * 多屏（可选，默认只看一个显示器）：同时看对方的好几个显示器，每个显示器一路画面、一个 canvas，
//   按它们在对方桌面上的位置拼在一起（见 screens.ts），鼠标在哪一块上就操作哪个显示器；
// * 弹出窗口（可选）：多屏时可以把其中一个显示器放到单独的窗口里（本机也有好几个显示器时一个窗口放一个，各自全屏，
//   见 popout.ts）。那一路画面的 canvas 换到那个窗口里，还是同一个 Worker 画；主窗口里拼的是剩下的几路，至少留一路；
// * 画面增强（可选）：要放大时在 Worker 里用显卡放大、锐化，canvas 就是显示的大小（见 enhance.ts）；
// * 只有当前正在查看的会话播放声音，其余会话通知被控端停止采集声音；
// * 本机麦克风（可选，默认关）：也只发给当前正在查看的会话，被控端放进它的虚拟麦克风（见 mic.ts）；
// * 防窥模式（可选，默认关，装了虚拟显示器驱动的 Windows、允许了辅助功能的 macOS 被控端）：对方的显示器黑屏、键盘鼠标
//   不起作用（Windows 的画面换成一块虚拟显示器）。开关跟着这个标签走：断线重连时在连接选项里带上，对方一直保持防窥；
// * 音画同步（可选）：按采集时间把画面推迟到与声音对齐后再解码显示，见 avsync.ts（也在 Worker 里）。
import {
  api,
  toProblem,
  type Codec,
  type Command,
  type DisplayInfo,
  type InputEvent,
  type MouseMode,
  type Problem,
  type QualitySettings,
  type ResumeToken,
  type RouteStats,
  type SavedDevice,
  type SessionEvent,
  type MicState,
  type UnlockFailure,
  type Platform,
  type PrivacyState,
  type StreamView,
  type SystemAction,
  type FileEntry,
  type FileError,
} from "./api";
import { download as downloadFiles, LocalFiles } from "./files";
import * as media from "./media";
import { AudioOutput } from "./audio";
import { MicCapture, type MicError } from "./mic";
import { ConnectionAttempt } from "./connection-attempt";
import { RemoteInput } from "./input";
import { resolveTouchStyle } from "./touch";
import type { AvSyncStats } from "./avsync";
import { bestCodec, codecUsable } from "./codec";
import type { MediaView } from "./console";
import { RECOVERS, type SessionNotice } from "./messages";
import { CODEC_LABEL } from "./presets";
import { loadConnDefaults } from "./conn-defaults";
import { store } from "./store";
import {
  DONE_MS,
  MAX_TRIES,
  forgetPassword,
  loadPassword,
  savePassword,
  type UnlockState,
} from "./unlock";
import { fitSize, viewMaxShort } from "./fit";
import { renderPlan, type Area, type EnhanceLevel } from "./enhance";
import { hitTest, layoutTiles, placeDisplays, type Rect } from "./screens";
import { Popout } from "./popout";

/** waiting = 对方掉线了，等它重新上线（服务器会通知，见 hostOnline） */
export type SessionState = "connecting" | "live" | "reconnecting" | "waiting" | "closed";
export type ScaleMode = "fit" | "native";

export interface Stats {
  fps: number;
  kbps: number;
  rttMs: number | null;
  width: number;
  height: number;
  decodeMs: number;
  /** 画面是从直连来的（不经过服务器） */
  direct: boolean;
  /** 选路诊断：为什么走这条路（旧版被控端没有） */
  route?: RouteStats;
}

export interface EncoderState {
  codec: Codec;
  name: string;
  hardware: boolean;
  width: number;
  height: number;
}

const BACKGROUND_FPS = 5;
/** 一个会话最多同时看几个显示器（airhand_proto::MAX_STREAMS） */
const MAX_STREAMS = 4;
/** 一个光标形状按几种比例生成的 CSS 留着（主窗口和弹出窗口里的比例可能不一样） */
const MADE_CURSORS = 4;
/** 显示区域的大小停下来这么久才按新大小请求分辨率（拖动窗口边框时不要每一下都让对方重建编码器） */
const VIEW_LIMIT_DELAY_MS = 400;
/** 窗口尺寸变化超过这么多设备像素才重报（拖边框时的零头不算，被控端另有稳定等待） */
const VIEWPORT_STEP = 8;
/**
 * 自动上报的"这算不算真的变了"滞回（见 `viewportMoved`）：按相对比例判，[VIEWPORT_STEP] 兜底下限。
 *
 * 为什么光有 [VIEWPORT_STEP] 不够：控制端的画面区域**不是常量**。被控端按报上去的尺寸建屏之后，
 * 状态条里那串"宽 × 高"的文字跟着变宽变窄，挤得画面区域少掉二十来设备像素（宽）/十几像素（高）。
 * 于是测量本身被自己上次的上报牵着走，形成闭环：
 *   报 1698×944 → 被控端建 1698×944 → 画面区域量到 1678×932（差 20×12，远超 8）
 *   → 判成"确实还差一档"补发 → 被控端建 1678×932 → 画面区域又量回 1698×944 → …
 * 4~5 秒一轮，永远停不下来，用户看到的就是"窗口尺寸和画面尺寸之间反复跳"。
 * 1.5% 正好能把这种"测量自己造成的零头"整个吸收掉，真拖窗（几十上百设备像素）照样过。
 */
const VIEWPORT_HYSTERESIS = 0.015;
/**
 * 还没报过尺寸时（刚连上）那一点短安静期（见 `scheduleViewport`）。
 * 不能是 0：hello 那一刻画面往往还在落位（工具栏、状态条），当场量到的是半路那版，
 * 被控端先按它重建一回、layout 摆好又报一回，用户看到的就是"连上之后无缘无故调了两次分辨率"。
 * 也不能长：首连不能白等一整段 `VIEWPORT_SETTLE_MS`。
 */
const VIEWPORT_FIRST_MS = 150;
/**
 * 窗口尺寸停下来这么久才报给被控端（见 `scheduleViewport`）：
 * 拖边框 / 最大化动画 / 换屏时窗口会连着变几十回，每一回都报对方就得跟着重建几十次补屏，
 * 画面来回闪。等它稳定下来再报一次，对方只按最终那一版建。
 *
 * 300ms 太短：手拖窗口边框时手上一停（例如扶一下鼠标）就会被当成"拖完了"，
 * 对方立刻按中途那版尺寸重建补屏，接着又被下一版顶掉——画面在拖的过程中来回重建。
 * 700ms 也不够宽松：慢慢拖的时候手一停就是一下秒级停顿，照样会在拖的过程中重报。
 *
 * 现在是"松手才报"为主、安静期兜底为辅（见 `flushViewport`）：macOS 拖窗口边框时 WebView 里
 * 收不到可靠的"松手"事件，但只要指针在窗口内抬起、或者窗口失焦，就当场结算那一版尺寸；
 * 收不到的时候按安静期算——拉到 1200ms，慢慢拖、中途停一下都不会中途重建。
 */
const VIEWPORT_SETTLE_MS = 1200;
/**
 * 转屏 / 换分辨率的过场（见 `resizing`）：画面整个糊掉之后，
 * * 球里始终只有一句（"正在调整屏幕"/"正在重建画面"），等久了不换说法——换一句"还在…"
 *   是把同一件事换个说法又说一遍（iOS、Android 同步去掉），真等不到有 [RESIZE_GIVE_UP_MS] 兜底；
 * * 散开不看固定时长，认"实际生效"（见 `finishResizeHint`）：新尺寸的第一帧真的画上屏了，
 *   并且被控端那块屏也真的换到这个尺寸了（`HostMsg::Displays` 里报的宽高变了，见 `noteScreenResized`），
 *   两样到齐再等 [RESIZE_PAINT_SETTLE_MS] 就散——被控端还在换的时候，过场就一直盖着；
 * * [RESIZE_GIVE_UP_MS] 是兜底（对方关了自适应分辨率、根本没打算换）：不按固定时长收场，但也不能一直盖着。
 */
/**
 * 两样都到齐之后（新尺寸的第一帧上屏、被控端那块屏也真的换到这个尺寸了，见 `finishResizeHint`），
 * 再等这么久同一尺寸没变就散开过场。
 *
 * 以前这里是"第一帧上屏之后再固定等 450ms（Windows 1500ms）"，不管被控端换没换完：Windows 上重启用
 * 虚拟显示器时耗时远超 1500ms，过场散开时屏幕还是黑的，用户看到的就是"调了很久、动画一闪、然后黑一会儿"。
 * 现在等的只是显存里那帧换成新桌面的一小截。Windows 留得多一点：热切完采集链才重建，头一帧可能还是黑的。
 */
const RESIZE_PAINT_SETTLE_MS = 160;
const RESIZE_PAINT_SETTLE_WINDOWS_MS = 450;
/**
 * 换尺寸 / 重建画面的过场从挂上起至少亮这么久（见 `resizeHintAt`）：Windows 那边要等尺寸稳定
 * （被控端 `SIZE_SETTLE`）、再热切、再重建采集，过场真要亮好几秒；但万一被控端换得飞快，
 * 过场一闪就散也是坏的——球还没看清就没了，等于没有过场。给一个下限兜住。
 */
const RESIZE_MIN_MS = 260;
const RESIZE_MIN_WINDOWS_MS = 900;
const RESIZE_GIVE_UP_MS = 8000;
/**
 * Windows 上同一件事的兜底更宽（见 `resizeGiveUpMs`）：被控端要等尺寸稳定（`SIZE_SETTLE` 1s）、
 * 躲过冷却（`SIZE_COOLDOWN` 1.5s）才热切，热切完采集链还要重建一次，连着拖几下窗口就可能超过 8 秒。
 * 到点散开时画面还没回来，露出来的就是黑屏——宁可在旧画面上多盖一会儿。
 */
const RESIZE_GIVE_UP_WINDOWS_MS = 12_000;
/**
 * 连接放弃的时限（三端统一 20 秒，iOS 见 `AppModel.connectTimeout`、Android 见 `CONNECT_GIVE_UP_MS`）。
 *
 * 以前这里是 8 秒，并且只是"把过场撤掉"——画面一片黑，既不说明也不停连接，用户只能干等。
 * 现在从握手完成（收到 hello）算起，超过这么久还没等到第一帧画面就直接停掉这次连接，
 * 只提示一次并给出重连入口（见 scheduleRetry 的 connectTimeout）。取值比被控端建屏、
 * 唤醒显示器、解锁后恢复采集这些最慢的正常路径都长，不会在"其实快好了"的时候误判。
 */
const CONNECT_GIVE_UP_MS = 20_000;
/**
 * 自适应分辨率关着时，对方根本不会按本机窗口重建那块屏：没有"新尺寸的画面"可等，
 * 进场动画走完（和 `--turn-in` 同样的 260ms）就把画面放出来，别糊着空等 8 秒
 */
const RESIZE_LOCAL_MS = 260;
/**
 * 连接 / 重连的过场不能"首帧一上来就散"（见 `firstStable`）：被控端建完屏之后，
 * 画面区域还会因为工具栏落位、状态条出现、首帧画面比例对上来再变几回，每变一回都要重建一次补屏。
 * 首帧画上屏之后再观察这么久——期间没再报尺寸、帧尺寸也没变，才算真的稳住了，过场这才散开。
 * 这段时间里到的尺寸变更先压着（见 `pushViewport`），收场时结算一次。
 */
const FIRST_STABLE_MS = 800;
/**
 * 自动投递密码最多等画面稳住这么久（见 `waitScreenStable`）。
 *
 * 锁屏状态常常在刚连上、被控端还在建屏 / 采集还没起来的时候就到了，那时候投过去对方锁屏那一侧
 * 根本没有能接输入的画面，投一次失败一次。等不到（断了、对方一直不出画面）也不能永远等：
 * 到点照样投，失败了用户还能在提示条上手动重试。
 */
const UNLOCK_STABLE_WAIT_MS = 8000;
const MAX_RETRIES = 30;
/** 等对方上线时，保险起见每隔这么久也试一次（正常情况下服务器会在对方上线时马上通知） */
const WAIT_CHECK_MS = 60_000;
/** 没连上服务器（网页版还有控制端服务）时多久试一次；连上时马上会试（serverConnected） */
const NO_SERVER_RETRY_MS = 5_000;
/**
 * 服务器的明确回答：自动重试只会被当成在猜控制码。
 * kicked：重连凭证作废了（对方断开过所有控制端，或者换了控制码），连上过的会话不再自动重连（见 connect）。
 * 端到端握手的问题要用户决定：对方的身份变了（信任新的身份？）、要配对码、版本不兼容
 */
const GIVE_UP = new Set<Problem["kind"]>([
  "codeNotFound", "rateLimited", "invalidCode", "kicked",
  "hostKeyChanged", "pairingRequired", "pairingFailed", "pairingUnavailable", "peerIncompatible",
]);
/** 与服务器（网页版还有控制端服务）的连接断了：等重新连上再试，不计入重试次数 */
const NO_SERVER = new Set<Problem["kind"]>(["notConnected", "serverLost", "serverUnreachable", "consoleLost"]);
/** 只是建议的提示：不盖住别的提示，关掉过就不再提示 */
type TipKind = "awdl" | "windowsToGo";

/**
 * 软键盘上不发文字的那几个键：KeyboardEvent.key → 发给被控端的 code（W3C KeyboardEvent.code）。
 * 手指没有物理键位，code 只能按 key 推。
 */
const KEYPAD_CODES = new Map([
  ["Enter", "Enter"], ["Backspace", "Backspace"], ["Delete", "Delete"], ["Tab", "Tab"], ["Escape", "Escape"],
  ["ArrowUp", "ArrowUp"], ["ArrowDown", "ArrowDown"], ["ArrowLeft", "ArrowLeft"], ["ArrowRight", "ArrowRight"],
  ["Home", "Home"], ["End", "End"], ["PageUp", "PageUp"], ["PageDown", "PageDown"],
]);

let nextId = 1;

export class RemoteSession {
  readonly id = `s${nextId++}`;
  /** 控制码 */
  readonly code: string;
  /** 画面：包着每一路画面的 canvas（只看一个显示器时只有一个）。键盘焦点、鼠标事件、锁定指针都在它上面 */
  readonly screen: HTMLDivElement;

  state: SessionState = "connecting";
  /** 上次断开的原因（显示时才变成文字，见 messages.ts） */
  closedReason: Problem | null = null;
  sid: number | null = null;
  hostName = "";
  hostOs = "";
  hostVersion = "";
  displays: DisplayInfo[] = [];
  /** 第 0 路画面是哪个显示器 */
  currentDisplay = 0;
  /** 对方现在每一路画面是哪个显示器（第 i 项是第 i 路） */
  shown: number[] = [0];
  /** 对方最多能同时发几路画面（hello 之前不知道，当作 1） */
  maxStreams = 1;
  /** 同时看对方所有的显示器（用户开关，默认只看一个） */
  allDisplays = false;
  hostCodecs: Codec[] = ["h264"];
  /**
   * 这次连接里"探测说支持、实际一帧也解不出来"的格式（见 `onUndecodable`）。
   * 只对这次连接有效：不写回本机能力表——一次偶发的解码失败（刚连上、换显示器那一阵）
   * 不该让这台机器以后所有连接都少一档格式，重连时（hello）清空重试
   */
  private deadCodecs = new Set<Codec>();
  /** 对方报告的平台（hello 之前为 null，这时按 hostOs 猜） */
  hostPlatform: Platform | null = null;
  /** 对方支持的系统操作（手机的返回、主页……）；电脑为空 */
  hostActions: SystemAction[] = [];
  encoder: EncoderState | null = null;
  /** 上一次把画质发给对方的时刻：这之后两秒内收到的编码器报告可能是换格式之前那个编码器的 */
  private codecAskedAt = 0;
  stats: Stats = { fps: 0, kbps: 0, rttMs: null, width: 0, height: 0, decodeMs: 0, direct: false };
  /** 画面上方的提示（显示时才变成文字，见 messages.ts） */
  notice: SessionNotice | null = null;
  /** 关掉过的建议（对方 Mac 走 Wi-Fi、对方电脑被标记成 Windows To Go）：这个标签页里不再提示（重连之后对方会再说一遍） */
  private dismissedTips = new Set<TipKind>();
  /** 被控端为什么采集不到声音（英文技术信息）；正常、或者没开声音时为 null */
  audioError: string | null = null;
  settings: QualitySettings;
  scaleMode: ScaleMode = "fit";
  /** 双向同步剪贴板文本 */
  clipboardSync = true;
  /** 播放远程声音（用户开关；实际只在当前查看的会话上播放）。刚连上时按设置里的「连接默认」来 */
  audioEnabled = loadConnDefaults().audio;
  /** 音画同步开关（当前这次会话；起点看设置里的「连接默认」，悬浮条里改的只对本次有效） */
  avSync = loadConnDefaults().avSync;
  /**
   * 音画同步时的缓冲档位（毫秒，见 avsync.ts 的 BUFFER_LEVELS；0 = 关闭）。
   * 声音多缓冲这么久，画面跟着推迟同样多：音画差不变，多出来的是吸收网络抖动的余量
   */
  avBufferMs = loadConnDefaults().avBufferMs;
  /** 对方能不能接本机的麦克风（hello 之后对方会说）；对方的版本旧、还没说时为 null：不显示麦克风 */
  micState: MicState | null = null;
  /** 对方打不开虚拟麦克风的原因（英文技术信息） */
  micDetail: string | null = null;
  /** 把本机麦克风发给对方（用户开关；实际只在当前查看的会话上发）。刚连上时按设置里的「连接默认」来 */
  micEnabled = loadConnDefaults().mic;
  /** 本机采集不了麦克风的原因（用户再打开时清掉） */
  micError: MicError | null = null;
  /** 对方的防窥模式（hello 之后对方会说）；对方不支持、还没说时为 null：不显示这个开关 */
  privacyState: PrivacyState | null = null;
  /** 没能打开防窥的原因（英文技术信息） */
  privacyDetail: string | null = null;
  /** 要防窥模式（开关）：重连时在连接选项里带上，对方就一直保持防窥。跟着对方说的状态变 */
  privacyWanted = loadConnDefaults().privacy;
  /**
   * 被控端"采集声音时本机静音"开着没有（hello 之后对方会说）。对方没有这一项（不是 macOS 14.2 以上）、
   * 还没说时为 null：不显示这个开关
   */
  muteLocal: boolean | null = null;
  /**
   * 对方开着"允许远程解锁本机屏幕"（hello 之后对方会说，见 SessionEvent 的 lock 与 hello.unlock）。
   * 对方版本旧、没说过时为 false：不显示解锁入口
   */
  unlockable = false;
  /** 对方的屏幕现在锁着没有（会话开始时一次，之后有变化再来）；没说过时为 null：按没锁处理 */
  locked: boolean | null = null;
  /** 解锁的界面状态（见 unlock.ts）：要密码、正在投递、上次失败的原因…… */
  unlockState: UnlockState = { kind: "idle" };
  /** 这个锁屏周期里自动试了几次（解开或者对方不锁了就清零，见 unlock.ts 的 MAX_TRIES） */
  private unlockTries = 0;
  /** 对方复制的文件（网页版：等用户点下载，见 files.ts）；没有时为 null */
  remoteFiles: { clip: number; items: FileEntry[] } | null = null;
  /** 正在把对方复制的文件取下来：已经取了多少、一共多少（字节） */
  download: { done: number; total: number } | null = null;
  /** 音画同步统计（约每秒更新） */
  syncStats: AvSyncStats = { skewMs: null, videoDelayMs: 0, extraMs: 0 };
  retries = 0;
  /** 这个标签里连上过：之后重连凭证作废了（对方断开过所有控制端）就不再自动重连，见 connect */
  private connectedOnce = false;

  /** 连上了（第一次和每次重连）：记进我的设备 */
  onConnected: ((s: RemoteSession) => void) | null = null;
  /** 画质设置变了：记进我的设备，下次用同样的画质连 */
  onSettingsChange: ((s: RemoteSession) => void) | null = null;
  /** 按设备记住的偏好，只在对方报告 mac 平台时用于输入 */
  swapCtrlCommand = false;
  onInputSettingsChange: ((s: RemoteSession) => void) | null = null;

  /** 变化计数，供 React useSyncExternalStore 使用 */
  version = 0;
  private listeners = new Set<() => void>();

  /** 画面和声音（在 Worker 里） */
  private readonly view: MediaView;
  /** 每一路画面的 canvas（第 i 项是第 i 路，要看哪一路之前建好、交给 Worker） */
  private readonly canvases: HTMLCanvasElement[] = [];
  /** 每一路画面的 canvas 在哪个窗口里（第 i 项是第 i 路；null = 主窗口，见 placeCanvases） */
  private readonly canvasHome: (Popout | null)[] = [];
  /** 放到单独窗口里的显示器（按名字：对方插拔显示器时序号可能变）。正在打开、还没准备好的在 opening 里 */
  private readonly popouts = new Map<string, Detached>();
  private readonly opening = new Map<string, Popout>();
  /** 每一路画面的大小（像素） */
  private frames: { w: number; h: number }[] = [{ w: 16, h: 9 }];
  /**
   * 只看一个显示器时看哪个（同时看所有的时候它是第 0 路）：用户选的，还没选过时是对方开始时给的。按名字记着：
   * 对方插拔显示器时序号可能变
   */
  private wantName: string | null = null;
  /** Worker 最近报告的平均解码耗时、音画同步状态（随下一次 stats 事件显示） */
  private decodeMs = 0;
  private videoSync: AvSyncStats = { skewMs: null, videoDelayMs: 0, extraMs: 0 };
  private readonly attempt = new ConnectionAttempt();
  private disposed = false;
  private retryTimer: number | undefined;
  /** 「解开了」状态条淡出的计时（见 unlock.ts 的 DONE_MS） */
  private unlockTimer: number | undefined;
  /** 控制码（数字），用来认出 hostOnline 通知 */
  private readonly codeNum: number;
  /** 重连凭证：连上过就有，重连时带上（对方换了控制码就作废） */
  private resume: ResumeToken | null = null;
  /** 对方的端到端加密公钥：我的设备里记着的，或者第一次连上时记下的；之后只认它（对不上是 hostKeyChanged） */
  hostKey: string | null = null;
  /** 安全码（连上之后才有）：对方托盘里显示的是同一个 */
  safety: string | null = null;
  /** 下一次连接用的配对码（用户刚输入的），连上之后就不要了 */
  private pairing: string | null = null;
  /** 最近一次开始连接、最近一次收到对方上线通知的时刻 */
  private attemptAt = 0;
  private onlineAt = -1;


  // 声音：解码在 Worker 里，解出来的直接交给音频线程
  readonly audio = new AudioOutput((port) => this.view.setAudio(port));
  // 麦克风：音频线程采集到的直接交给 Worker 编码、发出去
  private readonly mic = new MicCapture((port) => this.view.setMic(port));
  private foreground = false;
  /** 当前是否已让被控端发送声音 */
  private audioOn = false;
  /** 当前是否已让被控端打开麦克风 */
  private micOn = false;
  /** 在采集本机的麦克风（打开中也算） */
  private micCapturing = false;
  /** 音画同步是否生效 */
  private syncOn = false;

  // 布局
  private hostEl: HTMLElement | null = null;
  private resizeObs: ResizeObserver | null = null;
  /** 画面的显示区域（设备像素）；还没挂到页面上时为 null */
  private viewport: { w: number; h: number } | null = null;
  /**
   * 最近告诉被控端的看哪几个显示器（view 命令的 streams，每一路带着按显示区域要的短边上限，见 updateView）；
   * 还没告诉过时为 null
   */
  private sentView: StreamView[] | null = null;
  /** 最近一次告诉对方的窗口尺寸（见 pushViewport）：尺寸变了才重报，重连时清空 */
  private sentViewport: { w: number; h: number; scale: number } | null = null;
  /** 过场期间布局又变出来的那一版尺寸（见 `pushViewport`）：等过场收场时结算，别追着报 */
  private deferredViewport: { w: number; h: number; scale: number } | null = null;

  /** 正在等被控端按新尺寸重排画面（过场界面用，见 showResizeHint）：这期间画面是糊的 */
  resizing = false;
  /** 这一次换尺寸是往横屏还是竖屏走：过场球中心那张图标按它指方向（和 iOS / Android 的转屏过场一致） */
  resizingLandscape = false;
  /** 过场球里那行尺寸：目标尺寸，新尺寸的第一帧画上来之后换成真值 */
  resizeSize = "";
  /** 这次过场是「重建画面」而不是换尺寸（见 rebuildCaptureHint）：尺寸没变、不写数字，文案也换成重建 */
  rebuilding = false;
  /**
   * 这次连接有没有过一帧画面画上屏（连上之后重置，见 start）。
   * 首次连接的过场要一直盖到第一帧出来（见 `turning`），不能只等 hello
   */
  painted = false;
  /**
   * 首帧之后的稳定观察结束了没有（见 [FIRST_STABLE_MS]）：false 时连接过场继续盖着。
   * 没在连接时是 true——不该凭空多盖一层过场
   */
  firstStable = true;
  /** 连接过场的收场计时（见 `restartFirstSettle`） */
  private firstSettleTimer: number | undefined;
  /** 稳定观察从什么时候开始算（毫秒时间戳，0 表示没在观察）：一直在变也不能永远盖着 */
  private firstSettleFrom = 0;
  /** 开始切的时候画面是多大（用来认出"还是旧尺寸的帧"） */
  private resizeFrom: { w: number; h: number } | null = null;
  /**
   * 过场期间最近一次"已上屏的新画面尺寸"（见 onPainted）。尺寸一变就重新算，
   * 只有这个尺寸真的生效了才散开过场——散开时屏幕上那帧才是调整后的画面
   */
  private resizeSettledKey = "";
  /**
   * 被控端那块屏已经真的换到新尺寸了（见 `noteScreenResized`）：`HostMsg::Displays` 里报的宽高
   * 不再是开始切之前那个尺寸。收场要等它——只看画面的话，画面先到、桌面还没换完，散开就露黑屏
   */
  private resizeApplied = false;
  /**
   * 开始切之前那块屏报的宽高（见 `noteScreenResized`）：和它比才知道被控端那块屏换没换。
   * 不拿画面的尺寸当基准——画面可能被按带宽缩过，和屏不一定一样大
   */
  private resizeFromDisplay: { w: number; h: number } | null = null;
  /** 新尺寸的第一帧什么时候画上屏的（毫秒时间戳，0 表示还没到） */
  private resizePaintedAt = 0;
  /** "实际生效"这一版的收场计时从什么时候开始算（毫秒时间戳，0 表示两样还没到齐） */
  private resizeReadyAt = 0;
  private resizeSettleTimer: number | undefined;
  private resizeGiveUpTimer: number | undefined;
  private resizeLocalTimer: number | undefined;
  /** 这次过场是什么时候挂上的（见 [RESIZE_MIN_MS]）：散开前至少亮这么久，别一闪就没了 */
  private resizeHintAt = 0;
  /** 窗口还在变时暂存这次上报（见 `scheduleViewport`）：窗口停下来才真的发出去 */
  private viewportSettleTimer: number | undefined;
  /** 「自适应分辨率」开关还没说出去（要等首报的尺寸发了之后再说，见 `scheduleViewport`） */
  private adaptiveAfterViewport = false;
  /** 暂存那一报要不要挂过场（见 `scheduleViewport` / `flushViewport`） */
  private pendingViewportHint = true;
  /** 首次连接的过场不能一直盖着：对方迟迟不出画面时到点放出来（见 start） */
  private firstFrameTimer: number | undefined;
  private viewTimer: number | undefined;
  /** 最近一次想改显示区域要的大小的时刻（与 performance.now() 同一时基） */
  private viewAt = -Infinity;
  /** 最近告诉 Worker 的每一路画面的显示方式（见 sendLayout） */
  private sentLayouts: string[] = [];

  // 输入
  private interactive = false;
  private visible = true;
  private readonly input: RemoteInput;
  /** 触摸屏用的软键盘（一个藏着的输入框，见 openKeyboard）：没有它，手指点不开系统的键盘 */
  private keypad: HTMLTextAreaElement | null = null;
  /** 软键盘上次的值：靠前后对比知道新打了什么字、删了几个 */
  private keypadPrev = "";
  /** 输入法正在组字（拼音还没选字）：这时候不发，等组完 */
  private keypadComposing = false;
  /** 软键盘开着没有（界面上的按钮据此变状态） */
  keypadOpen = false;

  // 光标
  private cursorRaw: CursorImage | null = null;
  /** 被控端按槽位缓存的光标形状（动画光标反复用到的那几帧，见 media.ts），只在一个会话里有效 */
  private cursorSlots = new Map<number, CursorImage>();
  private cursorVisible = true;
  /** 被控端的光标已经画在画面里了（软件光标）：鼠标照常用绝对坐标，本地光标显不显示看设置（store 的 localCursor） */
  private cursorInFrame = false;
  /** 每个画面（主窗口的、弹出窗口的）现在的 CSS cursor */
  private cursorCss = new WeakMap<object, string>();

  /**
   * `saved`：我的设备里记着的这台电脑。带着上次的重连凭证连，对方不在线时等它上线（见 [`open`]），
   * 连上之前标签上就显示它的名字
   */
  constructor(
    code: string,
    settings: QualitySettings,
    saved?: Pick<SavedDevice, "resume" | "name" | "os" | "hostKey" | "mouse" | "swapCtrlCommand">,
    pairing?: string | null,
  ) {
    this.code = code;
    this.codeNum = Number(code.replace(/\D/g, ""));
    this.settings = settings;
    if (saved) {
      this.resume = saved.resume;
      this.hostName = saved.name;
      this.hostOs = saved.os;
      this.hostKey = saved.hostKey ?? null;
    }
    this.pairing = pairing ?? null;
    // 松手即结算窗口尺寸（见 `flushViewport`）：拖边框时窗口变几十次，收得到抬手就当场报，
    // 收不到（拖的是系统标题栏）就靠 `VIEWPORT_SETTLE_MS` 的安静期兜底。第三个参数 true 走捕获阶段，
    // 画面区里自己吞掉了 pointerup 也能收到
    window.addEventListener("pointerup", this.flushViewport, true);
    window.addEventListener("mouseup", this.flushViewport, true);
    window.addEventListener("blur", this.flushViewport);
    this.screen = document.createElement("div");
    this.screen.className = "remote-screen";
    this.screen.tabIndex = 0;
    const first = this.newCanvas(null);
    this.canvases.push(first);
    this.canvasHome.push(null);
    this.view = api.view(first, {
      size: (stream, w, h) => {
        this.frames[stream] = { w, h };
        this.layout();
      },
      paint: (_stream, w, h) => this.onPainted(w, h),
      cursor: (pkt) => this.onCursor(pkt),
      undecodable: (codec) => this.onUndecodable(codec),
      recovered: () => {
        if (this.notice?.kind === "h264Undecodable") { this.notice = null; this.emit(); }
      },
      stats: (decodeMs, sync) => {
        this.decodeMs = decodeMs;
        this.videoSync = sync;
      },
    });
    this.input = this.newInput(this.screen, (x, y) => this.locate(x, y));
    this.swapCtrlCommand = saved?.swapCtrlCommand ?? false;
    // 这台电脑上次用的鼠标模式（不算换：不用告诉谁）。之后用户换了（菜单、快捷键）：告诉对方画不画光标、记下来
    this.input.setMode(saved?.mouse ?? "auto", false);
    this.audio.onClock = (hostUs, localMs, appliedMs) => this.view.audioClock(hostUs, localMs, appliedMs);
    this.audio.onUnsupported = () => {
      this.notice = { kind: "noOpus" };
      this.emit();
    };
    // 本机的麦克风没了（拔掉了）：关掉，再打开时重新找
    this.mic.onEnded = () => this.micFailed("noDevice");
  }

  /**
   * 一个画面（主窗口的，或者弹出窗口的，见 popout.ts）上的鼠标键盘。`locate`：指针在第几路画面上的哪里。
   * 几个画面的鼠标模式是同一个：在哪个画面上换了（快捷键），别的也跟着换
   */
  private newInput(screen: HTMLElement, locate: (x: number, y: number) => { x: number; y: number; stream: number }) {
    const input = new RemoteInput(
      screen,
      () => this.sid !== null && !this.disposed,
      (events) => {
        if (this.sid !== null) this.command({ cmd: "input", sid: this.sid, events });
      },
      locate,
    );
    input.setTouchStyle(this.touchStyle);
    // 鼠标切换了绝对 / 相对、锁定了 / 解除了：本机指针显示与否、工具栏的状态跟着变
    input.onModeChange = () => {
      this.applyCursor();
      this.emit();
    };
    input.shouldSwapCtrlCommand = () => this.hostPlatform === "mac" && this.swapCtrlCommand;
    input.onMouseMode = (mode) => {
      for (const other of this.inputs) if (other !== input && other.mode !== mode) other.setMode(mode, false);
      this.pushSettings();
      this.emit();
      this.onInputSettingsChange?.(this);
    };
    // 网页版：在画面上按粘贴键时，浏览器给的剪贴板里有这里复制的文件就先公告给对方（见 files.ts），粘贴键随后才发。
    // 桌面版的本机剪贴板由 Rust 端自己同步
    if (api.kind === "web") {
      input.onPaste = (e) => {
        const files = LocalFiles.fromDataTransfer(e.clipboardData);
        if (files && this.offerFiles(files)) e.preventDefault();
      };
      // 五根手指轻点画面：开 / 关软键盘（和手机端一样，见 touch.ts）
      input.onKeyboard = () => this.toggleKeyboard();
    }
    return input;
  }

  /** 现在该用哪种触摸方式（见 store 的 touchMode） */
  private get touchStyle() {
    return resolveTouchStyle(store.get().touchMode, this.hostPlatform);
  }

  /** 触摸方式变了（工具栏里切的，见 store 的 setTouchMode）：所有画面上的手指马上按新的方式处理 */
  setTouchMode(mode: Parameters<typeof resolveTouchStyle>[0]) {
    const style = resolveTouchStyle(mode, this.hostPlatform);
    for (const input of this.inputs) input.setTouchStyle(style);
  }

  /** 所有画面上的鼠标键盘：主窗口的和每个弹出窗口的 */
  private get inputs(): RemoteInput[] {
    return [this.input, ...[...this.popouts.values()].map((d) => d.input)];
  }

  // ───────────────────────── 订阅 ─────────────────────────

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  getVersion = () => this.version;

  private emit() {
    // 弹出窗口里的画面：连着的时候就能操作（主窗口的由 CanvasHost 管，见 setInteractive）
    const live = this.state === "live" && !this.disposed;
    for (const d of this.popouts.values()) if (d.input.interactive !== live) d.input.interactive = live;
    this.version++;
    for (const l of this.listeners) l();
  }

  // ───────────────────────── 连接 ─────────────────────────

  /** 建立连接。首次连接失败会抛出错误。 */
  async start(): Promise<void> {
    const gen = this.attempt.begin();
    // 重连后旧连接的事件可能还会到达，按 gen 丢掉（画面、声音由 Worker 按连接分开：新的连接从头开始）
    const onEvent = (ev: SessionEvent) => {
      if (this.attempt.accepts(gen)) this.onEvent(ev);
    };
    this.hostPlatform = null;
    // 光标的槽位是被控端为一个会话分配的：新的会话从头开始
    this.cursorSlots.clear();
    // 在连接之前清掉旧提示：被控端紧跟在 Hello 后面发的提示可能比 connect 的返回值先到
    this.notice = null;
    this.audioError = null;
    // 新的会话：对方在 hello 之后重新说它能不能接麦克风，打开了的话那时再告诉它
    this.micState = null;
    this.micDetail = null;
    this.micOn = false;
    // 防窥模式也一样：对方重新说。要不要在握手里就告诉它（下面的连接选项）
    this.privacyState = null;
    this.privacyDetail = null;
    // "采集时本机静音"：对方在 hello 之后重新说
    this.muteLocal = null;
    // 解锁：对方重新说锁没锁（见 SessionEvent 的 lock）
    this.unlockable = false;
    this.locked = null;
    this.unlockState = { kind: "idle" };
    this.unlockTries = 0;
    this.attemptAt = performance.now();
    // 新的一次连接：第一帧还没来（首次连接的过场要一直盖到画面出来，见 turning）
    this.painted = false;
    // 首帧之后的稳定观察也重新算：建屏期间画面区域还会变几回，见 `firstStable`
    this.firstStable = false;
    this.firstSettleFrom = 0;
    clearTimeout(this.firstSettleTimer);
    this.firstSettleTimer = undefined;
    let info;
    // 开始时的画质、要不要声音、看哪几个显示器在端到端握手里就告诉对方：它一开始就按这个建编码器，
    // 不用先建一个默认的再重建（重连时知道对方有哪些显示器；第一次连时不知道，对方先看主显示器）
    const sent = this.effectiveSettings();
    const audio = this.audioEnabled && this.foreground;
    const view = this.wantedView();
    this.placeCanvases(view.map((v) => v.display));
    this.sentView = null;
    try {
      info = await api.connect(
        this.code,
        {
          resume: this.resume,
          hostKey: this.hostKey,
          pairing: this.pairing,
          settings: sent,
          route: loadConnDefaults().route,
          audio,
          view,
          privacy: this.privacyWanted,
        },
        this.view,
        onEvent,
        this.clipboardSync,
      );
    } catch (e) {
      // A Closed event already decided whether to retry. An old failure must
      // not overwrite that decision, or restart a deliberately declined call.
      if (!this.attempt.accepts(gen) || this.disposed) return;
      throw e;
    } finally {
      this.attempt.finish(gen);
    }
    if (!this.attempt.accepts(gen) || this.disposed) {
      this.command({ cmd: "disconnect", sid: info.sid });
      return;
    }
    this.resume = info.resume;
    // 第一次连上（或者用户信任了新的身份）：记下对方的公钥，之后只认它；配对码用过了
    this.hostKey = info.hostKey;
    this.safety = info.safety;
    this.pairing = null;
    this.connectedOnce = true;
    this.sid = info.sid;
    // 新的一次连接：窗口尺寸得重新报一遍（被控端那边可能换了，要按这边的尺寸重建虚拟显示器）
    this.sentViewport = null;
    this.hostName = info.hostName;
    this.hostOs = info.hostOs;
    // 收到对方的 hello 才算开始；
    // hello 也可能比这里先到，那时已经是 live 了
    this.retries = 0;
    this.closedReason = null;
    // 连接过程中设置变了（例如 Hello 先到，换了编码格式，那时还没有 sid 发不出去）：重发
    if (!sameQuality(this.effectiveSettings(), sent)) this.pushSettings();
    // 窗口尺寸连上之后必须重报一次（上面刚把记下的清了）：被控端是连上之后才建采集/补屏的，
    // 挂在页面上时补报的那一次往往在连接建立之前就发出去了、到不了对方。
    // 走 `scheduleViewport` 而不是当场报：这一报要等画面区域摆好再发（见 `scheduleViewport`），
    // 当场量到的是半路那版，白白让对方多重建一次
    this.scheduleViewport(false);
    // 「自适应分辨率」开着的状态也必须说一次：被控端只认开了它的那个控制端报的尺寸（见 `pushAdaptive`），
    // 没收到就一直按默认的 1080p 建屏。以前只在 `pushSettings` 里跟着画质一起发，首次连接画质没变、
    // 那里不会跑，于是第一次连上总要「切手动再切回自动」（`applyAdaptiveMode` 会重发）才按窗口对齐。
    // 顺序照 `pushSettings`：尺寸先到（对方先记下）、开关后到（这时它按记下的尺寸建，不用等稳定那 800ms）。
    // 所以不能当场发——首报的尺寸还要等一帧级的安静期（见 `scheduleViewport`），当场发就成开关先到了
    this.adaptiveAfterViewport = true;
    // 兜底：对方一直不出画面（显示器离线、编码器起不来、被系统挡了采集）时不再无限等下去。
    // 到点就**停掉这次连接**，而不是把过场撤了留一片黑：什么时候放弃只由这一处决定，
    // 放弃时只说一句（见 scheduleRetry 的 connectTimeout 分支），等待期间不往动画上叠失败文案
    clearTimeout(this.firstFrameTimer);
    this.firstFrameTimer = window.setTimeout(() => {
      if (this.painted || this.disposed) return;
      // 先真的把这条会话断掉（scheduleRetry 第一件事就是把 sid 清掉，那里再断就晚了）
      if (this.sid !== null) this.command({ cmd: "disconnect", sid: this.sid });
      this.scheduleRetry({ kind: "connectTimeout" });
    }, CONNECT_GIVE_UP_MS);
    // 看哪几个显示器：对方按握手里的开始（空的是主显示器）。Hello 先到了的话，现在想看的可能已经不一样了
    if (view.length) this.sentView = view;
    this.updateView(true);
    // 对方已经按握手里说的开始（或者没有开始）发声音；连接期间变了（例如切换了标签）再告诉对方
    this.audioOn = audio;
    if (audio) this.audio.enable();
    this.applySyncState();
    this.syncAudio();
    this.emit();
    this.onConnected?.(this);
  }

  /**
   * 连一次。重连凭证作废了（服务器回答 kicked：对方断开过所有控制端，或者换了控制码）就丢掉它：
   * 还没连上过（从我的设备打开、等对方上线时）就用控制码直接连；连上过就不再自动重连（抛出 kicked，见 GIVE_UP）。
   */
  private async connect(): Promise<void> {
    try {
      await this.start();
    } catch (e) {
      if (toProblem(e).kind !== "kicked" || this.resume === null || this.disposed) throw e;
      this.resume = null;
      if (this.connectedOnce) throw e;
      await this.start();
    }
  }

  /**
   * 第一次连接。带着重连凭证（我的设备里保存的）时，对方不在线不算失败：
   * 进入"等待对方上线"，对方一上线就连上（和断线后等对方一样）。其它失败照样抛出。
   *
   * 凭证作废了服务器回答的是 kicked（connect 已经改用控制码连过了），不是 hostOffline：
   * 所以对方不在线时不用再拿控制码试一次——那样会算一次猜错，占掉这个 IP 的额度
   */
  async open(): Promise<void> {
    try {
      await this.connect();
    } catch (e) {
      const p = toProblem(e);
      if (p.kind !== "hostOffline" || this.disposed) throw e;
      this.scheduleRetry(p);
    }
  }

  /** 重连凭证（连上过才有）：记进我的设备，下次对方不在线时可以等它 */
  get resumeToken(): ResumeToken | null {
    return this.resume;
  }

  /**
   * 会话断了 / 重连失败之后：按原因决定什么时候再试。
   *
   * 重连都带着凭证，服务器不会把它们当成猜控制码，对方不在线时回答 hostOffline 并在对方上线时通知，
   * 所以等对方的时候不用反复尝试，也不限次数。
   */
  private scheduleRetry(reason: Problem | null) {
    if (this.disposed) return;
    this.sid = null;
    this.syncAudio();
    this.syncMic();
    this.closedReason = reason;
    clearTimeout(this.retryTimer);
    const kind = reason?.kind;
    // 连上了但一直没画面：这次连接真的停掉，不自动重连（重连入口在断开的卡片上，用户自己决定）。
    // 只在超时这一处产生，等待期间不会有任何"失败原因"挤到过场动画下面
    if (kind === "connectTimeout") {
      this.retries = 0;
      this.state = "closed";
      this.emit();
      return;
    }
    let delay: number;
    if (kind === "hostOffline") {
      this.state = "waiting";
      this.retries = 0;
      // 上线通知和 connect 的回答不走同一条通道，可能先到：这次连接开始之后收到过通知就马上再试
      delay = this.onlineAt >= this.attemptAt ? 0 : WAIT_CHECK_MS;
    } else if (kind && GIVE_UP.has(kind)) {
      this.state = "closed";
      this.emit();
      return;
    } else if (kind && NO_SERVER.has(kind)) {
      this.state = "reconnecting";
      delay = NO_SERVER_RETRY_MS;
    } else {
      if (this.retries >= MAX_RETRIES) {
        this.state = "closed";
        this.emit();
        return;
      }
      this.state = "reconnecting";
      delay = Math.min(1000 * 2 ** Math.min(this.retries, 3), 8000);
      this.retries++;
    }
    this.emit();
    this.retryTimer = window.setTimeout(() => this.retryNow(), delay);
  }

  private retryNow() {
    clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    if (this.disposed || this.attempt.attempting) return;
    this.connect().catch((e) => this.scheduleRetry(toProblem(e)));
  }

  /** 服务器通知：控制码为 `code` 的被控端重新上线了 */
  hostOnline(code: number) {
    if (code !== this.codeNum || this.disposed) return;
    this.onlineAt = performance.now();
    if (this.state === "waiting") this.retryNow();
  }

  /** 与服务器（重新）连上了：服务器不记得断线前谁在等谁，在等的会话马上再试一次 */
  serverConnected() {
    const kind = this.closedReason?.kind;
    if (this.state === "waiting" || (this.state === "reconnecting" && kind && NO_SERVER.has(kind))) this.retryNow();
  }

  /**
   * 带着用户输入的配对码重新连：对方要求配对（pairingRequired / pairingFailed），或者对方的身份变了
   * （hostKeyChanged，用户确认是对方重装了）。配对码认的就是对方，连上之后记下对方现在的公钥；
   * 身份变了不能不验证就换成新的：hostKeyChanged 服务器也伪造得出来（见 airhand_proto::handshake 的"身份"）
   */
  pairWith(pairing: string) {
    this.pairing = pairing.replace(/\D/g, "");
    this.reconnect();
  }

  /** 手动重连（关闭状态下） */
  reconnect() {
    if (this.disposed) return;
    this.retries = 0;
    this.state = "reconnecting";
    this.emit();
    this.retryNow();
  }

  dispose() {
    this.disposed = true;
    this.attempt.invalidate();
    clearTimeout(this.retryTimer);
    clearTimeout(this.firstFrameTimer);
    clearTimeout(this.firstSettleTimer);
    clearTimeout(this.viewportSettleTimer);
    window.removeEventListener("pointerup", this.flushViewport, true);
    window.removeEventListener("mouseup", this.flushViewport, true);
    window.removeEventListener("blur", this.flushViewport);
    this.input.dispose();
    this.view.dispose();
    clearTimeout(this.viewTimer);
    if (this.sid !== null) this.command({ cmd: "disconnect", sid: this.sid });
    this.sid = null;
    this.state = "closed";
    this.audio.disable();
    this.syncMic();
    this.detach();
    for (const name of [...this.popouts.keys()]) this.dropPopout(name);
    for (const p of this.opening.values()) p.close();
    this.opening.clear();
    this.emit();
  }

  // ───────────────────────── 事件 ─────────────────────────

  private onEvent(ev: SessionEvent) {
    switch (ev.type) {
      case "hello":
        this.state = "live";
        this.hostName = ev.hostname;
        this.hostOs = ev.os;
        this.hostPlatform = ev.platform;
        // 触摸方式：自动时电脑用触摸板、手机平板用触屏（见 touch.ts 的 resolveTouchStyle），
        // 得等知道了被控端是什么系统才能定，所以在这里再来一次
        this.setTouchMode(store.get().touchMode);
        // 手机点的是触屏，没有鼠标模式（工具栏也不显示）：一律按自动
        if ((ev.platform === "android" || ev.platform === "ios") && this.input.mode !== "auto") {
          for (const input of this.inputs) input.setMode("auto", false);
          this.pushSettings();
        }
        this.hostActions = ev.actions;
        // 对方开着「允许远程解锁本机屏幕」时才有解锁入口（锁没锁看紧接着的 lock 事件）
        this.unlockable = ev.unlock;
        // iPhone / iPad 只能看（iOS 不允许别的应用注入触摸）：说一声，免得以为是出了问题
        if (ev.platform === "ios") this.notice = { kind: "iosViewOnly" };
        this.hostVersion = ev.version;
        this.maxStreams = Math.max(1, ev.maxStreams ?? 1);
        this.setShown(ev.displays, ev.current, ev.shown);
        this.hostCodecs = ev.codecs;
        // 新的一次连接（或断线重连）：上次证实解不出来的格式再试一次（见 `deadCodecs`）
        this.deadCodecs.clear();
        this.fitCodec();
        this.layout();
        this.updateView();
        break;
      case "displays":
        // 对方补上了显示器（虚拟显示器）、插回了显示器：撤下"没有显示器"
        if (ev.displays.length > 0 && this.notice?.kind === "noDisplays") this.notice = null;
        this.setShown(ev.displays, ev.current, ev.shown);
        // 换尺寸的过场等这一声：被控端那块屏真的换到新尺寸了才散（见 `noteScreenResized`）
        this.noteScreenResized();
        this.layout();
        // 同时看所有显示器时：对方插上了新的显示器也要看
        this.updateView();
        break;
      case "stats":
        this.stats = {
          fps: ev.fps,
          kbps: ev.kbps,
          rttMs: ev.rttMs,
          width: ev.width,
          height: ev.height,
          decodeMs: this.decodeMs,
          direct: ev.direct,
          route: ev.route,
        };
        this.syncStats = this.videoSync;
        break;
      case "encoder":
        // 工具栏、画质面板显示的是第 0 路画面的编码器（各路的画质设置一样）
        if ((ev.stream ?? 0) !== 0) return;
        this.encoder = { codec: ev.codec, name: ev.name, hardware: ev.hardware, width: ev.width, height: ev.height };
        // 这里只更新编码器信息：编码器换了新尺寸不等于新画面已经画出来，
        // 过场的收场只认 Worker 报的"新尺寸第一帧上屏"（见 onPainted），拿旧画面凑数会闪一下旧的
        // 被控端报上来的格式和这里请求的不一样：它那台机器出不了请求的格式（回退到别的了，
        // 见被控端 host/pipeline.rs 的 degrade_codec）。跟着改成实际在用的，
        // 否则每次改画质都会重新请求一遍它出不了的格式、白黑一次
        if (ev.codec !== this.settings.codec && performance.now() - this.codecAskedAt > 2000) {
          console.warn(`host fell back to ${ev.codec} (asked for ${this.settings.codec})`);
          this.updateSettings({ ...this.settings, codec: ev.codec, manualCodec: false });
        }
        break;
      case "mic":
        this.micState = ev.state;
        this.micDetail = ev.detail;
        this.syncMic();
        break;
      case "privacy":
        this.privacyState = ev.state;
        this.privacyDetail = ev.detail;
        // 开关跟着对方说的变：别的控制端打开 / 关掉了、没能打开，都以对方的为准
        this.privacyWanted = ev.state === "on" || ev.state === "starting";
        break;
      case "muteLocal":
        // 开关跟着对方说的变：别的控制端改过、它自己菜单里改过，都以对方的为准
        this.muteLocal = ev.on;
        break;
      case "clipboardFiles":
        this.remoteFiles = { clip: ev.clip, items: ev.items };
        break;
      case "fileError":
        this.notice = { kind: "fileError", name: ev.name, error: ev.error };
        break;
      case "notice": {
        const n = ev.notice;
        if (n.kind === "captureRecovered" || n.kind === "audioRecovered") {
          // 对方的问题自己恢复了：撤下对应的提示（别的提示不动）
          if (n.kind === "audioRecovered") this.audioError = null;
          if (this.notice?.kind === RECOVERS[n.kind]) this.notice = null;
        } else if (n.kind === "captureFailed") {
          // 采集失败一律不出提示：断开重连、重建画面、换分辨率时采集链本来就要断一下再拉起来，
          // 这期间报的"屏幕采集失败，正在重试"是预期内的，横幅只会让人以为出了故障。
          // 原因留在控制台给排查用
          console.warn(`screen capture failed on host, retrying: ${n.detail}`);
        } else if (n.kind === "missingPermissions" && !n.screen && !n.input) {
          // 对方把权限都打开了：撤下之前的权限提示
          if (this.notice?.kind === "missingPermissions" || this.notice?.kind === "androidNoInput") this.notice = null;
        } else if (n.kind === "missingPermissions" && this.hostPlatform === "android") {
          // 对方是手机：缺的是 Airhand 的"远程操作"（无障碍服务），不是 Mac 的系统权限
          this.notice = { kind: "androidNoInput" };
        } else if (n.kind === "awdl") {
          // 只是建议：不盖住正在显示的其它提示，关掉过就不再提示；对方插上网线、暂停了 AWDL 时撤下
          if (!n.active) {
            if (this.notice?.kind === "awdl") this.notice = null;
          } else if (!this.notice && !this.dismissedTips.has(n.kind)) {
            this.notice = n;
          }
        } else if (n.kind === "windowsToGo") {
          // 同上：只是建议（改对方的注册表、重启），不盖住别的提示，关掉过就不再提示
          if (!this.notice && !this.dismissedTips.has(n.kind)) this.notice = n;
        } else if (n.kind === "audioFailed") {
          // 声音采集失败一律不提示（横幅、声音菜单里的原因都不留）：重连、重建画面、换分辨率时对方的
          // 音频链本来就要重开一遍，这条"无法采集声音"没有任何信息量，只会让人以为出了故障。
          // 原因只留在控制台给排查用
          console.warn(`audio capture failed on host: ${n.detail}`);
          this.audioError = null;
          if (this.notice?.kind === "audioFailed") this.notice = null;
        } else {
          this.notice = n;
        }
        break;
      }
      case "lock":
        this.locked = ev.locked;
        this.unlockable = ev.unlockable;
        this.emit();
        void this.onLockChanged();
        break;
      case "unlockResult":
        if (ev.ok) {
          // 解开了：状态条显示几秒后淡出（再锁上时 lock 事件会重来一遍）
          this.unlockTries = 0;
          this.unlockState = { kind: "done" };
          window.clearTimeout(this.unlockTimer);
          this.unlockTimer = window.setTimeout(() => {
            if (this.unlockState.kind === "done") {
              this.unlockState = { kind: "idle" };
              this.emit();
            }
          }, DONE_MS);
        } else {
          this.unlockState = { kind: "failed", reason: ev.reason };
        }
        this.emit();
        break;
      case "closed":
        if (this.disposed) return;
        this.attempt.invalidate();
        clearTimeout(this.retryTimer);
        for (const input of this.inputs) input.reset();
        if (ev.retry) {
          this.scheduleRetry(ev.reason);
        } else {
          // 对方主动断开：不自动重连
          this.sid = null;
          this.syncAudio();
          this.syncMic();
          this.closedReason = ev.reason;
          // 对方换了控制码 / 断开了所有控制端：凭证作废了（断开所有控制端时对方换了密钥），
          // 之后手动重连就是普通的连接请求
          if (ev.reason.kind === "codeChanged" || ev.reason.kind === "kicked") this.resume = null;
          this.state = "closed";
          this.emit();
        }
        return;
    }
    this.emit();
  }

  // ───────────────────────── 解锁屏幕（见 unlock.ts） ─────────────────────────

  /**
   * 对方的锁屏状态变了（见 SessionEvent 的 lock，以及方案文档的「交互」）：锁上了就自动输一次存着的密码，
   * 没存过、或者这一轮已经试满 MAX_TRIES 次了就弹窗让用户自己输；解开了就把这一轮的计数清零
   */
  private async onLockChanged() {
    if (this.locked !== true) {
      this.unlockTries = 0;
      window.clearTimeout(this.unlockTimer);
      if (this.unlockState.kind !== "idle") {
        this.unlockState = { kind: "idle" };
        this.emit();
      }
      return;
    }
    // 对方没开这个开关（或者平台做不到）：不打扰用户，界面上也不显示解锁入口
    if (!this.unlockable || this.disposed) return;
    if (this.unlockTries >= MAX_TRIES) {
      this.unlockState = { kind: "failed", reason: "denied" };
      this.emit();
      return;
    }
    const password = await loadPassword(this.hostKey);
    if (this.disposed || this.sid === null) return;
    if (password === null || password === "") {
      // 没存过（第一次连、或者换过机器）：弹一次窗
      this.askUnlock(null);
      return;
    }
    // 锁屏状态往往在刚连上、对方还在建屏 / 采集还没起来的时候就到了：那时候投过去，
    // 对方锁屏那一侧根本没有能接输入的画面，投一次失败一次。等画面真的稳住再投（见 `waitScreenStable`）
    await this.waitScreenStable(UNLOCK_STABLE_WAIT_MS);
    if (this.disposed || this.sid === null || this.locked !== true) return;
    await this.sendUnlock(password, false);
  }

  /**
   * 失败条上点「重试」：本机存着密码就直接再投一次（不再弹窗让人重输一遍同样的东西）；
   * 没存过密码、或者这一轮已经手动重试到 [MAX_TRIES] 次了才弹窗要密码——
   * 后者是为了让人换个密码试，而不是拿同一个密码一直打对方的锁屏
   */
  async retryUnlock(reason: UnlockFailure | null = null): Promise<void> {
    if (!this.unlockable || this.disposed) return;
    if (this.unlockTries < MAX_TRIES) {
      const password = await loadPassword(this.hostKey);
      if (this.disposed || this.sid === null) return;
      if (password !== null && password !== "") {
        await this.sendUnlock(password, false);
        return;
      }
    }
    this.askUnlock(reason);
  }

  /**
   * 弹窗要密码：没存过、上次失败后重试、用户手动点了「解锁屏幕」。
   *
   * 人一介入就把这一轮的自动尝试次数清零（和 iOS 的 `askUnlock` 一样）：试满 MAX_TRIES 之后还能由人再点一次，
   * 弹窗里默认填着本机存着的密码（见 components/UnlockDialog.tsx），不动它直接点「解锁」就是用原密码再试
   */
  askUnlock(reason: UnlockFailure | null = null) {
    this.unlockTries = 0;
    this.unlockState = { kind: "asking", reason };
    this.emit();
  }

  /** 关掉输密码的弹窗（取消、按 Esc） */
  cancelUnlock() {
    if (this.unlockState.kind !== "asking") return;
    this.unlockState = { kind: "idle" };
    this.emit();
  }

  /**
   * 把密码投给对方（走 ControllerService::unlock，不进 ControllerMsg::Input：那条路上晚到的输入会被换成
   * ReleaseAll，密码可能打一半被清空）。`remember`：存进系统凭据库，下次连上还锁着就直接用。
   *
   * 密码不在会话里留着：投完就丢，只有用户勾了「记住」才存（见 unlock.ts 的 savePassword）
   */
  async sendUnlock(password: string, remember: boolean): Promise<void> {
    if (this.sid === null || password === "" || this.disposed) return;
    if (this.unlockTries >= MAX_TRIES) {
      // 这一轮试满了：要用户自己再点一次（不自动连着重试，免得把对方的账号锁了）
      this.unlockState = { kind: "failed", reason: "denied" };
      this.emit();
      return;
    }
    this.unlockTries++;
    this.unlockState = { kind: "sending" };
    this.emit();
    try {
      await api.unlock(this.sid, password, true);
    } catch (e) {
      // 发不出去（会话断了、桌面端还没连上控制台）：按「对方拒绝」显示，用户可以再点一次
      this.unlockState = { kind: "failed", reason: "denied" };
      this.emit();
      void e;
    }
    // 勾了「记住」：存起来（桌面版进系统凭据库；网页版进用户自己开启的本地加密库，没开启就存不进）
    if (remember) await savePassword(this.hostKey, password);
  }

  /** 忘掉这台设备的密码（界面上「清除本机已存密码」） */
  async forgetUnlockPassword(): Promise<void> {
    await forgetPassword(this.hostKey);
  }

  // ───────────────────────── 解码 ─────────────────────────

  /** 对会话的操作（失败了也没关系：会话断了会另外收到 closed） */
  private command(c: Command) {
    void api.command(c).catch(() => {});
  }

  /** 音画同步当前是否生效（开关打开且正在播放声音） */
  get syncActive(): boolean {
    return this.syncOn;
  }

  /**
   * 本机实际无法解码这种格式（探测时说支持，但一帧也解不出来）：
   * H.264 改用 AVC 格式重试；其它格式从可用列表里去掉，并让被控端按优先级改用下一个能用的格式。
   * 关键帧 Worker 已经要了。
   */
  private onUndecodable(codec: Codec) {
    if (codec === "h264") {
      this.notice = { kind: "h264Undecodable" };
      this.emit();
      return;
    }
    // 只记在这次连接里，不动本机能力表（见 `deadCodecs`）：重连时会再试一次，
    // 免得一次偶发失败让它这台机器以后永远只用 H.264
    this.deadCodecs.add(codec);
    const decoders = this.decoders();
    if (this.settings.codec === codec) {
      const to = bestCodec(decoders, this.hostCodecs);
      console.warn(`can't decode ${codec} here, switching to ${to}`);
      this.notice = { kind: "codecFallback", codec: CODEC_LABEL[codec], to: CODEC_LABEL[to] };
      this.updateSettings({ ...this.settings, codec: to, manualCodec: false });
    } else {
      console.warn(`can't decode ${codec} here`);
    }
  }

  /** 本机这次连接能用的解码格式：探测结果去掉这次已经证实解不出来的 */
  private decoders(): Codec[] {
    const all = store.get().decoders;
    return this.deadCodecs.size ? all.filter((c) => !this.deadCodecs.has(c)) : all;
  }

  // ───────────────────────── 光标 ─────────────────────────

  /** 光标包（可能是更大的缓冲区中的一段：前面还有 4 字节的 ch） */
  private onCursor(pkt: Uint8Array) {
    const dv = new DataView(pkt.buffer, pkt.byteOffset, pkt.byteLength);
    const c = media.cursorHeader(dv);
    // 负载从头里写的长度处开始（以后的版本可能把头加长）
    const rgba = media.payload(pkt, dv);
    this.cursorVisible = c.visible;
    this.cursorInFrame = c.inFrame;
    const s = c.shape;
    if (s && s.width > 0 && s.height > 0 && rgba.byteLength >= s.width * s.height * 4) {
      // 新的形状：存进被控端指定的槽位。复制一份，不一直占着整个包的缓冲区
      const img: CursorImage = {
        w: s.width,
        h: s.height,
        hx: s.hotX,
        hy: s.hotY,
        rgba: new Uint8ClampedArray(rgba.subarray(0, s.width * s.height * 4)),
      };
      this.cursorSlots.set(c.slot, img);
      this.cursorRaw = img;
    } else if (c.cached) {
      // 槽位里已有的形状（例如动画光标的下一帧）；万一没有（不应该发生）就保持原样
      this.cursorRaw = this.cursorSlots.get(c.slot) ?? this.cursorRaw;
    }
    // 被控端的光标隐藏了：鼠标改发相对移动（会回调 onModeChange 刷新指针）
    for (const input of this.inputs) input.setRemoteCursorHidden(!c.visible);
    this.applyCursor();
  }

  /** 按每个画面（主窗口的、弹出窗口的）的显示比例缩放远端光标，生成它们的 CSS cursor */
  private applyCursor() {
    this.setCursor(this.screen, this.cursorFor(this.input, () => this.streamScale(this.mainStreams[0] ?? 0)));
    for (const d of this.popouts.values()) {
      const i = this.canvasHome.indexOf(d.popout);
      this.setCursor(d.popout.screen, this.cursorFor(d.input, () => this.streamScale(Math.max(0, i))));
    }
  }

  /** 一个画面上的本机指针：`input` 是这个画面上的鼠标，`scaleOf` 量出对方的一个物理像素在这里是几个 CSS 像素 */
  private cursorFor(input: RemoteInput, scaleOf: () => number): string {
    // 游戏模式：光标在画面里（对方画的），本机指针锁定着不显示；没锁定时显示一个普通的指针，好去点画面、点工具栏
    if (input.mode === "game") return input.relative ? "none" : "default";
    // 发相对移动时本机指针的位置没有意义，不显示；用户按 Esc 解除了锁定、桌面模式下对方隐藏了光标，就显示一个普通的指针
    if (!this.cursorVisible || input.relative) return input.relative ? "none" : "default";
    // 画面里已经有光标了（例如对方正在拖动、缩放窗口）：默认照样显示本机的（跟手）；设置里关掉了就只看画面里的，不会有两个
    if (this.cursorInFrame && !store.get().localCursor) return "none";
    const c = this.cursorRaw;
    if (!c) return "default";
    // 远端物理像素 → 本地 CSS 像素；限制在 Chromium 支持的 128px 以内
    const scale = Math.min(Math.max(scaleOf(), 0.35), 2, 128 / Math.max(c.w, c.h));
    // 这个形状按差不多的比例生成过（动画光标循环回来、几个窗口里差不多大）：直接用，不再生成一次 PNG
    const made = c.made?.find((m) => Math.abs(scale - m.scale) < 0.02);
    if (made) return made.css;
    const src = new OffscreenCanvas(c.w, c.h);
    src.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(c.rgba), c.w, c.h), 0, 0);
    const w = Math.max(1, Math.round(c.w * scale));
    const h = Math.max(1, Math.round(c.h * scale));
    const out = document.createElement("canvas");
    out.width = w;
    out.height = h;
    const octx = out.getContext("2d")!;
    octx.imageSmoothingQuality = "high";
    octx.drawImage(src, 0, 0, w, h);
    const hx = Math.min(w - 1, Math.round(c.hx * scale));
    const hy = Math.min(h - 1, Math.round(c.hy * scale));
    const css = `url(${out.toDataURL("image/png")}) ${hx} ${hy}, default`;
    c.made = [{ scale, css }, ...(c.made ?? [])].slice(0, MADE_CURSORS);
    return css;
  }

  /**
   * 第 i 路画面上，对方的一个物理像素显示成几个 CSS 像素。主窗口里的几路是按同一个比例缩放的（见 screens.ts）：
   * 按主窗口里的第一路算就行
   */
  private streamScale(i: number): number {
    const display = this.displays[this.shown[i]] ?? this.displays[this.currentDisplay];
    const frame = this.frames[i] ?? this.frames[0];
    const srcWidth = display?.width || frame.w;
    // 同样只认布局尺寸（见 `measureViewport`）：过场期间 canvas 挂着 scale(0.988)，
    // getBoundingClientRect() 会小 1.2%，光标按这个比例做出来就会偏大一点点
    const cssWidth = this.canvases[i]?.offsetWidth || frame.w;
    return cssWidth / srcWidth;
  }

  private setCursor(screen: HTMLElement, css: string) {
    if (this.cursorCss.get(screen) === css) return;
    this.cursorCss.set(screen, css);
    screen.style.cursor = css;
  }

  // ───────────────────────── 布局 ─────────────────────────

  attach(host: HTMLElement) {
    this.detach();
    this.hostEl = host;
    host.appendChild(this.screen);
    this.resizeObs = new ResizeObserver(() => this.layout());
    this.resizeObs.observe(host);
    // 窗口本身也盯着：按原始大小显示时画面不跟窗口缩放，只 observe host 的话窗口变了不会重报视口（见 pushViewport）
    const doc = host.ownerDocument;
    if (doc?.documentElement) this.resizeObs.observe(doc.documentElement);
    this.layout();
  }

  detach() {
    this.resizeObs?.disconnect();
    this.resizeObs = null;
    if (this.hostEl && this.screen.parentElement === this.hostEl) this.hostEl.removeChild(this.screen);
    this.hostEl = null;
  }

  setScaleMode(m: ScaleMode) {
    this.scaleMode = m;
    this.layout();
    this.emit();
  }

  /** 画面增强的设置（store 的 enhance）变了 */
  refreshLayout() {
    this.layout();
  }

  /** 本地光标的设置（store 的 localCursor）变了 */
  refreshCursor() {
    this.applyCursor();
  }

  /** 画面增强的强度：全局设置，只用在正在操作的会话上（多屏总览的缩略图不增强） */
  private get enhanceLevel(): EnhanceLevel {
    return this.interactive ? store.get().enhance : "off";
  }

  /**
   * 摆好每一路画面。主窗口：只有一路时和以前一样，画面在显示区域里 1:1 或等比缩放；好几路时按对方的显示器在桌面上的位置
   * 拼在一起、整体缩放到显示区域里（screens.ts），每一路在自己那一块里再 1:1 或等比缩放。
   * 放在弹出窗口里的各自在自己的窗口里摆（layoutPopout）
   */
  private layout() {
    const main = this.layoutMain();
    for (const d of this.popouts.values()) this.layoutPopout(d);
    if (!main && !this.popouts.size) return;
    this.applyCursor();
    this.updateView();
  }

  /** 摆好主窗口里的那几路画面。画面不在页面上（例如切到了别的标签）时什么也不做，返回 false */
  private layoutMain(): boolean {
    const host = this.hostEl;
    if (!host) return false;
    const dpr = devicePixelRatio || 1;
    const size = this.measureViewport();
    if (size) this.viewport = size;
    // 窗口尺寸变了就重报（见 pushViewport）；连上那会儿画面还没摆出来、量不到的，摆出来时在这里补。
    // 自适应分辨率开着（自动模式）时，拖边框 / 最大化就是在给对方换分辨率：这里连过场一起挂上
    // （见 showResizeHint），新尺寸的第一帧上来之前画面一直糊着，不会先猛地跳一下再糊。
    // 手动模式、或者对方不重建屏（自适应分辨率关着、画面只是本机缩放）时不出过场，只补报尺寸
    this.scheduleViewport(this.resizeHintNeeded());
    // 画面的显示区域（设备像素；原始大小显示时不按窗口缩放）
    const area = this.nativeScale ? null : this.viewport;
    const enhance = this.enhanceLevel;
    // 在主窗口里的是第几路；每一路占的那一块（设备像素，相对整个画面的左上角）、整个画面的大小，以及要不要对齐到设备像素
    const main = this.mainStreams;
    let tiles: Rect[] = [];
    let box = { w: 0, h: 0 };
    // 好几路时每一块都在整数设备像素上：整个画面对齐了，1:1 显示的那几路就不会发虚
    let snap = true;
    if (main.length === 1) {
      const m = main[0];
      const { w: fw, h: fh } = this.frameSize(m);
      const size = area ? fitSize(fw, fh, area.w, area.h) : { w: fw, h: fh, exact: true };
      tiles = [{ x: 0, y: 0, w: size.w, h: size.h }];
      box = size;
      // 1:1 显示，或者画面增强时 canvas 就是显示的大小（Worker 按同样的算法放大好了）：不能再让浏览器插值
      snap = size.exact || renderPlan(fw, fh, area, enhance).enhance;
      this.sendLayout(m, area ? { w: area.w, h: area.h } : null, enhance);
    } else if (main.length > 1) {
      const placed = layoutTiles(placeDisplays(main.map((i) => this.displays[this.shown[i]])), area);
      tiles = placed.tiles;
      box = placed;
    }
    const ss = this.screen.style;
    ss.width = `${box.w / dpr}px`;
    ss.height = `${box.h / dpr}px`;
    this.canvases.forEach((c, i) => {
      // 在弹出窗口里：在那边摆
      if (this.canvasHome[i]) return;
      const st = c.style;
      const k = main.indexOf(i);
      const tile = tiles[k];
      if (k < 0 || !tile) {
        st.display = "none";
        return;
      }
      st.display = "";
      let size = { w: tile.w, h: tile.h };
      if (main.length > 1) {
        // 这一路的画面还没到：先按它的显示器的宽高比
        const { w: fw, h: fh } = this.frameSize(i);
        size = fitSize(fw, fh, tile.w, tile.h);
        this.sendLayout(i, area ? { w: tile.w, h: tile.h } : null, enhance);
      }
      st.left = `${(tile.x + Math.floor((tile.w - size.w) / 2)) / dpr}px`;
      st.top = `${(tile.y + Math.floor((tile.h - size.h) / 2)) / dpr}px`;
      st.width = `${size.w / dpr}px`;
      st.height = `${size.h / dpr}px`;
    });
    ss.left = ss.top = "";
    // 过场期间不量这一版：`.stage.turning .canvas-host` 挂着 scale(0.988)，rect 是被缩过的，
    // 拿它算出来的对齐偏移是错的（画面边缘会落半个像素、文字发虚）。过场中 left/top 保持 0，
    // 收场时由 `endResizeHint` / 首帧稳定观察那一处重跑一次 layout，回到干净布局再对齐
    if (snap && !this.nativeScale && !this.turning) {
      // 1:1 显示时左上角要落在整数设备像素上：差半个像素浏览器也会插值，文字又糊了
      const c = this.screen.getBoundingClientRect();
      const align = (v: number) => (Math.round(v * dpr) - v * dpr) / dpr;
      ss.left = `${align(c.left)}px`;
      ss.top = `${align(c.top)}px`;
    }
    return true;
  }

  /**
   * 摆好一个弹出窗口里的画面：和主窗口只有一路时一样，在窗口里 1:1 或等比缩放（弹出窗口总是按窗口大小显示）。
   * 窗口可能在另一个显示器上，设备像素比例按它的算
   */
  private layoutPopout(d: Detached) {
    const p = d.popout;
    const i = this.canvasHome.indexOf(p);
    const c = this.canvases[i];
    const area = p.viewport;
    if (!c || !area) return;
    const dpr = p.dpr;
    const enhance = store.get().enhance;
    const display = this.displays.find((x) => x.name === d.name);
    const { w: fw, h: fh } = this.frames[i] ?? (display ? { w: display.width, h: display.height } : this.frameSize(i));
    const size = fitSize(fw, fh, area.w, area.h);
    this.sendLayout(i, area, enhance);
    const ss = p.screen.style;
    ss.width = `${size.w / dpr}px`;
    ss.height = `${size.h / dpr}px`;
    const st = c.style;
    st.display = "";
    st.left = st.top = "0px";
    st.width = ss.width;
    st.height = ss.height;
    ss.left = ss.top = "";
    if (size.exact || renderPlan(fw, fh, area, enhance).enhance) {
      const r = p.screen.getBoundingClientRect();
      const align = (v: number) => (Math.round(v * dpr) - v * dpr) / dpr;
      ss.left = `${align(r.left)}px`;
      ss.top = `${align(r.top)}px`;
    }
  }

  /** 第 i 路画面的大小（像素）：画面还没到时按它的显示器（还不知道是哪个时是 16:9） */
  private frameSize(i: number): { w: number; h: number } {
    const f = this.frames[i];
    if (f) return f;
    const d = this.displays[this.shown[i]];
    return d ? { w: d.width, h: d.height } : { w: 16, h: 9 };
  }

  /** 告诉 Worker 第 stream 路画面怎么显示（变了才发）。不增强时显示区域用不上，不发：拖动窗口边框时不用每一下都重画 */
  private sendLayout(stream: number, area: Area | null, enhance: EnhanceLevel) {
    const shown = enhance === "off" ? null : area;
    const key = `${shown ? `${shown.w}x${shown.h}` : "-"}/${enhance}`;
    if (key === this.sentLayouts[stream]) return;
    this.sentLayouts[stream] = key;
    this.view.setLayout(stream, shown, enhance);
  }

  /** 原始大小（可滚动）显示 */
  private get nativeScale() {
    return this.scaleMode === "native" && this.interactive;
  }

  /** 现在显示几路画面：对方说的（显示器的序号都对得上、都有 canvas 时），至少一路 */
  private get streamCount(): number {
    const n = this.shown.length;
    const ok = n <= this.canvases.length && this.shown.every((i) => i < this.displays.length);
    return n > 1 && ok ? n : 1;
  }

  /** 对方说了现在的显示器列表和每一路画面是哪个显示器（对方没说的时候只有第 0 路） */
  private setShown(displays: DisplayInfo[], current: number, shown: number[] | undefined) {
    this.displays = displays;
    this.currentDisplay = current;
    this.shown = shown?.length ? shown : [current];
    // 第一次：只看一个显示器时就看对方开始时给的那个（主显示器）
    if (this.wantName === null) this.wantName = displays[current]?.name ?? null;
    // 弹出去的显示器没了（对方拔掉了）、对方不能同时发好几路了：关掉它的窗口
    for (const name of [...this.popouts.keys()]) {
      if (this.maxStreams < 2 || (displays.length > 0 && !displays.some((d) => d.name === name))) this.dropPopout(name);
    }
    this.placeCanvases(this.shown);
  }

  /** 一路画面的新 canvas，放进 `home`（null = 主窗口）的画面里，还没交给 Worker */
  private newCanvas(home: Popout | null): HTMLCanvasElement {
    const c = (home?.doc ?? document).createElement("canvas");
    c.className = "remote-canvas";
    c.width = 16;
    c.height = 9;
    (home?.screen ?? this.screen).appendChild(c);
    return c;
  }

  /**
   * 每一路画面的 canvas 放进它的显示器所在的窗口（`displays` 的第 i 项是第 i 路要显示的显示器），要在对方发这一路之前做好：
   * 还没有 canvas 的路新建；显示器换了窗口（弹出去了、放回来了）的路换一个新的 canvas 交给 Worker
   * （交出去的 canvas 不能挪到别的窗口里，Worker 换上新的解码器，自己要关键帧）。
   * 主窗口里至少留一路：都在弹出窗口里了（例如主窗口看的那个显示器拔掉了）就把第 0 路的放回来
   */
  private placeCanvases(displays: number[]) {
    const n = Math.min(displays.length, MAX_STREAMS);
    if (n > 0 && displays.slice(0, n).every((d) => this.homeOf(d))) this.dropPopout(this.displays[displays[0]].name);
    for (let i = 0; i < n; i++) {
      const home = this.homeOf(displays[i]);
      if (this.canvases[i] && this.canvasHome[i] === home) continue;
      this.canvases[i]?.remove();
      const c = this.newCanvas(home);
      this.canvases[i] = c;
      this.canvasHome[i] = home;
      // Worker 里是新的解码器：怎么显示要重新告诉它
      this.sentLayouts[i] = "";
      this.view.addCanvas(i, c);
    }
  }

  /** 第 display 个显示器在哪个窗口里：弹出去了的是它的弹出窗口，否则是主窗口（null） */
  private homeOf(display: number): Popout | null {
    const name = this.displays[display]?.name;
    return (name !== undefined && this.popouts.get(name)?.popout) || null;
  }

  /** 在主窗口里显示的是第几路（别的在弹出窗口里） */
  private get mainStreams(): number[] {
    const out: number[] = [];
    for (let i = 0; i < this.streamCount; i++) if (!this.canvasHome[i]) out.push(i);
    return out;
  }

  /** 指针（屏幕坐标）在主窗口里的第几路画面上的哪里：落在缝里、外面时是最近的那一路的边上 */
  private locate(x: number, y: number): { x: number; y: number; stream: number } {
    const main = this.mainStreams;
    const hit = hitTest(main.map((i) => this.canvases[i].getBoundingClientRect()), x, y);
    return hit ? { x: hit.x, y: hit.y, stream: main[hit.index] } : { x: 0, y: 0, stream: main[0] ?? 0 };
  }

  /** 指针（弹出窗口里的坐标）在那个窗口的画面上的哪里 */
  private locatePopout(popout: Popout, x: number, y: number): { x: number; y: number; stream: number } {
    const i = this.canvasHome.indexOf(popout);
    const c = this.canvases[i];
    const hit = c ? hitTest([c.getBoundingClientRect()], x, y) : null;
    return hit ? { x: hit.x, y: hit.y, stream: i } : { x: 0, y: 0, stream: Math.max(0, i) };
  }

  /**
   * 想看的显示器（第 i 项是第 i 路）：只看一个时是选的那个，再加上弹出去的；都看时它在第 0 路（切换时这一路不用重建），
   * 接着是别的。对方的路数不够时先保证选的那个和弹出去的
   */
  private wanted(): number[] {
    const n = this.displays.length;
    if (!n) return [];
    let first = this.displays.findIndex((d) => d.name === this.wantName);
    if (first < 0) first = this.currentDisplay < n ? this.currentDisplay : 0;
    const limit = Math.min(this.maxStreams, MAX_STREAMS);
    if (limit < 2) return [first];
    const popped = (i: number) => this.popouts.has(this.displays[i].name);
    const rest = this.displays.map((_, i) => i).filter((i) => i !== first && (this.allDisplays || popped(i)));
    const order = [first, ...rest];
    if (order.length <= limit) return order;
    const keep = new Set(order.filter((i) => i === first || popped(i)).slice(0, limit));
    for (const i of order) if (keep.size < limit) keep.add(i);
    return order.filter((i) => keep.has(i));
  }

  /**
   * 想看的显示器，带着每一路按它在显示区域里的大小要的短边上限（见 fit.ts；不用缩小、原始大小显示、
   * 还不知道显示区域时是 0：不限）。主窗口里的按主窗口算，弹出去的按它的窗口算。对方和画质设置里的上限取较严的
   */
  private wantedView(): StreamView[] {
    const ds = this.wanted();
    const limits = ds.map(() => 0);
    const vp = this.viewport;
    // 在主窗口里的是第几项
    const main = ds.map((_, k) => k).filter((k) => !this.homeOf(ds[k]));
    const infos = main.map((k) => this.displays[ds[k]]);
    // 自适应分辨率开着、主窗口里只有一路、也没有弹出去的分窗时，对方的"屏"就是按我们报上去的尺寸建的
    // （见 `measureTarget` / `pushViewport`），屏和画面区域本来就是同一个尺寸。这时候再按显示区域算一次
    // 短边上限，编出来的画面就会比那块屏小一档（1920×1080 的屏按 1066 的短边上限编成 1894×1066），
    // 本机只能再缩一次才塞得下：画面不满窗口，而且缩放比例贴着 1，每个像素都和邻居混一次，看着发虚。
    // 所以这一路上限报 0（不限），让编码尺寸始终等于那块屏的原始像素；要限量请走画质设置里的上限。
    // 平铺多路 / 弹窗分屏时仍按各自的显示区域算——那时画面确实只占一小块，按整屏编是白烧带宽。
    const followsHostSize = store.get().adaptiveRes && infos.length === 1 && this.popouts.size === 0;
    if (!followsHostSize) {
      if (vp && !this.nativeScale && infos.length === 1) {
        limits[main[0]] = viewMaxShort(infos[0].width, infos[0].height, vp.w, vp.h);
      } else if (vp && !this.nativeScale && infos.length > 1) {
        const { tiles } = layoutTiles(placeDisplays(infos), vp);
        infos.forEach((d, j) => (limits[main[j]] = viewMaxShort(d.width, d.height, tiles[j].w, tiles[j].h)));
      }
      ds.forEach((display, k) => {
        const area = this.homeOf(display)?.viewport;
        const d = this.displays[display];
        if (area) limits[k] = viewMaxShort(d.width, d.height, area.w, area.h);
      });
    }
    return ds.map((display, k) => ({ display, maxShort: limits[k] }));
  }

  /**
   * 告诉对方看哪几个显示器、每一路要多大的画面（变了才发）。换了显示器马上发；只是显示区域变了时，
   * 一段时间没变过就马上发，连续变化时（拖动窗口边框、窗口动画）等停下来再发，免得对方一直重建编码器。
   * `now`：不等（用户刚切换了、刚连上）
   */
  private updateView(now = false) {
    if (this.sid === null || this.disposed) return;
    const want = this.wantedView();
    if (!want.length) return;
    clearTimeout(this.viewTimer);
    this.viewTimer = undefined;
    const sent = this.sentView;
    if (sent && sameView(sent, want)) return;
    const apply = () => {
      this.viewTimer = undefined;
      if (this.sid === null) return;
      // 对方开始发这几路之前，Worker 里就要有画它们的 canvas（放在各自的窗口里）
      this.placeCanvases(want.map((v) => v.display));
      this.sentView = want;
      this.command({ cmd: "view", sid: this.sid, streams: want });
    };
    const moved = !sent || sent.length !== want.length || sent.some((s, i) => s.display !== want[i].display);
    const t = performance.now();
    const quiet = t - this.viewAt >= VIEW_LIMIT_DELAY_MS;
    this.viewAt = t;
    if (now || moved || quiet) apply();
    else this.viewTimer = window.setTimeout(apply, VIEW_LIMIT_DELAY_MS);
  }

  // ───────────────────────── 可见性 / 设置 ─────────────────────────

  /** 不可见（例如切到其它会话）时降帧率，节省带宽 */
  setVisible(v: boolean) {
    if (this.visible === v) return;
    this.visible = v;
    this.pushSettings();
    if (v) this.view.requestKeyframe();
  }

  /** 是否为当前正在查看的会话（只有它播放声音、只有它收本机的麦克风） */
  setForeground(v: boolean) {
    if (this.foreground === v) return;
    this.foreground = v;
    this.syncAudio();
    this.syncMic();
  }

  /** 把本机麦克风发给对方（第一次打开时浏览器会问能不能用麦克风） */
  setMicEnabled(v: boolean) {
    this.micEnabled = v;
    if (v) this.micError = null;
    this.syncMic();
    this.emit();
  }

  /**
   * 打开 / 关闭对方的防窥模式。先显示成正在打开 / 已关闭，对方换好了再说（换成虚拟显示器要几秒）。
   * 还没连上时只记下来，连上时在连接选项里告诉对方
   */
  setPrivacy(on: boolean) {
    this.privacyWanted = on;
    if (this.sid !== null && this.privacyState !== null) {
      this.command({ cmd: "privacy", sid: this.sid, on });
      this.privacyState = on ? "starting" : "off";
      this.privacyDetail = null;
    }
    this.emit();
  }

  /**
   * 打开 / 关闭被控端的"采集声音时本机静音"：开着时对方在给它采声音的期间自己不出声，声音只到这边。
   * 对方说过它有这一项之后才有用；先按用户点的显示，对方回话说新的值再以它为准
   */
  setMuteLocal(on: boolean) {
    if (this.muteLocal === null || this.sid === null) return;
    this.muteLocal = on;
    this.command({ cmd: "muteLocal", sid: this.sid, on });
    this.emit();
  }

  /** 正在把本机麦克风发给对方 */
  get micLive(): boolean {
    return this.micCapturing && this.micState === "ready";
  }

  /**
   * 麦克风：开关打开、正在查看这个会话、对方能接（不是 unsupported）时告诉对方打开（对方没有设备、别人占着的时候
   * 它会一直等着，能用了自动接上）；对方说 ready 时才采集本机的麦克风。不满足了就停止采集、告诉对方关掉（放开设备）
   */
  private syncMic() {
    const want =
      this.micEnabled && this.foreground && this.sid !== null && !this.disposed
      && this.micState !== null && this.micState !== "unsupported";
    if (want !== this.micOn && this.sid !== null) this.command({ cmd: "mic", sid: this.sid, enabled: want });
    this.micOn = want;
    const capture = want && this.micState === "ready";
    if (capture === this.micCapturing) return;
    this.micCapturing = capture;
    if (!capture) {
      this.mic.stop();
      return;
    }
    this.mic.start().catch((e: unknown) => {
      if (this.micCapturing) this.micFailed(typeof e === "string" ? (e as MicError) : "failed");
    });
  }

  /** 本机采集不了麦克风：关掉开关（原因显示在麦克风的菜单里），用户再打开时重试 */
  private micFailed(e: MicError) {
    this.micCapturing = false;
    this.mic.stop();
    this.micError = e;
    this.micEnabled = false;
    this.syncMic();
    this.emit();
  }

  setAudioEnabled(v: boolean) {
    this.audioEnabled = v;
    this.syncAudio();
    this.emit();
  }

  /** 音画同步开关：打开后画面会推迟到与声音对齐（操作反馈也会跟着变慢） */
  setAvSync(v: boolean) {
    this.avSync = v;
    this.applySyncState();
    this.emit();
  }

  /**
   * 音画同步的缓冲档位（毫秒，0 = 关闭）：声音多缓冲这么久吸收网络抖动，
   * 画面 due 跟着后移同样多，所以音画仍然对齐，只是操作反馈再慢这么久
   */
  setAvBufferMs(ms: number) {
    if (ms === this.avBufferMs) return;
    this.avBufferMs = ms;
    this.applySyncState();
    this.emit();
  }

  /** 同步只在开关打开且正在播放声音时生效；不生效时排队的画面立即显示，声音也不再为画面额外等待 */
  private applySyncState() {
    this.syncOn = this.avSync && this.audioOn;
    this.view.setSync(this.syncOn, this.avBufferMs);
  }

  private syncAudio() {
    const want = this.audioEnabled && this.foreground && this.sid !== null && !this.disposed;
    if (want === this.audioOn) return;
    this.audioOn = want;
    if (want) this.audio.enable();
    else this.audio.disable();
    this.applySyncState();
    // 关闭时也通知被控端停止采集，不占带宽
    if (this.sid !== null) this.command({ cmd: "audio", sid: this.sid, enabled: want });
    // 被控端不再采集，之前"无法采集声音"的状态也就作废了（再打开时它会重新报告）
    if (!want) this.clearAudioError();
  }

  private clearAudioError() {
    const shown = this.notice?.kind === "audioFailed";
    if (this.audioError === null && !shown) return;
    this.audioError = null;
    if (shown) this.notice = null;
    this.emit();
  }

  setInteractive(v: boolean) {
    this.interactive = v;
    this.input.interactive = v;
    if (!v) this.releaseAll();
    this.layout();
  }

  updateSettings(s: QualitySettings) {
    this.settings = s;
    this.pushSettings();
    this.emit();
    this.onSettingsChange?.(this);
  }

  /**
   * 知道对方支持哪些格式之后：当前选的格式双方不是都支持时，按优先级（AV1 > HEVC > H.264）换成能用的里最好的。
   * 例如 Mac 被控端没有 AV1 编码器：请求 AV1 时对方自己只会回退到 H.264，这里改为请求 HEVC。
   */
  private fitCodec() {
    const decoders = this.decoders();
    if (codecUsable(this.settings.codec, decoders, this.hostCodecs)) return;
    // 自动挑的格式：不算手动选的，被控端该降档就降档
    this.updateSettings({ ...this.settings, codec: bestCodec(decoders, this.hostCodecs), manualCodec: false });
  }

  /**
   * 实际发给被控端的画质：不可见时降帧率（有弹出窗口时不算不可见：那里还看着）。分辨率不超过画面的显示区域另外按每一路说（view 命令，见 updateView），
   * 对方和这里的短边上限取较严的
   */
  private effectiveSettings(): QualitySettings {
    const s = { ...this.settings };
    // 游戏模式：让对方把光标画进画面里（本机指针锁定着、不显示，看到的就是对方真实的光标）。它跟着鼠标模式走，
    // 不算画质：保存的画质里就算带着也不用
    delete s.drawCursor;
    if (this.input.mode === "game") s.drawCursor = true;
    if (!this.visible && !this.popouts.size) s.fps = Math.min(s.fps, BACKGROUND_FPS);
    return s;
  }

  /**
   * 把"自适应分辨率"开关的状态发给被控端（见 store 的 adaptiveRes）：它按这里窗口的大小建补屏用的虚拟显示器。
   * 连上、开关变了时发；重复发没有副作用
   *
   * 自动 / 手动两种模式下这里都是开着的——被控端得先答应"按控制端的尺寸建屏"，手动模式才谈得上
   * "点一下才更新"（见 `store` 的 `adaptiveMode`）
   */
  pushAdaptive() {
    if (this.sid === null) return;
    this.command({ cmd: "adaptive", sid: this.sid, on: store.get().adaptiveRes });
  }

  /**
   * 更新方式变了（自动 ↔ 手动，见 `store.setAdaptiveMode`）：
   * 切到自动就马上按当前窗口报一次，被控端立刻对齐；
   * 切到手动也报一次（`once`），把被控端就地冻结在当前尺寸上——此后拖窗口一律不报，
   * 等用户点「适配当前窗口」再报（见 `pushViewport` 的 `manualOk`）
   */
  applyAdaptiveMode() {
    if (this.sid === null) return;
    const manual = store.get().adaptiveMode === "manual";
    this.pushAdaptive();
    this.sentViewport = null;
    // 手动：这一报是"冻结"，不出过场（画面尺寸其实没换）
    this.pushViewport(true, !manual, manual, true);
  }

  /**
   * HiDPI 开关变了（见 `store.setHidpiRes`）：按新开关重报一次窗口尺寸，被控端那块补屏跟着重建
   *
   * 自动模式下立刻生效；手动模式下等用户点「适配当前窗口」——
   * 那时 `fitWindow` 会按当时的 hidpi 重新算 `scale`（= 报上去的 hiDPI 状态），一并送过去
   */
  applyHidpiRes() {
    if (this.sid === null) return;
    this.pushAdaptive();
    this.sentViewport = null;
    this.pushViewport();
  }

  /**
   * 手动更新远端分辨率（画质面板里「适配当前窗口」点一下就走这里）：
   * 不管跟上次报的尺寸是不是一样，都重新报一遍，让被控端按现在的窗口重排虚拟屏。
   *
   * 一次报三样，别漏：
   * * `adaptive` 开着（对方得先答应"按控制端的尺寸建屏"才会采纳下面的尺寸）；
   * * 窗口尺寸（物理像素）；
   * * 当前的 HiDPI 状态——就体现在 `scale` 里（hidpi 开着报本机倍率、关着报 100），
   *   被控端按它挑 1 倍 / 2 倍档建屏（见 `measureWindow`、被控端的 `Shape::fixed_hidpi`）。
   *   所以这边每次手点都强制重报（清 `sentViewport`），改完 hidpi 再点一下一定生效。
   */
  fitWindow() {
    if (this.sid === null) return;
    this.pushAdaptive();
    this.sentViewport = null;
    this.pushViewport(true, true, true, true);
  }

  /** 画面区域的大小（设备像素）；还没挂到页面上、或者还没显示出来时为 null */
  private measureViewport(): { w: number; h: number; scale: number } | null {
    const host = this.hostEl;
    if (!host) return null;
    // 必须用布局尺寸（offsetWidth/offsetHeight），不能用 getBoundingClientRect()：
    // 过场期间 .stage.turning .canvas-host 挂着 transform: scale(0.988) 和 blur，
    // getBoundingClientRect() 返回的是变换后的视觉尺寸，1920x1080 会被量成 1896x1066，
    // 上报后被控端据此把短边上限压到 1066，画面被缩成 1894x1066 且发虚不满屏。
    const w = host.offsetWidth;
    const h = host.offsetHeight;
    // 还没上页面、量不到时 offsetWidth 是 undefined / NaN：按"量不到"处理，
    // 交给 `measureWindow` 兜底（`w <= 0` 判断会把 NaN 漏过去，报出去的尺寸就成了 NaN）
    if (!(w > 0) || !(h > 0)) return null;
    const dpr = devicePixelRatio || 1;
    // 协议里是 u16
    return {
      w: Math.min(65535, Math.max(1, Math.floor(w * dpr))),
      h: Math.min(65535, Math.max(1, Math.floor(h * dpr))),
      scale: Math.min(65535, Math.max(1, Math.round(dpr * 100))),
    };
  }

  /**
   * 控制端窗口的大小（设备像素）：取窗口内容区。
   * 现在只在画面还没挂到页面上、量不到画面区域时给 `measureTarget` 兜底用——
   * 正常上报按适配目标走（普通模式是画面区域，见 `measureTarget`）。
   * 画面挂在子窗口里（多显示器分窗）时量那个窗口的；还没挂到页面上时为 null
   */
  private measureWindow(): { w: number; h: number; scale: number } | null {
    const host = this.hostEl;
    if (!host) return null;
    const win = host.ownerDocument?.defaultView ?? window;
    const w = win.innerWidth;
    const h = win.innerHeight;
    if (!(w > 0) || !(h > 0)) return null;
    const dpr = win.devicePixelRatio || 1;
    // 补屏要不要 2 倍 HiDPI（见 store 的 hidpiRes）：像素永远报窗口的**物理像素**，档位只由 scale 决定——
    // 要 HiDPI 就把本机倍率报上去，被控端把点数取一半建成 2 倍屏（点数少一半 = 界面与字大一倍，
    // 帧缓冲仍是全像素，最清楚）；不要就报 1 倍比例，被控端按像素建 1x 桌面，点数等于像素
    // （桌面空间大一倍、字小一半，一像素对一像素）。
    // 以前"关闭时把像素减半"是错的：减半后点数照样是像素一半，两档观感一模一样，只是关闭那档糊
    const hidpi = store.get().hidpiRes;
    // 偶数：帧缓冲按像素算，奇数的模式系统不一定给（见被控端 `Shape::fixed`）
    const even = (v: number) => Math.max(2, Math.round(v)) & ~1;
    // 协议里是 u16
    return {
      w: Math.min(65535, even(w * dpr)),
      h: Math.min(65535, even(h * dpr)),
      // 缩放比例按百分之一报：被控端按它挑补屏那块虚拟显示器的档位（2 倍屏建成 HiDPI）
      scale: hidpi ? Math.min(65535, Math.max(1, Math.round(dpr * 100))) : 100,
    };
  }

  /**
   * 这一版到底该按多大报给被控端（见 `pushViewport`）：按"适配目标"取，不再一律取窗口尺寸。
   *
   * * 普通模式：报**画面区域**——工具栏在画面上占着一条、状态条在下面，画面区域比窗口小；
   *   报窗口尺寸的话被控端会建一块比画面更大的屏，多出来的部分本机只能缩掉（画面整体变小、还可能留边）；
   * * 专注模式：工具栏浮在画面上，画面区域就是整个窗口，于是自然报**窗口尺寸**；
   * * 全屏：画面区域就是整个屏幕，于是自然报**全屏尺寸**。
   *
   * 三种模式各按各的目标报，切模式时画面区域真的变了才重报一次（去重与防追发见 `pushViewport`）。
   * `scale` 仍由 HiDPI 开关决定（见 store 的 `hidpiRes`）：像素永远报物理像素，1 倍 / 2 倍档只看 scale。
   */
  private measureTarget(): { w: number; h: number; scale: number } | null {
    // 偶数：帧缓冲按像素算，奇数的模式系统不一定给（见被控端 `Shape::fixed`）
    const even = (v: number) => Math.max(2, Math.round(v)) & ~1;
    const hidpi = store.get().hidpiRes;
    const area = this.measureViewport();
    if (!area) {
      // 画面还没挂到页面上（例如会话刚建好、标签刚切回来）：退回窗口尺寸，别把这一报整个丢了
      const win = this.measureWindow();
      return win ? { w: Math.min(65535, even(win.w)), h: Math.min(65535, even(win.h)), scale: win.scale } : null;
    }
    return {
      w: Math.min(65535, even(area.w)),
      h: Math.min(65535, even(area.h)),
      scale: hidpi ? area.scale : 100,
    };
  }

  /**
   * 这一版跟已经报过的比，算不算"尺寸真的变了"（见 `pushViewport` / `settleDeferredViewport`）。
   *
   * 比例 + 绝对双阈值：拖边框、最大化、切模式都是几百上千设备像素的变动，随便过；
   * 而画面区域跟着自己上次上报"回弹"的那 20×12 零头（见 [VIEWPORT_HYSTERESIS]）整个吸收掉。
   * 以前这里只比 [VIEWPORT_STEP]，于是那点零头每轮都被判成"确实还差一档"，一路补发下去。
   */
  private viewportMoved(
    last: { w: number; h: number; scale: number } | null,
    size: { w: number; h: number; scale: number },
  ): boolean {
    if (!last) return true;
    // 缩放比例变了（HiDPI 开关、窗口拖到另一块倍率不同的屏）一律算变
    if (last.scale !== size.scale) return true;
    const slack = (v: number) => Math.max(VIEWPORT_STEP, Math.round(v * VIEWPORT_HYSTERESIS));
    return Math.abs(last.w - size.w) >= slack(last.w) || Math.abs(last.h - size.h) >= slack(last.h);
  }

  /**
   * 窗口尺寸变了（见 `layoutMain`）：等它**稳定下来**再报，别跟着拖边框的每一帧报。
   *
   * 拖边框 / 最大化动画 / 换到另一块屏时 `ResizeObserver` 会连着触发几十次，
   * 每触发一次就报一版，被控端就得跟着重建几十回补屏（画面来回闪、码率也炸）。
   * 这里每次触发都把上一次的定时器推掉重来，最后一帧之后安静 [VIEWPORT_SETTLE_MS] 才真的发。
   *
   * 还没报过（`sentViewport` 为空，刚连上那会儿画面刚摆出来）时立刻报，不然首连要白等 300ms
   */
  private scheduleViewport(hint = true) {
    if (this.sid === null) return;
    const send = (manualOk: boolean) => {
      this.viewportSettleTimer = undefined;
      // 「自适应分辨率」开关搭在首报后面：尺寸先到、开关后到（见 start 里那一段的说明）
      const adaptive = this.adaptiveAfterViewport;
      // 不带 `force`：这里是布局自己在动（工具栏落位、状态条出现、重建画面后回弹），
      // 尺寸没真的变就不该发。带 `force` 的话，"画面区域跟着自己上次上报回弹 20×12"这种零头
      // 每次都被当成新尺寸报出去，被控端跟着重建，画面又开始回弹——就是分辨率来回跳的那个环
      // （见 [VIEWPORT_HYSTERESIS]）。明确动作（手点适配、重建画面）自己会带 `once` / `force`。
      this.pushViewport(false, hint, false, manualOk);
      if (adaptive) {
        this.adaptiveAfterViewport = false;
        this.pushAdaptive();
      }
    };
    clearTimeout(this.viewportSettleTimer);
    if (!this.sentViewport) {
      // 还没报过（刚连上、画面刚摆出来）：这一报是补报，手动模式下也得发，不然对方一直按默认 1080p 建。
      // 但不当场发（以前就是当场发）：那时画面区域还在落位，量到的是半路那版，被控端先按它重建一回，
      // 紧接着 layout 摆好又报一回，用户看到的就是"连上之后无缘无故调了两次分辨率"。
      // 这里给一帧级的短安静期，后面 layout 再调进来会把它推掉重来，最终只发摆好之后的那一版
      this.pendingViewportHint = hint;
      this.viewportSettleTimer = window.setTimeout(() => send(true), VIEWPORT_FIRST_MS);
      return;
    }
    // 之后都按窗口走：手动模式下这里一条都不会发出去（`manualOk = false`），拖窗口不会悄悄改对方的分辨率
    this.pendingViewportHint = hint;
    this.viewportSettleTimer = window.setTimeout(() => send(false), VIEWPORT_SETTLE_MS);
  }

  /**
   * 窗口尺寸刚变过、还压在安静期里的时候，用户松手了（指针抬起 / 窗口失焦）：当场把那一版报出去
   *
   * 拖边框时窗口会连着变几十次，只能靠安静期判断"拖完了没有"；但安静期再长也是猜的——
   * 用户心里"松手就该生效"，多等一秒都觉得按钮/拖动没反应。所以一边留安静期兜底（收不到抬手的场合，
   * 例如拖的是系统标题栏），一边在收得到抬手时立刻结算。没在等结算（没有待发的尺寸）时什么都不做
   */
  private flushViewport = () => {
    if (this.viewportSettleTimer === undefined) return;
    // 首报（还没报过）由 `scheduleViewport` 那点短安静期自己发，别被松手提前截断——那时量到的还是半路那版；
    // 过场盖着时同理（正按上一版重建，这一版留给收场结算，见 `deferredViewport`）
    if (!this.sentViewport || this.resizing) return;
    clearTimeout(this.viewportSettleTimer);
    this.viewportSettleTimer = undefined;
    // 同样不带 `force`：抬手只是"不用再等安静期了"，不代表这一版尺寸真的变了——
    // 松手前那点回弹零头（见 [VIEWPORT_HYSTERESIS]）照样得挡在门外
    this.pushViewport(false, this.pendingViewportHint, false, false);
  };

  /**
   * 对端会不会按这边的窗口重建显示器：macOS 和 Windows 的虚拟显示器都跟着控制端视口走
   * （`wanted_size`，见被控端 `virtual_display`）。Windows 侧启用虚拟显示器时把这个尺寸当首选分辨率写进
   * 驱动设置（`device::write_settings`），建好屏之后尺寸变了走 `topology::apply_mode` 热切；
   * Linux 压根没有补屏——报过去的尺寸它们都不采纳。
   *
   * hello 之前不知道平台，按系统名称猜（与 SessionView 的 `combosFor` 同一个口径）；猜不出来当作不支持。
   */
  get adaptiveHost(): boolean {
    if (this.hostPlatform) {
      return this.hostPlatform === "mac" || this.hostPlatform === "windows";
    }
    const os = this.hostOs;
    if (!os) return false;
    return /^mac\s?os/i.test(os) || /windows/i.test(os);
  }

  /**
   * 对端是不是 Windows：换尺寸那套过场的余量在 Windows 上要更长（见 [RESIZE_PAINT_SETTLE_WINDOWS_MS]）。
   * 口径和 [adaptiveHost] 一样——hello 之前按系统名称猜，猜不出来当作不是。
   */
  private get hostIsWindows(): boolean {
    if (this.hostPlatform) return this.hostPlatform === "windows";
    return /windows/i.test(this.hostOs);
  }

  /**
   * 换尺寸过场"实际生效之后再稳多久才散"：Windows 的虚拟显示器热切完采集链才重建，
   * 头一帧可能还是黑的，见 [RESIZE_PAINT_SETTLE_WINDOWS_MS]
   */
  private get resizePaintSettleMs(): number {
    return this.hostIsWindows ? RESIZE_PAINT_SETTLE_WINDOWS_MS : RESIZE_PAINT_SETTLE_MS;
  }

  /** 换尺寸过场至少亮多久：见 [RESIZE_MIN_MS] */
  private get resizeMinMs(): number {
    return this.hostIsWindows ? RESIZE_MIN_WINDOWS_MS : RESIZE_MIN_MS;
  }

  /** 换尺寸过场的兜底时限：见 [RESIZE_GIVE_UP_WINDOWS_MS] */
  private get resizeGiveUpMs(): number {
    return this.hostIsWindows ? RESIZE_GIVE_UP_WINDOWS_MS : RESIZE_GIVE_UP_MS;
  }

  /**
   * 窗口尺寸变了（拖边框、最大化、换到另一块屏）要重报时，过场要不要一起挂上（见 pushViewport）：
   *
   * 只有"自适应分辨率开着、对端会照着这边重建屏、并且是自动模式"才挂——这几样都满足时窗口尺寸变了就等于让对方重建显示器，
   * 画面会整个换一遍尺寸，得盖着过场；手动模式只在点「适配当前窗口」时换（那次由 showResizeHint 自己挂），
   * 自适应关着、或者对端根本不会重建屏（连的是 Linux）时画面只是本机缩放，都不该挂——
   * 以前只看本机开关，连不会重建屏的被控端时拖窗口也会糊上一层毛玻璃转圈，可对面尺寸一点没变，纯空转。
   */
  private resizeHintNeeded(): boolean {
    const { adaptiveRes, adaptiveMode } = store.get();
    return adaptiveRes && adaptiveMode !== "manual" && this.adaptiveHost;
  }

  /**
   * 把**适配目标**的大小告诉被控端：它开着自适应分辨率时，补屏用的虚拟显示器按这个尺寸建。
   * 适配目标按模式走（见 `measureTarget`）：普通模式=画面区域、专注模式=窗口、全屏=整屏。
   *
   * * 自动模式：跟着当前模式的适配目标走——目标尺寸变了就重报（拖边框、最大化、切专注/全屏都跟着变），
   *   变化在滞回内（见 `viewportMoved`）的不报，免得来回抖；被控端另有 SETTLE 等尺寸稳定下来再换；
   *   过场盖着时布局又变出来的那一版先压着，收场时对一下再决定要不要补（见 `settleDeferredViewport`）；
   * * 手动模式：窗口怎么动都不报，只在用户点「适配当前窗口」时（`once`）报一次。
   *
   * 报出去之后挂上"正在调整"的提示（见 `resizing`），等被控端把新尺寸用上再收掉。
   * 重连时清掉记下的大小（见 hello）
   *
   * `manualOk`：手动模式下也允许这一报（挂载时的补报、连上之后的首次同步、用户手点「适配当前窗口」）。
   * 别把 `force` 当这个用——`force` 只管"尺寸没变也照发"，拖窗口时也带 `force`，
   * 拿它绕过手动模式就等于手动模式没生效（以前就是这样：切到手动，拖窗口照样一路重报）。
   */
  private pushViewport(force = false, hint = true, once = false, manualOk = false) {
    if (this.sid === null) return;
    const manual = store.get().adaptiveMode === "manual";
    if (manual && !manualOk) return;
    const size = this.measureTarget();
    if (!size) return;
    const last = this.sentViewport;
    // 过场还盖着、被控端正按上一版重建：这一版先记下来，等过场收场时再结算（见 `settleDeferredViewport`）。
    // 连接后画面区域本来就会连着变几回（工具栏落位、状态条出现、首帧画上来），每变一回就报一次的话，
    // 被控端会跟着重建好几回补屏——用户看到的就是"刚连上就无缘无故调整了好几次分辨率"。
    // 手点「适配当前窗口」（`once`）和重建画面（`hint = false`）不压：那两处就是要当场生效
    if (this.resizing && !once && hint) {
      this.deferredViewport = size;
      return;
    }
    // 连接 / 重连的过场还盖着（首帧没到，或者首帧刚上来还没稳住，见 `firstStable`）：
    // 被控端正按上一版建屏，这期间布局变出来的尺寸先压着，过场收场时再结算。
    // 连上之后的**第一报**要放行（`last === null`）——那是告诉对方按多大建屏的唯一机会；
    // 不压的话，建屏途中会被追着再建第二回、第三回，"正在连接"就一直卡在那儿不动
    if (last !== null && !once && hint && this.waitingFrame()) {
      this.deferredViewport = size;
      return;
    }
    // 「尺寸没真的变」就不发：`force` 只放行"同尺寸再报一次"（手点「适配当前窗口」、重建画面、
    // 连上之后的补报都要如此），**不放行**"把测量零头当成新尺寸"——那正是分辨率在窗口尺寸与
    // 画面尺寸之间来回跳的来源（见 [VIEWPORT_HYSTERESIS] 与 `viewportMoved`）。
    // 缩放比例变了（窗口拖到另一块屏、HiDPI 开关）一律要报：被控端按它挑 1 倍还是 HiDPI。
    // 尺寸一点没变才由 `force` 放行（手点「适配当前窗口」、重建画面、连上之后的补报）；测量零头
    // （hysteresis 之内的几个像素）照样挡掉——那正是分辨率在窗口尺寸与画面尺寸之间来回跳的来源
    const moved = this.viewportMoved(last, size);
    const same = last != null && last.w === size.w && last.h === size.h && last.scale === size.scale;
    if (!moved && !(force && same)) return;
    this.sentViewport = size;
    this.deferredViewport = null;
    // `once`：手点「适配当前窗口」那一下。自适应关着时被控端也按这一报重建，之后窗口怎么变都不跟
    this.command({
      cmd: "viewport",
      sid: this.sid,
      w: size.w,
      h: size.h,
      scale: size.scale,
      ...(once ? { once: true } : {}),
    });
    if (hint) this.showResizeHint(size);
  }

  /**
   * 过场层现在该不该盖着（见 SessionView 的 `stage turning` 与 turn-layer）：
   *
   * * 首次连接 / 重连：从开始连就一直盖着，直到第一帧画面真的画上屏（`painted`）——
   *   以前只看 hello，连上那一刻就撤了，中间那截"连上了但画面还没来"是空窗；
   * * 换尺寸 / 重建画面：见 `resizing`。
   */
  get turning(): boolean {
    if (this.disposed) return false;
    if (this.state === "connecting" || this.state === "reconnecting") return true;
    if (this.state !== "live") return false;
    return this.resizing || !this.painted || !this.firstStable;
  }

  /** 连接 / 重连的过场还盖着（见 `turning`）：首帧没到，或者首帧刚上来还没稳住 */
  private waitingFrame(): boolean {
    if (this.state === "connecting" || this.state === "reconnecting") return true;
    return this.state === "live" && !this.firstStable;
  }

  /**
   * 画面现在是稳的：首帧已经上屏、首帧之后的稳定观察也过了、也没在等新尺寸重建。
   *
   * 自动投递解锁密码要等它真（见 `onLockChanged`）：锁屏刚锁上那一瞬间对方可能还在建屏，
   * 这时候把密码递过去它那一侧接不住，投一次失败一次。
   */
  get screenStable(): boolean {
    if (this.disposed || this.state !== "live") return false;
    return this.painted && this.firstStable && !this.resizing;
  }

  /** 等画面稳住（见 `screenStable`）；等不到（断了、对方一直不出画面）就按超时返回，不把解锁无限拖下去 */
  private async waitScreenStable(timeoutMs: number): Promise<void> {
    const until = performance.now() + timeoutMs;
    while (!this.screenStable) {
      if (this.disposed || this.state !== "live" || performance.now() > until) return;
      await new Promise((r) => window.setTimeout(r, 80));
    }
  }

  /**
   * 转屏 / 换分辨率的过场：手动点按钮、或者自动模式下窗口尺寸变了报了新尺寸时挂上——
   * 画面立刻整个糊掉（见 SessionView 的 `turning`），中央一枚玻璃球写着切换后的尺寸。
   *
   * 收场不按固定时长，只认"实际生效"（见 `finishResizeHint`）：新尺寸的第一帧真的画上屏了，
   * 并且被控端那块屏也真的换到这个尺寸了（`HostMsg::Displays` 报的宽高变了，见 `noteScreenResized`）。
   * [RESIZE_GIVE_UP_MS] 只是兜底。挂上之后再报一次尺寸（尺寸没变时 pushViewport 会跳过）也要重新计时。
   */
  private showResizeHint(target: { w: number; h: number }) {
    this.resizing = true;
    this.rebuilding = false;
    this.resizingLandscape = target.w > target.h;
    this.resizeSize = `${target.w} × ${target.h}`;
    this.resizeFrom = this.frameSize(0);
    this.resizeFromDisplay = this.shownScreenSize();
    this.resizeHintAt = Date.now();
    // 收场认"实际生效"：这一刻还没有新尺寸的画面，也没有被控端换好屏的通知
    this.resizeApplied = false;
    this.resizePaintedAt = 0;
    this.resizeReadyAt = 0;
    this.resizeSettledKey = "";
    clearTimeout(this.resizeSettleTimer);
    clearTimeout(this.resizeGiveUpTimer);
    this.resizeGiveUpTimer = window.setTimeout(() => this.endResizeHint(), this.resizeGiveUpMs);
    clearTimeout(this.resizeLocalTimer);
    if (!store.get().adaptiveRes || !this.adaptiveHost) {
      // 自适应分辨率关着、或对端根本不会重建那块屏（见 `adaptiveHost`）：对方不换尺寸，
      // 本机只是把同一幅画面缩放到新窗口里，没有"新尺寸的画面"可以等
      // （和 iOS `sizeMoved = !adaptiveRes || …` 一个道理）
      this.resizeLocalTimer = window.setTimeout(() => this.endResizeHint(), RESIZE_LOCAL_MS);
    }
    this.emit();
  }

  /**
   * 菜单里「重建画面」的过场：发的就是那条 `restartCapture`，被控端重启采集的这段时间画面本来就是断的，
   * 与其黑一下再猛地回来，不如把换尺寸那套过场盖上去——玻璃糊掉旧画面、球转起来，等新画面重新上屏再散开。
   *
   * 和 [showResizeHint] 的差别只有两处：尺寸没变（球里不写数字，也不拿尺寸当收场条件）；
   * 收场同样不看时长——新采集的第一帧画上屏、稳住 [RESIZE_PAINT_SETTLE_MS] 就散（见 `finishResizeHint`）。
   */
  rebuildCaptureHint() {
    this.resizing = true;
    this.rebuilding = true;
    this.resizingLandscape = this.lastFrameLandscape();
    this.resizeSize = "";
    // 尺寸压根不换，没有"新尺寸"可以认：任何一帧重新画上屏都算重建成功
    this.resizeFrom = null;
    this.resizeSettledKey = "";
    this.resizeFromDisplay = this.shownScreenSize();
    this.resizeHintAt = Date.now();
    // 尺寸压根不换：没有"被控端换好了屏"这回事，任何一帧重新上屏就算重生成功（见 `finishResizeHint`）
    this.resizeApplied = true;
    this.resizePaintedAt = 0;
    this.resizeReadyAt = 0;
    clearTimeout(this.resizeSettleTimer);
    clearTimeout(this.resizeGiveUpTimer);
    clearTimeout(this.resizeLocalTimer);
    this.resizeGiveUpTimer = window.setTimeout(() => this.endResizeHint(), this.resizeGiveUpMs);
    // 重建的是对方的采集链：顺手把当前窗口尺寸 + HiDPI 状态再报一次，
    // 让重建出来的补屏直接是按现在这个窗口建的（手动模式下用户点"重建画面"同样该按现在的窗口来，
    // 不然手动调过窗口大小之后一重建，画面又回到很早以前报的那个尺寸）。
    // 不出切换提示：过场已经由上面那套盖着了
    this.pushViewport(true, false, false, true);
    this.emit();
  }

  /** 当前画面是横是竖：重建画面的过场沿用当前方向，不假装要转屏 */
  private lastFrameLandscape(): boolean {
    const v = this.frameSize(0);
    if (v && v.w > 0 && v.h > 0) return v.w > v.h;
    return window.innerWidth > window.innerHeight;
  }

  /**
   * 连接过场的收场计时（见 `firstStable`）：首帧画上屏之后再等 [FIRST_STABLE_MS]，
   * 期间没有再报尺寸、帧尺寸也没变，才算"画面稳住了"，过场这才散开。
   *
   * 这段时间里到的尺寸变更被 `pushViewport` 压进了 `deferredViewport`（建屏途中不追着重建第二回），
   * 收场时结算一次。一直在变也不能永远盖着：从首帧算起最多等 [RESIZE_GIVE_UP_MS]。
   */
  private restartFirstSettle() {
    if (this.disposed) return;
    const now = Date.now();
    if (this.firstSettleFrom === 0) this.firstSettleFrom = now;
    this.firstStable = false;
    clearTimeout(this.firstSettleTimer);
    // 兜底按时限分平台（Windows 见 [RESIZE_GIVE_UP_WINDOWS_MS]）：以前这里写死 8 秒，
    // Windows 建屏慢的时候连接过场会在 8 秒先散一次，画面还没来
    const left = this.firstSettleFrom + this.resizeGiveUpMs - now;
    const wait = Math.max(0, Math.min(FIRST_STABLE_MS, left));
    this.firstSettleTimer = window.setTimeout(() => {
      this.firstSettleTimer = undefined;
      this.firstSettleFrom = 0;
      if (this.disposed) return;
      this.firstStable = true;
      // 连接过场到这一刻才真的散（见 `turning`）：transform 撤了，重摆一次把 1:1 的像素对齐算回来
      this.layout();
      this.emit();
      // 观察期里压下来的那一版尺寸：真差一档才补一次（见 `settleDeferredViewport`）
      if (!this.resizing) this.settleDeferredViewport();
    }, wait);
  }

  /**
   * Worker 报了某一路"新尺寸的第一帧已经画到 canvas 上了"。
   * 这时候模糊还不能立刻散：被控端跟着窗口拖动时会连着换好几回尺寸，等它稳一小会儿才是真的切换完成。
   * 旧尺寸的帧（尺寸压根没换，比如对方没开自适应分辨率）不算，不拿它凑数。
   */
  private onPainted(w: number, h: number) {
    // 这一路画面真的画上屏了：首次连接的过场等到这里才算连接完成（见 turning）
    const first = !this.painted;
    this.painted = true;
    clearTimeout(this.firstFrameTimer);
    if (!this.resizing) {
      // 首帧画上屏不等于建屏结束：画面区域还会跟着工具栏、状态条落位再变几回，每变一回都要重建一次补屏。
      // 过场继续盖着（见 `turning` 与 `firstStable`），等尺寸稳住再散——
      // 不然刚露出画面又黑一下，用户看到的就是"正在连接"卡在那儿不动
      if (!this.firstStable) this.restartFirstSettle();
      else if (first) this.emit();
      return;
    }
    const from = this.resizeFrom;
    if (from && from.w === w && from.h === h) return;
    // 重建画面时球里不写数字（尺寸压根没换，写出来就是原地重复当前值）
    if (!this.rebuilding) this.resizeSize = `${w} × ${h}`;
    // 不看固定时长：这一版就是新尺寸的画面，两样条件到齐才散（见 `finishResizeHint`）。
    // 尺寸又变了说明对方还在重排：旧计时作废，按这一版重新算——以前只看「第一帧之后 250ms」，
    // 尺寸连着换时计时器从第一帧起算，散开时屏幕上还是调整前那张旧画面
    const key = `${w}x${h}`;
    if (this.resizeSettledKey !== key) {
      this.resizeSettledKey = key;
      this.resizePaintedAt = Date.now();
      this.resizeReadyAt = 0;
      clearTimeout(this.resizeSettleTimer);
      this.resizeSettleTimer = undefined;
    }
    this.finishResizeHint();
    this.emit();
  }

  /**
   * 被控端重列了显示器（`HostMsg::Displays`，热切成功后它立刻发一次，见被控端 `virtual_display` 的 `bump`）：
   * 正在看的这块屏的宽高不再是开始切之前那个尺寸了，就是"这次换尺寸真的生效了"。
   *
   * 换尺寸的过场就等这一声（见 `finishResizeHint`）：只看画面不够——画面先按新尺寸来了、
   * 桌面却还没换完时散开过场，露出来的就是黑的（Windows 重启用虚拟显示器那条路尤其如此）。
   */
  private noteScreenResized() {
    if (!this.resizing || this.rebuilding || this.resizeApplied) return;
    const from = this.resizeFromDisplay;
    const now = this.shownScreenSize();
    if (!now) return;
    // 开始切的时候这块屏还没报出来（刚建屏）：认不出"变了没有"，只能按画面已经上屏收——
    // 再等也没有判据，别在这里白耗到 [RESIZE_GIVE_UP_MS]
    if (!from) {
      this.resizeApplied = true;
      this.finishResizeHint();
      return;
    }
    // 报上来的正好是过场要的那个尺寸（见 `resizeSize`）：不管开始切之前它报的是什么，都算换好了——
    // 控制端先一步报过新尺寸、被控端紧跟着换完的那种快路径，光比"变了没有"会一直认不出来
    const wanted = this.resizeSize === `${now.w} × ${now.h}`;
    if (!wanted && now.w === from.w && now.h === from.h) return;
    this.resizeApplied = true;
    this.finishResizeHint();
  }

  /** 正在看的这块屏（`shown` 的第一路）报的宽高：没报出来是 null */
  private shownScreenSize(): { w: number; h: number } | null {
    const index = this.shown.length > 0 ? this.shown[0] : this.currentDisplay;
    const display = this.displays[index];
    if (!display) return null;
    return { w: display.width, h: display.height };
  }

  /**
   * 该不该散开过场（见 `showResizeHint`）：认"实际生效"，不认固定时长。
   *
   * 两样到齐才算数——新尺寸的画面真的画上屏了（`resizePaintedAt`），并且被控端那块屏也真的换到了
   * 这个尺寸（`resizeApplied`）。到齐之后再等 [RESIZE_PAINT_SETTLE_MS]（Windows 见
   * [RESIZE_PAINT_SETTLE_WINDOWS_MS]）让显存里那帧换成新桌面，同时整个过场至少亮满 [RESIZE_MIN_MS]。
   *
   * 被控端那声通知不设秒数上限：屏没真的换好就一直盖着，多等一会儿也认（顶多由
   * [RESIZE_GIVE_UP_MS] 兜底，那是对方根本没打算换的情况）。
   */
  private finishResizeHint() {
    if (!this.resizing || this.disposed || this.resizePaintedAt === 0) return;
    // 被控端那块屏还没换到新尺寸：不散，也不排收场计时——散早了露出来的是黑的/旧桌面
    if (!this.resizeApplied) return;
    const now = Date.now();
    if (this.resizeReadyAt === 0) this.resizeReadyAt = now;
    if (this.resizeSettleTimer !== undefined) return;
    const key = this.resizeSettledKey;
    // 两项取长：这一版画面稳住 [RESIZE_PAINT_SETTLE_MS]（Windows 见 [RESIZE_PAINT_SETTLE_WINDOWS_MS]），
    // 同时整个过场至少亮满 [RESIZE_MIN_MS]——过场挂上还没多久就被判定"生效了"，球会一闪就没
    const wait = Math.max(
      0,
      this.resizeReadyAt + this.resizePaintSettleMs - now,
      this.resizeHintAt + this.resizeMinMs - now,
    );
    this.resizeSettleTimer = window.setTimeout(() => {
      this.resizeSettleTimer = undefined;
      // 这段时间里尺寸又变了：这次"生效"不作数，等新尺寸那一版重新算（见 `onPainted`）
      if (this.resizeSettledKey !== key) return;
      this.endResizeHint();
    }, wait);
  }

  private endResizeHint() {
    clearTimeout(this.resizeSettleTimer);
    clearTimeout(this.resizeGiveUpTimer);
    clearTimeout(this.resizeLocalTimer);
    this.resizeSettleTimer = undefined;
    if (!this.resizing) return;
    this.resizing = false;
    this.rebuilding = false;
    this.resizeFrom = null;
    this.resizeSettledKey = "";
    this.resizeFromDisplay = null;
    this.resizeApplied = false;
    this.resizePaintedAt = 0;
    this.resizeReadyAt = 0;
    // 过场散了、transform 撤了：重摆一次，让 1:1 显示的像素对齐回到干净布局上量（见 `layoutMain`）
    this.layout();
    this.emit();
    // 首帧的稳定观察还没结束（换尺寸和首帧撞在一起）：继续等它稳住再露画面，
    // 压着的那一版尺寸留给观察期收场时结算，别在这里又追一报
    if (this.painted && !this.firstStable) {
      this.restartFirstSettle();
      return;
    }
    // 过场期间布局又摆出来的那一版：跟已经报过的一致就丢掉（那是布局收尾，不该再让被控端重建一回）
    this.settleDeferredViewport();
  }

  /**
   * 过场收场时结算期间压下来的那一版尺寸（见 `pushViewport`）。
   *
   * 只有真的跟已报的那版不一样才补发一次：连接后画面区域变的那几回，绝大多数在过场收场时
   * 已经跟已报尺寸对上了，这里直接丢掉——这就是"连上之后不该无缘无故一次次调分辨率"的收口。
   *
   * 判据用 `viewportMoved`（比例滞回）而不再是死磕 [VIEWPORT_STEP]：被控端建完屏之后，画面区域会
   * 因为状态条那串"宽 × 高"的文字变宽变窄而回弹二十来设备像素，那点零头每轮都被当成"还差一档"，
   * 于是"补发 → 重建 → 再回弹 → 再补发"4~5 秒一轮，就是用户看到的"窗口尺寸和画面尺寸之间反复跳"。
   */
  private settleDeferredViewport() {
    const size = this.deferredViewport;
    this.deferredViewport = null;
    if (!size || this.disposed || this.resizing || this.sid === null) return;
    const last = this.sentViewport;
    if (!this.viewportMoved(last, size)) return;
    // 尺寸确实还差一档（例如过场期间窗口被拖过、或者刚切了专注模式）：补一次。
    // 补发**不挂过场**：挂上就又是一整轮"过场期间布局再变 → 再压一版 → 收场又补"，
    // 每轮都判成"确实还差一档"，来回几次分辨率才停
    this.pushViewport(true, false, false, false);
  }

  /**
   * 操作刚结束（换分辨率、重建画面）时记一段安静期的时间戳。
   *
   * 采集失败的提示已经全平台去掉了（见上面 `case "captureFailed"`），这里不再排"过一会儿补一条提示"：
   * 换分辨率 / 重建画面之后采集链本来就要断一下重来，补出来的那条失败对人没有任何帮助。
   */
  private pushSettings() {
    if (this.sid === null) return;
    // 连上、断线重连之后对方可能是新起的，开关状态跟着画质一起同步一次
    this.pushAdaptive();
    // 窗口尺寸跟着报一次（同样等画面区域摆好再发，见 `scheduleViewport`）
    this.scheduleViewport(false);
    // 记下刚请求的格式和时刻：换格式之后还会收到旧编码器的报告（见 `encoder` 事件），
    // 别把刚换的格式又按旧报告改回去
    this.codecAskedAt = performance.now();
    this.command({ cmd: "settings", sid: this.sid, settings: this.effectiveSettings() });
  }

  /** 只看对方的第 index 个显示器（它在单独的窗口里的话先放回来） */
  selectDisplay(index: number) {
    const d = this.displays[index];
    if (d && this.isPopped(index)) this.dockDisplay(index);
    if (!d || (!this.allDisplays && this.wantName === d.name && this.currentDisplay === index)) return;
    this.releaseAll();
    this.allDisplays = false;
    this.wantName = d.name;
    this.updateView(true);
    this.emit();
  }

  /** 能同时看对方所有的显示器：对方有不止一个显示器，也能同时发好几路画面 */
  get canShowAll(): boolean {
    return this.displays.length > 1 && this.maxStreams > 1;
  }

  /** 同时看对方所有的显示器（每个显示器一路画面，按它们在对方桌面上的位置拼在一起）/ 只看一个 */
  setAllDisplays(on: boolean) {
    if (this.allDisplays === on) return;
    this.releaseAll();
    this.allDisplays = on;
    this.updateView(true);
    this.emit();
  }

  // ───────────────────────── 弹出窗口（见 popout.ts） ─────────────────────────

  /** 放在单独窗口里的显示器（第几个）和它们的窗口：界面在这些窗口里画工具栏（PopoutView） */
  get popoutWindows(): { display: number; popout: Popout; gamePaused: boolean }[] {
    const out: { display: number; popout: Popout; gamePaused: boolean }[] = [];
    for (const d of this.popouts.values()) {
      const display = this.displays.findIndex((x) => x.name === d.name);
      if (display >= 0) out.push({ display, popout: d.popout, gamePaused: d.input.gamePaused });
    }
    return out;
  }

  /** 第 index 个显示器放在单独的窗口里了（或者正在打开） */
  isPopped(index: number): boolean {
    const name = this.displays[index]?.name;
    return name !== undefined && (this.popouts.has(name) || this.opening.has(name));
  }

  /**
   * 能把第 index 个显示器放到单独的窗口里：连着、对方能同时发好几路画面；正在看着的（同时看所有的显示器时）
   * 放出去之后主窗口里还要留下至少一个，没在看的要对方还能多发一路
   */
  canPopOut(index: number): boolean {
    if (!this.displays[index] || this.state !== "live" || this.maxStreams < 2 || this.isPopped(index)) return false;
    const want = this.wanted();
    if (want.includes(index)) return want.filter((i) => !this.isPopped(i)).length > 1;
    const pending = [...this.opening.keys()].filter((name) => !want.some((i) => this.displays[i].name === name));
    return want.length + pending.length < Math.min(this.maxStreams, MAX_STREAMS);
  }

  /**
   * 把第 index 个显示器放到单独的窗口里（要在点击里调用：浏览器只在用户操作里让开新窗口）。
   * 窗口准备好了才把画面换过去；打不开（例如浏览器拦住了）时返回 false
   */
  popOut(index: number): boolean {
    if (!this.canPopOut(index)) return false;
    const name = this.displays[index].name;
    const popout = Popout.open(this.hostName || this.code);
    if (!popout) return false;
    this.opening.set(name, popout);
    popout.onClosed = () => {
      if (this.opening.get(name) === popout) this.opening.delete(name);
      this.emit();
    };
    popout.onReady = () => {
      this.opening.delete(name);
      if (this.disposed || this.popouts.has(name) || !this.displays.some((d) => d.name === name)) popout.close();
      else this.attachPopout(name, popout);
    };
    this.emit();
    return true;
  }

  /** 弹出窗口准备好了：这个显示器的画面换过去，挂上鼠标键盘 */
  private attachPopout(name: string, popout: Popout) {
    const input = this.newInput(popout.screen, (x, y) => this.locatePopout(popout, x, y));
    input.setMode(this.input.mode, false);
    input.setRemoteCursorHidden(!this.cursorVisible);
    const d: Detached = { name, popout, input };
    this.popouts.set(name, d);
    // 用户关掉了窗口：放回主窗口
    popout.onClosed = () => {
      if (this.popouts.get(name) !== d) return;
      this.dropPopout(name);
      this.popoutsChanged();
    };
    popout.onResize = () => this.layout();
    popout.onChange = () => this.emit();
    // 主窗口里按着的键、鼠标键先放开
    this.releaseAll();
    this.popoutsChanged();
    popout.focus();
  }

  /** 关掉 name 的弹出窗口（不重新摆画面，调用的地方接着摆）。在那边按着的键、鼠标键让对方都放开 */
  private dropPopout(name: string) {
    const d = this.popouts.get(name);
    if (!d) return;
    this.popouts.delete(name);
    d.input.dispose();
    d.popout.onClosed = null;
    d.popout.close();
    this.releaseAll();
  }

  /** 弹出 / 放回了显示器：重新摆好画面，马上告诉对方看哪几个、每一路要多大 */
  private popoutsChanged() {
    this.placeCanvases(this.wanted());
    this.layout();
    this.updateView(true);
    // 不在前台时：有没有弹出窗口决定降不降帧率
    if (!this.visible) this.pushSettings();
    this.emit();
  }

  /** 把第 index 个显示器放回主窗口（关掉它的窗口） */
  dockDisplay(index: number) {
    const name = this.displays[index]?.name;
    if (name === undefined) return;
    const opening = this.opening.get(name);
    if (opening) {
      this.opening.delete(name);
      opening.close();
    }
    if (!this.popouts.has(name)) return this.emit();
    this.dropPopout(name);
    this.popoutsChanged();
  }

  /** 切到第 index 个显示器的弹出窗口 */
  focusPopout(index: number) {
    const name = this.displays[index]?.name;
    if (name !== undefined) this.popouts.get(name)?.popout.focus();
  }

  setClipboardSync(v: boolean) {
    this.clipboardSync = v;
    if (this.sid !== null) this.command({ cmd: "clipboardSync", sid: this.sid, enabled: v });
    this.emit();
  }

  // ───────────────────────── 剪贴板里的文件（见 files.ts） ─────────────────────────

  /**
   * 这里复制的文件（粘贴、拖到画面上的）：公告给对方，它粘贴时才来取。剪贴板同步关着、还没连上时不发。
   * 返回公告了没有
   */
  offerFiles(files: LocalFiles): boolean {
    if (this.sid === null || !this.clipboardSync) return false;
    api.offerFiles(this.sid, files).catch((e) => {
      // 对方的版本旧，不支持剪贴板里的文件
      this.notice = { kind: "filesUnsupported" };
      console.warn("can't offer the files", e);
      this.emit();
    });
    return true;
  }

  /** 把对方复制的文件（remoteFiles）取下来 */
  async downloadRemoteFiles() {
    const offer = this.remoteFiles;
    if (!offer || this.sid === null || this.download) return;
    this.download = { done: 0, total: 0 };
    this.emit();
    let last = 0;
    try {
      const saved = await downloadFiles(api, this.sid, offer.clip, offer.items, (done, total) => {
        this.download = { done, total };
        // 进度条不用每一块都刷新
        const now = performance.now();
        if (now - last > 200 || done === total) {
          last = now;
          this.emit();
        }
      });
      if (saved && this.remoteFiles === offer) this.remoteFiles = null;
    } catch (e) {
      const error = typeof e === "string" ? (e as FileError) : "io";
      const name = offer.items.length === 1 ? offer.items[0].path[0] : `${offer.items.length}`;
      this.notice = { kind: "fileError", name, error };
    } finally {
      this.download = null;
      this.emit();
    }
  }

  /** 不要对方复制的文件了（关掉下载的提示） */
  dismissRemoteFiles() {
    this.remoteFiles = null;
    this.emit();
  }

  dismissNotice() {
    if (this.notice?.kind === "awdl" || this.notice?.kind === "windowsToGo") this.dismissedTips.add(this.notice.kind);
    this.notice = null;
    this.emit();
  }

  // ───────────────────────── 输入 ─────────────────────────

  /** 发送一组按键（例如 Win、Alt+Tab 等无法在本地直接按下的组合键） */
  sendCombo(codes: string[]) {
    const evs: InputEvent[] = [];
    for (const code of codes) evs.push({ type: "key", code, down: true });
    for (const code of [...codes].reverse()) evs.push({ type: "key", code, down: false });
    this.enqueue(evs, true);
  }

  /** 系统操作（对方是手机时的返回、主页……；只发对方在 hello 里列出的） */
  sendSystem(action: SystemAction) {
    // 「重启采集」不作为能力声明（桌面被控端不声明系统操作），控制端可以无条件发
    if (action === "restartCapture" || this.hostActions.includes(action)) this.enqueue([{ type: "system", action }], true);
  }

  sendText(text: string) {
    if (!text) return;
    // 统一换行，按 Unicode 码点分块，不能把 UTF-16 代理对切成两条无效的 JSON 字符串。
    const t = text.replace(/\r\n/g, "\n").replace(/\n/g, "\r");
    let piece = "", count = 0;
    for (const char of t) {
      piece += char;
      if (++count === 512) {
        this.enqueue([{ type: "text", text: piece }], true);
        piece = "";
        count = 0;
      }
    }
    if (piece) this.enqueue([{ type: "text", text: piece }], true);
  }

  // ───────────────────────── 触摸屏：软键盘 ─────────────────────────

  /**
   * 打开软键盘（要在点击里调用，浏览器才肯弹）：之后打的字按 Unicode 发给对方。
   * 网页版在平板、触摸屏上没有实体键盘，不这么做只能看不能操作。
   */
  openKeyboard() {
    const el = this.ensureKeypad();
    el.value = "";
    this.keypadPrev = "";
    this.keypadOpen = true;
    el.focus({ preventScroll: true });
    this.emit();
  }

  /** 收起软键盘 */
  closeKeyboard() {
    const el = this.keypad;
    this.keypadOpen = false;
    if (el) {
      el.blur();
      el.value = "";
    }
    this.keypadPrev = "";
    this.emit();
    this.focus();
  }

  toggleKeyboard() {
    if (this.keypadOpen) this.closeKeyboard();
    else this.openKeyboard();
  }

  /** 软键盘：一个藏起来的输入框，靠它的输入事件知道打了什么 */
  private ensureKeypad(): HTMLTextAreaElement {
    if (this.keypad) return this.keypad;
    const el = document.createElement("textarea");
    el.className = "soft-keypad";
    el.rows = 1;
    el.autocomplete = "off";
    el.autocapitalize = "off";
    el.spellcheck = false;
    el.setAttribute("autocorrect", "off");
    el.setAttribute("aria-label", "keyboard");
    // 手指按在输入框上不算点画面（不然会发一次点击过去，还可能把焦点抢回去）
    for (const name of ["pointerdown", "pointermove", "pointerup", "pointercancel", "wheel", "contextmenu", "auxclick"]) {
      el.addEventListener(name, (e) => e.stopPropagation());
    }
    el.addEventListener("keydown", (e) => this.onKeypadKey(e));
    el.addEventListener("keyup", (e) => {
      const code = KEYPAD_CODES.get(e.key);
      if (code) { e.preventDefault(); e.stopPropagation(); }
    });
    el.addEventListener("input", () => { if (!this.keypadComposing) this.syncKeypad(); });
    el.addEventListener("compositionstart", () => { this.keypadComposing = true; });
    el.addEventListener("compositionend", () => { this.keypadComposing = false; this.syncKeypad(); });
    el.addEventListener("blur", () => {
      if (!this.keypadOpen) return;
      this.keypadOpen = false;
      this.emit();
    });
    this.screen.appendChild(el);
    this.keypad = el;
    return el;
  }

  /** 软键盘上的控制键（回车、退格、Tab、方向键……）：按键发过去，别的字让它进输入框 */
  private onKeypadKey(e: KeyboardEvent) {
    const code = KEYPAD_CODES.get(e.key);
    if (!code) return; // 打字：留给输入框，input 事件里对比出来
    e.preventDefault();
    e.stopPropagation();
    if (e.repeat && code !== "Backspace" && !code.startsWith("Arrow")) return;
    this.enqueue([{ type: "key", code, down: true }, { type: "key", code, down: false }], true);
  }

  /** 输入框的值变了：删掉的发退格，新打出来的发文字（输入法一次上屏一整个词也行） */
  private syncKeypad() {
    const el = this.keypad;
    if (!el) return;
    const next = el.value;
    const prev = this.keypadPrev;
    let same = 0;
    while (same < next.length && same < prev.length && next[same] === prev[same]) same++;
    const removed = prev.length - same;
    const added = next.slice(same);
    if (removed > 0) {
      const events: InputEvent[] = [];
      for (let i = 0; i < Math.min(removed, 64); i++) {
        events.push({ type: "key", code: "Backspace", down: true }, { type: "key", code: "Backspace", down: false });
      }
      this.enqueue(events, true);
    }
    if (added) this.sendText(added);
    this.keypadPrev = next;
    // 攒太长了（对方没吃掉、输入法一直改）：清掉，别让值无限长
    if (next.length > 512) { el.value = ""; this.keypadPrev = ""; }
  }

  setSwapCtrlCommand(enabled: boolean) {
    if (this.hostPlatform !== "mac" || this.swapCtrlCommand === enabled) return;
    this.swapCtrlCommand = enabled;
    this.onInputSettingsChange?.(this);
    this.emit();
  }

  /** 鼠标模式（见 input.ts） */
  get mouseMode(): MouseMode { return this.input.mode; }
  /** 本机指针锁定在画面上了 */
  get pointerLocked(): boolean { return this.input.locked; }
  /** 游戏模式下指针没锁定：鼠标不发给对方，点一下画面重新锁定（界面上提示一下） */
  get gamePaused(): boolean { return this.input.gamePaused; }

  /** 换鼠标模式（工具栏的鼠标菜单；快捷键 Ctrl+Alt+Shift+M 由 input.ts 处理）。要在点击里调用：游戏模式马上锁定 */
  setMouseMode(mode: MouseMode) {
    this.input.setMode(mode);
    this.focus();
  }

  focus() { this.input.focus(); }
  private releaseAll() { this.input.releaseAll(); }
  private enqueue(events: InputEvent[], urgent: boolean) { this.input.enqueue(events, urgent); }
}

/** 放在单独窗口里的一个显示器（见 popout.ts） */
interface Detached {
  /** 显示器的名字 */
  name: string;
  popout: Popout;
  /** 那个窗口里的画面上的鼠标键盘 */
  input: RemoteInput;
}

/** 光标的一个形状（RGBA，非预乘） */
interface CursorImage {
  w: number;
  h: number;
  hx: number;
  hy: number;
  rgba: Uint8ClampedArray;
  /** 按几种比例缩放、生成好的 CSS cursor（最近用的在前面） */
  made?: { scale: number; css: string }[];
}

function sameView(a: StreamView[], b: StreamView[]): boolean {
  return a.length === b.length && a.every((v, i) => v.display === b[i].display && v.maxShort === b[i].maxShort);
}

function sameQuality(a: QualitySettings, b: QualitySettings): boolean {
  return a.fps === b.fps && a.bitrateKbps === b.bitrateKbps && a.maxShort === b.maxShort
    && a.adaptive === b.adaptive && a.codec === b.codec
    && !!a.manualCodec === !!b.manualCodec
    && !!a.drawCursor === !!b.drawCursor;
}
