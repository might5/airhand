// 与 Rust 端的命令 / 数据结构一一对应。
//
// 控制台有两种运行方式，界面完全相同（见 Backend）。会话都走同一种 WebSocket（console.ts，协议见
// crates/airhand-link/src/console.rs），只是连的地方不同：
// * 桌面版：Tauri 窗口，连本程序只监听 127.0.0.1 的服务；窗口、我的设备这些走 invoke（backend/tauri.ts）；
// * 网页版：浏览器打开 airhand-web（web/）的端口，连它的 `/ws`（backend/web.ts）。
//
// 对会话的操作是 Command（与 Rust 的 airhand_link::controller::Command 相同，Android 也一样），
// 画面 / 光标 / 声音是媒体包（见 media.ts）。样例见 crates/airhand-link/tests/protocol.json。
//
// 和 Rust 之间的 JSON 全都是 camelCase：字段名、枚举值（"h264"、"android"、"quickSettings"），
// 带字段的联合类型用一个字段标明是哪一种（命令 cmd、事件和输入 type、问题和提示 kind）。
import { isTauri } from "@tauri-apps/api/core";
import { tauriBackend } from "./backend/tauri";
import type { ThemePref } from "./theme";
import { webBackend } from "./backend/web";
import type { MediaView, ViewOutput } from "./console";
import type { LocalFiles } from "./files";
import type { Lang } from "./i18n";

export type Codec = "h264" | "h265" | "av1";

/** 与 airhand_proto::session::QualitySettings 对应 */
export interface QualitySettings {
  fps: number;
  bitrateKbps: number;
  /** 输出画面短边上限，0 = 原始分辨率 */
  maxShort: number;
  adaptive: boolean;
  codec: Codec;
  /**
   * 编码格式是手动选的（画质面板里点的）：被控端先保住它，出不了画面时按同格式重试几次才降档
   * （见 `host/pipeline.rs` 的 `degrade_codec`）。自动协商（连上时按对方支持什么挑、对方换了格式跟着走）
   * 不带这一位，走原来的自动回退
   */
  manualCodec?: boolean;
  /**
   * 让对方把光标画进画面里（游戏模式，见 input.ts）。不是画质的一部分：由会话按鼠标模式在发出去的时候加上
   * （session.ts 的 effectiveSettings），保存的画质里没有它
   */
  drawCursor?: boolean;
}

/**
 * 鼠标模式（见 input.ts 和 airhand_proto::session 的"鼠标"）：
 * auto：平时跟着本机指针，对方隐藏光标时（游戏里转视角）自动锁定、发相对移动（默认）；
 * desktop：一直跟着本机指针，从不锁定；
 * game：锁定本机指针、一直发相对移动，对方把光标画进画面里
 */
export type MouseMode = "auto" | "desktop" | "game";
export const MOUSE_MODES: MouseMode[] = ["auto", "desktop", "game"];

export interface DisplayInfo {
  index: number;
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  primary: boolean;
}

/**
 * 一路画面看哪个显示器（airhand_proto::session::StreamView，见那里的"多屏"）：`display` 是 DisplayInfo.index，
 * `maxShort` 是按这一路显示的大小要的短边上限（0 = 不限，和画质设置里的取较严的）
 */
export interface StreamView {
  display: number;
  maxShort: number;
}

export type ServerState =
  | { state: "connecting" }
  | { state: "connected" }
  | { state: "disconnected"; reason: Problem };

/**
 * 显示给用户的问题，与 Rust 端 airhand_link::Problem 一一对应（JSON 以 kind 区分）。
 *
 * Rust 端只传类型，界面显示时才按当前语言变成文字（见 messages.ts 的 problemText），
 * 所以不会出现别的电脑或服务器的语言，切换语言时已显示的问题也会跟着变。
 * `detail` 是技术信息（英文），原样显示。
 */
export type Problem =
  // 与中转服务器的连接
  | { kind: "serverUnreachable"; detail: string }
  | { kind: "certMismatch" }
  | { kind: "incompatible"; server: number; client: number }
  | { kind: "serverLost"; detail: string }
  // 连接被控端
  | { kind: "notConnected" }
  | { kind: "invalidCode" }
  | { kind: "codeNotFound" }
  | { kind: "rateLimited" }
  | { kind: "hostBusy" }
  | { kind: "serverTimeout" }
  /**
   * 连上了（握手完成）但一直没等到第一帧画面，超时后主动停掉这次连接（见 CONNECT_GIVE_UP_MS）。
   * 只在控制端本地产生：三端同一条，"还在等"的阶段不该出现，只有真放弃时出现一次
   */
  | { kind: "connectTimeout" }
  /** 重连时对方不在线（服务器确认过是之前连上的那台）：对方重新上线时会收到 onHostOnline */
  | { kind: "hostOffline" }
  // 端到端加密（见 Rust 的 airhand_proto::handshake）
  /** 对方的身份（公钥）和记下的不一样：不自动重连，用户确认是对方重装之后输入配对码重新配对 */
  | { kind: "hostKeyChanged" }
  /** 对方要求配对码（第一次连这台电脑） */
  | { kind: "pairingRequired" }
  | { kind: "pairingFailed" }
  /** 对方暂停了配对（有人多次输错配对码） */
  | { kind: "pairingUnavailable" }
  /** 与对方的会话版本不兼容：peer 比 ours 大要更新本机，否则对方更新 */
  | { kind: "peerIncompatible"; peer: number; ours: number }
  // 会话
  | { kind: "hostEnded" }
  | { kind: "hostUnresponsive" }
  | { kind: "kicked" }
  | { kind: "codeChanged" }
  | { kind: "sessionEnded" }
  // 其它
  | { kind: "noSession" }
  | { kind: "noClipboardText" }
  | { kind: "failed"; detail: string }
  // 只在控制台里产生（Rust 端没有）
  /** 与控制端服务（桌面版：本程序；网页版：airhand-web）的连接断了 */
  | { kind: "consoleLost" }
  /** 浏览器不允许读取剪贴板 */
  | { kind: "clipboardBlocked" };

/** 被控端发来的提示，与 Rust 端 airhand_link::controller::NoticeView 对应 */
/** 解锁失败的原因（与 `airhand_proto::session::UnlockFailure` 相同） */
export type UnlockFailure =
  /** 屏幕本来就没锁 */
  | "notLocked"
  /** 对方没开"允许远程解锁本机屏幕"，或者这个平台做不到 */
  | "unsupported"
  /** 对方拒绝了（系统不让投递键击，例如 macOS 的 Secure Input） */
  | "denied"
  /** 输进去了，但过了几秒屏幕还没解开：密码不对 */
  | "timeout";

/**
 * 网页版的"自动解锁"库（见 `backend/web.ts` 的 `WebConsole.unlockVault`）。
 *
 * 桌面版没有这一套：密码直接进系统凭据库（Windows 的 DPAPI、macOS 的钥匙串），随时取得到，所以 `Backend`
 * 里它是可选的。浏览器里没有这种凭据库，用户又不能把登录密码交给控制台服务器（服务端零凭据，见
 * `web/src/console.rs`），所以改成由用户自己设一个**主密码**：密钥由它派生（PBKDF2-SHA256 → AES-GCM 256），
 * 密文存在浏览器的 IndexedDB 里，主密码只留在这个页面的内存里。**默认关闭**，用户主动开启才生效；安全性
 * 弱于系统凭据库（同源的脚本、浏览器扩展、拿到浏览器数据目录的人都能拿密文去试主密码）。
 */
export interface UnlockVault {
  /** 开着吗、本页解出主密码了吗、存了几台设备的密码 */
  status(): Promise<UnlockVaultStatus>;
  /**
   * 开启自动解锁：用主密码派生密钥，先把 `password`（这次要投的那台设备的）加密存起来，再记住主密码。
   * `hostKey` 是对方的公钥指纹，`password` 为 null 时只建库、不存密码
   */
  enable(master: string, hostKey: string | null, password: string | null): Promise<void>;
  /** 用主密码解库。`hostKey` 用来数这台设备连续输错了几次（到 5 次就清掉它的条目） */
  unlock(master: string, hostKey: string | null): Promise<UnlockVaultResult>;
  /** 忘掉本页的主密码（刷新页面也是这个效果） */
  lock(): void;
  /** 关掉自动解锁，并清掉本浏览器存的所有密码 */
  disable(): Promise<void>;
}

export interface UnlockVaultStatus {
  /** 用户开过自动解锁吗（默认关闭：没开过就是 false） */
  enabled: boolean;
  /** 本页已经解出主密码（刷新页面之后要重新解） */
  unlocked: boolean;
  /** 存着几台设备的密码 */
  count: number;
  /** 这个浏览器能不能用本地加密存储（无痕模式、禁用了 IndexedDB 或没走 HTTPS / localhost 时是 false） */
  available: boolean;
}

/** 解库的结果 */
export type UnlockVaultResult =
  | { kind: "ok" }
  /** 主密码不对，还能试 `left` 次 */
  | { kind: "wrong"; left: number }
  /** 主密码连续输错，这台设备的条目已经清掉了 */
  | { kind: "wiped" }
  /** 没开启自动解锁，或者这个浏览器用不了本地加密存储 */
  | { kind: "off" };

export type RemoteNotice =
  | { kind: "noDisplays" }
  | { kind: "wayland" }
  | { kind: "captureFailed"; detail: string }
  /** 屏幕采集恢复：撤下 captureFailed（本身不显示） */
  | { kind: "captureRecovered" }
  /** 被控端无法采集声音（只发给开着声音的控制端） */
  | { kind: "audioFailed"; detail: string }
  /** 声音采集恢复：撤下 audioFailed（本身不显示） */
  | { kind: "audioRecovered" }
  /** 被控端（macOS）缺少的系统权限；两项都为 false 表示已经全部授予 */
  | { kind: "missingPermissions"; screen: boolean; input: boolean }
  /** 对方 Mac 走 Wi-Fi、AWDL（隔空投送等用的 Wi-Fi 直连）开着，画面可能周期性地卡顿；active 为 false 时撤下 */
  | { kind: "awdl"; active: boolean }
  /** 对方电脑（Windows）被标记成了 Windows To Go，系统不给用硬件编码器，画面只能软件编码 */
  | { kind: "windowsToGo" };

export interface AppInfo {
  version: string;
  /** 中转服务器地址 */
  server: string;
  pinned: boolean;
  /** 被控端看到的本控制端名称（桌面版是计算机名） */
  hostname: string;
  lang: Lang;
  /** 配置文件（也保存着"我的设备"）的路径；网页版没有 */
  configPath?: string | null;
}

/** 中转服务器的设置（桌面版，与 Rust 的 config::ServerConfig 对应） */
export interface ServerConfig {
  /** 现在用的服务器地址 host:port */
  server: string;
  /** 固定的证书指纹（64 位小写十六进制）；"" = 不固定，第一次连接时记住服务器的证书 */
  fingerprint: string;
  /** 没有固定指纹时，第一次连上这个服务器时记住的证书指纹（还没连上过时为 null） */
  remembered: string | null;
  /** 编译进程序的地址和指纹（恢复默认用） */
  defaultServer: string;
  defaultFingerprint: string;
}

/** 桌面版：在控制台里改中转服务器的设置（网页版的服务器由部署时的环境变量决定，不能在页面里改） */
export interface ServerSettings {
  get(): Promise<ServerConfig>;
  /**
   * 保存（写进 config.toml），本机的被控端和控制台马上用新的设置重新连接：和控制台之间的连接会断开一下，
   * 会话自己重试。返回换好之后的设置
   */
  set(server: string, fingerprint: string): Promise<ServerConfig>;
}

/** 更新通道（与 Rust 的 update::Channel 对应）：正式版（默认）/ 也升级到预发布版（-rc.N） */
export type UpdateChannel = "stable" | "prerelease";

/** 找到的新版本（update::Release） */
export interface UpdateRelease {
  version: string;
  prerelease: boolean;
  /** 发布页面（更新说明、手动下载） */
  page: string;
}

/** 为什么没能更新（update::UpdateProblem）。detail 是技术信息（英文） */
export type UpdateProblem =
  | { kind: "network"; detail: string }
  | { kind: "corrupted" }
  | { kind: "declined" }
  | { kind: "noPermission" }
  | { kind: "install"; detail: string };

/** 自动更新的状态（update::UpdateStatus，只有桌面版） */
export type UpdateStatus = {
  /** 这个构建有更新源；没有时不显示更新的选项 */
  enabled: boolean;
  current: string;
  channel: UpdateChannel;
  autoCheck: boolean;
  /** 能自己装新版本；不能的话"更新"打开发布页面 */
  canInstall: boolean;
} & (
  | { state: "idle" | "checking" | "upToDate" }
  | { state: "available"; release: UpdateRelease }
  | { state: "downloading"; release: UpdateRelease; received: number; total: number }
  | { state: "installing"; release: UpdateRelease }
  | { state: "failed"; problem: UpdateProblem; release: UpdateRelease | null }
);

/** 桌面版的自动更新（由 Rust 做，见 src-tauri/src/update/） */
export interface Updates {
  status(): Promise<UpdateStatus>;
  /** 状态变了（包括在托盘菜单里操作的）。返回取消订阅的函数 */
  onChanged(cb: (s: UpdateStatus) => void): () => void;
  check(): Promise<void>;
  /** 下载、安装找到的新版本（不能自己装时打开发布页面） */
  install(): Promise<void>;
  /** 在浏览器里打开发布页面 */
  openPage(): Promise<void>;
  setChannel(channel: UpdateChannel): Promise<void>;
  setAutoCheck(on: boolean): Promise<void>;
}

/**
 * 这台电脑自己的设置（与 Rust 的 `config::SettingsSnapshot` 对应）：键名和 config.toml 里的一样，
 * 所以这里也用 snake_case，省得两边对表。
 */
export interface SettingsSnapshot {
  /** 远程控制结束后锁屏 */
  lock_on_end: boolean;
  /** 有人连着的时候不自动睡眠 */
  prevent_sleep: boolean;
  /** 采集声音时本机静音 */
  mute_local_audio: boolean;
  /** 允许控制端解锁本机屏幕 */
  auto_unlock: boolean;
  /** 远程控制时暂停隔空投送（macOS） */
  pause_awdl: boolean;
  /** 允许控制端打开防窥模式 */
  privacy_mode: boolean;
  /** 登录时自动启动 */
  autostart: boolean;
  update_channel: UpdateChannel;
  /** 自动检查更新 */
  check_updates: boolean;
}

/** 设置面板里的一项 */
export type SettingName = keyof SettingsSnapshot;

/** 设置面板读写（只有桌面版：网页版控制台所在的那台机器不归这个页面管） */
export interface Settings {
  /** 现在的设置。每次调用都重新读配置文件：别的窗口、托盘菜单改过的也能看到 */
  get(): Promise<SettingsSnapshot>;
  /**
   * 改一项（写进 config.toml，能马上生效的马上生效）。值没变时不写文件。
   * 返回改完之后的整份设置
   */
  set<K extends SettingName>(name: K, value: SettingsSnapshot[K]): Promise<SettingsSnapshot>;
  /** 设置变了（在这里改的，或者在托盘菜单 / 原生菜单里改的）。返回取消订阅的函数 */
  onChanged(cb: (s: SettingsSnapshot) => void): () => void;
}

/**
 * 设置面板「控制与配对」要显示的那两个码（与 Rust 的 `status::HostCodes` 对应）。
 *
 * 说的是"这台电脑被别人连"时的状态，不归控制台管：控制码连上中转服务器才有、配对码要等被控端启动，
 * 所以都由 Rust 那边给出，界面只管显示
 */
export interface HostCodes {
  /** 控制码（已经是分组好的写法 `123 456`，和托盘菜单里显示的一样）；null 表示还没连上中转服务器 */
  code: string | null;
  /**
   * 配对码（第一次连接本机时要输入的 6 位数字）。也已经是分组好的写法 `123 456`；
   * null 表示还不知道（被控端还没启动）。要复制、要交给对方的是纯数字，见 `digitsOf`
   */
  pairing: string | null;
  /** 有人多次输错配对码，配对暂停了 */
  pairingLocked: boolean;
}

/** 本机被控端的那几个码（只有桌面版：网页版控制台所在的那台电脑不归这个页面管） */
export interface HostCodesSource {
  /** 现在的码。每次调用都重新读运行状态：别的窗口、托盘菜单里改过的也能看到 */
  get(): Promise<HostCodes>;
  /** 码变了（连上中转服务器、换了码、配对码变了）。返回取消订阅的函数 */
  onChanged(cb: (c: HostCodes) => void): () => void;
  /**
   * 换一个控制码（配对码也换一个，配对过的控制端全部忘掉，正连着的会被断开）。
   * 新码由中转服务器分配，拿到之后写进 config.toml，再经 onChanged 回到界面。
   * 没连上中转服务器、被控端没在跑时 reject
   */
  newCode(): Promise<void>;
  /**
   * 换一个配对码：暂停了的配对随之恢复，配对过的控制端不受影响。
   * 写进 config.toml 的 `pairing`，再经 onChanged 回到界面。被控端没在跑时 reject
   */
  newPairing(): Promise<void>;
}

/**
 * 正在控制本机的一个控制端（与 Rust 的 `status::Controlling` 对应）。
 *
 * 设置面板「被控行为」第一排用它显示"谁在控制本机"，并逐个断开
 */
export interface HostController {
  /** 端到端握手确认过的计算机名；空串表示控制端没报自己的名字（界面用 IP 顶上） */
  name: string;
  /** 服务器看到的控制端地址 */
  ip: string;
  /** 安全码（对方界面上显示的是同一个，`000-000` 的写法）；还没握手完时为 null */
  safety: string | null;
  /** 只断开这一个时要用它（见 {@link HostControllersSource.kick}） */
  sessionId: number;
}

/** 正在控制本机的那些控制端（只有桌面版：网页版控制台所在的那台电脑不归这个页面管） */
export interface HostControllersSource {
  /** 现在有谁在控制本机，先连上的在前。每次调用都重新读运行状态 */
  get(): Promise<HostController[]>;
  /** 谁在控制本机变了（连进来、自己断开、被踢掉）。返回取消订阅的函数 */
  onChanged(cb: (c: HostController[]) => void): () => void;
  /** 断开一个（`sessionId`）或者全部（不传）。全部和托盘菜单里那项一样：服务器会换密钥 */
  kick(sessionId?: number): Promise<void>;
}

/** "我的设备"里的一台：连接过的电脑（与 Rust 端 devices::Device 对应，保存在 config.toml 的 [[device]] 里） */
export interface SavedDevice {
  /** 6 位控制码 */
  code: string;
  /** 用户起的名字，null 表示用对方的设备名 */
  alias: string | null;
  /** 对方的设备名 */
  name: string;
  os: string;
  /** 重连凭证：对方不在线时等它上线，不算猜码 */
  resume: ResumeToken | null;
  /** 最后一次连上的时间（Unix 毫秒） */
  lastUsed: number;
  /** 上次用的画质 */
  quality: QualitySettings | null;
  /** 上次用的鼠标模式；没有（自动、之前的版本、网页版刚记下的）就是自动 */
  mouse?: MouseMode | null;
  /** 操作这台 Mac 时互换物理 Ctrl 和 Command 键，默认关闭 */
  swapCtrlCommand?: boolean;
  /** 对方的端到端加密公钥（64 位十六进制，第一次连上时记下）：之后只认它 */
  hostKey: string | null;
}

/**
 * 重连凭证（与 airhand_proto::signal::ResumeToken 对应，16 个字节）：连上时得到，会话断了之后重连时原样带上。
 * 带凭证的重连不会被服务器当成猜控制码而限速；对方不在线时回答 hostOffline，对方回来时通知 onHostOnline
 */
export type ResumeToken = number[];

export interface SessionInfo {
  sid: number;
  code: string;
  hostName: string;
  hostOs: string;
  resume: ResumeToken;
  /** 对方的端到端加密公钥：记进我的设备，下次连时带上（ConnectOptions.hostKey） */
  hostKey: string;
  /** 安全码：对方托盘里显示的是同一个 */
  safety: string;
}

export type RoutePolicy = "auto" | "preferDirect" | "relayOnly";

/** 不把候选地址、端口或指纹送到界面。observed 是中转实际观测到的地址族位图。 */
export interface RouteStats {
  policy: RoutePolicy;
  state: "waiting" | "punching" | "punchFailed" | "handshakeFailed" | "measuring" | "relayFaster"
    | "direct" | "lost" | "relayOnly" | "noAnswer" | "unavailable" | "standby";
  round: number;
  localObserved: number | null;
  peerObserved: number | null;
  family: 4 | 6 | null;
  relayMs: number | null;
  directMs: number | null;
}

/**
 * 怎样连这台电脑（除了控制码），开始时的画质和声音。与 Rust 的 airhand_link::controller::ConnectOptions 对应，
 * 三种界面的 connect 都是这些字段加上控制码
 */
export interface ConnectOptions {
  /** 本次连接的选路偏好：不填按自动 */
  route?: RoutePolicy;
  /** 重连凭证：之前连上时得到的，第一次连接时为 null */
  resume: ResumeToken | null;
  /** 之前记下的对方公钥：只认它（对不上是 hostKeyChanged） */
  hostKey: string | null;
  /** 配对码（对方要求配对时） */
  pairing: string | null;
  /** 开始时的画质：在端到端握手里交给对方，它一开始就按这个建编码器 */
  settings: QualitySettings;
  /** 开始时要不要声音（同上） */
  audio: boolean;
  /** 开始时看哪几个显示器（第 i 项是第 i 路画面）；不带、空的是只看主显示器（第一次连时还不知道对方有哪些显示器） */
  view?: StreamView[];
  /** 开始时要不要防窥模式：重连时带上现在的开关，对方的屏幕不会在重连的间隙里露出来；不带是不要 */
  privacy?: boolean;
}

/**
 * 剪贴板里的文件的一项（airhand_proto::files::FileEntry）：公告里 path 只有一段（名称），列表里是相对被列的目录的几段。
 * 链接带着它指向的路径（分隔符是 /）
 */
export interface FileEntry {
  path: string[];
  kind: "file" | "dir" | "link";
  size: number;
  /** 修改时间（Unix 毫秒） */
  mtime: number | null;
  target?: string;
}

/** 剪贴板里的文件为什么传不了（airhand_proto::files::FileError） */
export type FileError =
  | "notFound"
  | "denied"
  | "changed"
  | "io"
  | "tooLarge"
  | "expired"
  | "invalid"
  | "busy"
  | "tooMany"
  | "closed";

/** 被控端的平台，与 airhand_proto::session::Platform 对应（对方的版本更新、报了这边不认识的平台时是 linux） */
export type Platform = "windows" | "mac" | "linux" | "android" | "ios";

/**
 * 被控端能不能接本机的麦克风（airhand_proto::session::MicState）：unsupported = 那个平台还不支持；
 * noDevice = 打开转发时可安装驱动，steamMissing = 需要先安装 Steam，preparing = 正在准备设备，setupFailed = 驱动未就绪。
 */
export type MicState = "unsupported" | "noDevice" | "ready" | "busy" | "failed" | "steamMissing" | "preparing" | "setupFailed";

/**
 * 被控端的防窥模式（airhand_proto::session::PrivacyState）：unavailable = 对方没装虚拟显示器驱动（或不是为所有用户安装的），
 * Mac 没有允许辅助功能，notAllowed = 对方的设置不允许，starting = 正在打开（Windows 换成虚拟显示器），
 * failed = 刚才没能打开（已恢复原样）。
 */
export type PrivacyState = "unavailable" | "notAllowed" | "off" | "starting" | "on" | "failed";

/** 系统操作（手机的导航键等），与 airhand_proto::session::SystemAction 对应 */
export type SystemAction =
  | "back"
  | "home"
  | "recents"
  | "notifications"
  | "quickSettings"
  | "screenshot"
  | "lockScreen"
  | "powerMenu"
  | "volumeUp"
  | "volumeDown"
  /** 让被控端重开采集器（桌面被控端用它救静默失效的画面） */
  | "restartCapture";

export type SessionEvent =
  | {
      type: "hello";
      hostname: string;
      os: string;
      version: string;
      displays: DisplayInfo[];
      /** 第 0 路画面是哪个显示器 */
      current: number;
      /** 每一路画面是哪个显示器（第 i 项是第 i 路） */
      shown: number[];
      /** 对方最多能同时发几路画面（同时看几个显示器） */
      maxStreams: number;
      codecs: Codec[];
      platform: Platform;
      /** 能接收多点触摸（控制台用鼠标，不发触摸） */
      touch: boolean;
      /** 支持的系统操作 */
      actions: SystemAction[];
      /** 对方开着"允许远程解锁本机屏幕"（见 SessionEvent 的 lock） */
      unlock: boolean;
    }
  | { type: "displays"; displays: DisplayInfo[]; current: number; shown: number[] }
  | {
      type: "stats";
      fps: number;
      kbps: number;
      rttMs: number | null;
      /** 往返时延前后两次相差多少（平滑过），还没量过两次时为 null */
      jitterMs: number | null;
      /** 最近收到的画面里受丢包影响的占百分之几（等重传卡住过的，或者收到了却解不了、跳过的） */
      stallPct: number;
      width: number;
      height: number;
      frames: number;
      /** 画面是从直连来的（两台设备之间打通的路，不经过服务器） */
      direct: boolean;
      /** 为什么走了这条路径（旧版被控端不发） */
      route?: RouteStats;
    }
  /** 第 stream 路画面的编码器 */
  | { type: "encoder"; stream: number; codec: Codec; name: string; hardware: boolean; width: number; height: number }
  | { type: "notice"; notice: RemoteNotice }
  /**
   * 对方的屏幕锁着没有：会话开始时一次，之后有变化再来。被控端版本旧、不会发这个事件时按"没锁"处理。
   * `unlockable`：对方开着"允许远程解锁本机屏幕"，可以发 unlock
   */
  | { type: "lock"; locked: boolean; unlockable: boolean }
  /** 一次解锁的结果。`reason` 见 UnlockFailure */
  | { type: "unlockResult"; ok: boolean; reason: UnlockFailure }
  /** 被控端复制的文本（只有网页版会收到，由 backend/web.ts 处理） */
  | { type: "clipboard"; text: string }
  /** 被控端能不能接本机的麦克风：会话开始时一次，之后有变化再来；对方的版本旧时没有。detail：出错时的技术信息 */
  | { type: "mic"; state: MicState; detail: string | null }
  /** 被控端的防窥模式：会话开始时一次，之后有变化再来；对方不支持（Linux、手机、版本旧）时没有。detail：没能打开的原因 */
  | { type: "privacy"; state: PrivacyState; detail: string | null }
  /** 被控端采集声音时本机静音开着没有：会话开始时一次，之后有变化再来；对方没有这一项（不是 macOS 14.2 以上）时没有 */
  | { type: "muteLocal"; on: boolean }
  /** 被控端复制了文件（只有网页版会收到；桌面版直接放进本机剪贴板）：要内容时用 remoteList / remoteRead 取 */
  | { type: "clipboardFiles"; clip: number; items: FileEntry[] }
  /** 剪贴板里的文件传不了（被控端那边的、这边的）：哪个文件、为什么 */
  | { type: "fileError"; name: string; error: FileError }
  | { type: "closed"; reason: Problem; retry: boolean };

export type MouseButton = "left" | "right" | "middle" | "back" | "forward";

export type TouchPhase = "down" | "move" | "up" | "cancel";

/** 与 airhand_proto::session::InputEvent 对应（以 type 区分） */
export type InputEvent =
  /** 移到这个位置（0..1，相对第 stream 路画面；第 0 路不写） */
  | { type: "mouseMove"; x: number; y: number; stream?: number }
  /** 相对移动（被控端光标隐藏时，例如游戏里转视角）：鼠标的原始计数，约等于被控端的像素 */
  | { type: "mouseDelta"; dx: number; dy: number }
  | { type: "mouseButton"; button: MouseButton; down: boolean }
  | { type: "wheel"; dx: number; dy: number }
  | { type: "key"; code: string; down: boolean }
  | { type: "text"; text: string }
  /** 触摸点（只发给能接收触摸的被控端；控制台用鼠标，不发） */
  | { type: "touch"; id: number; phase: TouchPhase; x: number; y: number }
  | { type: "system"; action: SystemAction }
  | { type: "releaseAll" };

/** 对会话的操作，与 airhand_link::controller::Command 对应（JSON 以 cmd 区分） */
export type Command =
  | { cmd: "input"; sid: number; events: InputEvent[] }
  | { cmd: "settings"; sid: number; settings: QualitySettings }
  /** 请被控端马上给第 stream 路画面编一个关键帧（不写是第 0 路） */
  | { cmd: "keyframe"; sid: number; stream?: number }
  /** 只看被控端的第 index 个显示器 */
  | { cmd: "display"; sid: number; index: number }
  /** 看被控端的哪几个显示器：第 i 项是第 i 路画面（多屏同时显示） */
  | { cmd: "view"; sid: number; streams: StreamView[] }
  /** 开启 / 关闭被控端的声音 */
  | { cmd: "audio"; sid: number; enabled: boolean }
  /** 打开 / 关闭本机的麦克风（打开之后 Worker 把编好的声音包发给控制端服务，见 media.ts 的 micMessage） */
  | { cmd: "mic"; sid: number; enabled: boolean }
  /** 打开 / 关闭被控端的防窥模式（对方的显示器黑屏、键盘鼠标不起作用） */
  | { cmd: "privacy"; sid: number; on: boolean }
  /** 打开 / 关闭被控端"采集声音时本机静音"（对方采集期间它自己不出声；只有 macOS 14.2 以上的被控端有这一项） */
  | { cmd: "muteLocal"; sid: number; on: boolean }
  /** 打开 / 关闭被控端的自适应分辨率（补屏的虚拟显示器按这个窗口的大小建，被控端是电脑时才有用） */
  | { cmd: "adaptive"; sid: number; on: boolean }
  /**
   * 控制端窗口的尺寸（设备像素）：被控端开着自适应分辨率时按它建补屏的虚拟显示器，窗口变了就重报。
   * `scale`：本机屏幕的缩放比例（百分之一，`devicePixelRatio` × 100）：被控端按它挑 1 倍还是 HiDPI
   */
  | { cmd: "viewport"; sid: number; w: number; h: number; scale: number }
  /** 把这里复制的文本发给被控端（网页版：浏览器自己读剪贴板） */
  | { cmd: "clipboard"; sid: number; text: string }
  /** 打开 / 关闭剪贴板同步 */
  | { cmd: "clipboardSync"; sid: number; enabled: boolean }
  /** 这里的剪贴板换成了文件以外的东西：之前公告的文件不再是最新的（网页版） */
  | { cmd: "clipboardCleared"; sid: number }
  /** 收到了第 seq 帧画面（累积确认；控制台的 Worker 收到画面时自己发，走二进制，见 ack.ts） */
  | { cmd: "ack"; sid: number; seq: number; stream?: number }
  | { cmd: "disconnect"; sid: number };

/** 桌面版的弹出窗口（Tauri 窗口，按 label 找到它，见 src-tauri/src/popout.rs） */
export interface PopoutFrames {
  setFullscreen(label: string, on: boolean): Promise<void>;
  isFullscreen(label: string): Promise<boolean>;
  /** 把窗口拿到前面（最小化了的先还原） */
  focus(label: string): Promise<void>;
  close(label: string): Promise<void>;
}

/** 控制台与控制端服务之间的通道。会话的部分两种运行方式共用（console.ts 的 ConsoleLink） */
export interface Backend {
  /** desktop = 桌面版（Tauri 窗口）；web = 网页版（浏览器） */
  readonly kind: "desktop" | "web";
  appInfo(): Promise<AppInfo>;
  serverStatus(): Promise<ServerState>;
  /** 返回取消订阅的函数 */
  onServerStatus(cb: (s: ServerState) => void): () => void;
  /** 会话的画面：canvas 交给 Worker 绘制（之后主线程不能再画它），`out` 收它的消息 */
  view(canvas: HTMLCanvasElement, out: ViewOutput): MediaView;
  /**
   * 连接。`opts`：重连凭证、记下的对方公钥、配对码、开始时的画质和声音（见 ConnectOptions）；
   * `view`：画面和声音交给它；`onEvent`：会话事件；`clipboard`：开始时是否同步剪贴板
   */
  connect(
    code: string,
    opts: ConnectOptions,
    view: MediaView,
    onEvent: (ev: SessionEvent) => void,
    clipboard: boolean,
  ): Promise<SessionInfo>;
  /** 在等的被控端（connect 返回过 hostOffline）重新上线了，参数是控制码（数字）。返回取消订阅的函数 */
  onHostOnline(cb: (code: number) => void): () => void;
  /** 对会话的操作（画面的确认由 Worker 在收到画面时自己发） */
  command(c: Command): Promise<void>;
  /** 读取本机剪贴板文本（用于"作为按键输入"） */
  localClipboardText(): Promise<string>;
  /** 切换到被控端（只有桌面版） */
  switchToHost(): Promise<void>;
  /** 切换界面语言（桌面版同时作用于托盘菜单） */
  setLanguage(lang: Lang): Promise<void>;
  /** 记下选的外观（桌面版：config.toml，窗口本身也跟着换；网页版：localStorage）。界面由 theme.ts 切换 */
  setTheme(theme: ThemePref): Promise<void>;
  /** 语言被切换（包括在托盘菜单里切换） */
  onLangChanged(cb: (lang: Lang) => void): () => void;
  /**
   * 点了原生菜单栏的一项（macOS / Windows 的窗口菜单，见 src-tauri/src/menu.rs）。
   * 参数是菜单项的 id（"new_connection"、"close_tab"、"overview"……）；网页版没有菜单，返回空函数
   */
  onMenu(cb: (id: string) => void): () => void;
  /**
   * 这只窗口从「只改设置」的那只换成了整只控制台（托盘「打开控制台」，
   * 见 src-tauri/src/lib.rs 的 open_console）。网页版没有这种窗口，返回空函数
   */
  onSettingsOnlyChanged(cb: (only: boolean) => void): () => void;
  /** 让窗口全屏（桌面版；网页版只有网页全屏，什么也不做） */
  setWindowFullscreen(on: boolean): Promise<void>;
  /**
   * 窗口进出全屏了（系统原生全屏：点绿色按钮、用菜单、界面发起都算）。
   * 网页版没有系统全屏，返回空函数
   */
  onWindowFullscreen(cb: (on: boolean) => void): () => void;
  /**
   * 弹出窗口（把对方的一个显示器放到单独的窗口里，见 popout.ts）的全屏、关闭：桌面版按窗口的 label 由 Rust 处理
   * （网页全屏不会让 WebView2 的窗口变大，window.close 在 macOS、Linux 上关不掉窗口）；网页版没有，用浏览器自己的
   */
  readonly popouts?: PopoutFrames;
  /** 我的设备（桌面版：config.toml 里的）。返回 null 表示不能保存（网页版：只在本页面的内存里） */
  loadDevices(): Promise<SavedDevice[] | null>;
  /** 保存整个列表 */
  saveDevices(devices: SavedDevice[]): Promise<void>;
  /**
   * 剪贴板里的文件（见 files.ts）。这里复制的文件（粘贴到画面上、拖到画面上的）公告给被控端，它粘贴时才来取
   * （由 `files` 读）；桌面版的本机剪贴板由 Rust 端自己同步，只有拖放走这里
   */
  offerFiles(sid: number, files: LocalFiles): Promise<void>;
  /** 被控端复制的文件（clipboardFiles 事件）：列出目录 */
  remoteList(sid: number, clip: number, path: string[], recursive: boolean): Promise<FileEntry[]>;
  /** 被控端复制的文件：从 offset 开始最多读 len 字节（`file` 是这边选的编号，一个文件一个；读完了 remoteClose） */
  remoteRead(
    sid: number,
    clip: number,
    file: number,
    path: string[],
    size: number,
    mtime: number | null,
    offset: number,
    len: number,
  ): Promise<Uint8Array>;
  remoteClose(sid: number, file: number): void;
  /**
   * 让对方的屏幕解锁（见 Rust 侧的 `host/unlock.rs`）。`submit` 为 false 只试着输一遍、不按回车：
   * 第一次设置密码时先确认它能用，再决定要不要记住。
   * 密码不走 [`Backend.command`] 的 JSON：桌面版经 Tauri 命令直接交给控制端服务
   */
  unlock(sid: number, password: string, submit: boolean): Promise<void>;
  /** 记住这台设备的解锁密码（键是对方的端到端加密公钥）。桌面版进系统凭据库，网页版不支持 */
  unlockStore(hostKey: string, password: string): Promise<void>;
  /** 这台设备记住的解锁密码；没记住是 null */
  unlockLoad(hostKey: string): Promise<string | null>;
  /**
   * 这台设备存过密码没有。界面只想显示"已保存/未保存"时用这个：
   * 它不取明文，桌面版的钥匙串也就不会因为打开设置面板而弹授权框
   */
  unlockHas(hostKey: string): Promise<boolean>;
  /** 忘掉这台设备的解锁密码 */
  unlockForget(hostKey: string): Promise<void>;
  /**
   * 网页版的本地加密自动解锁库（见 [`UnlockVault`]）；桌面版为 undefined，密码在系统凭据库里，不需要主密码
   */
  readonly unlockVault?: UnlockVault;
  /** 桌面版的无边框窗口（标题栏和窗口按钮由界面自己画）；网页版在浏览器里，为 null */
  readonly frame: WindowFrame | null;
  /** 自动更新（只有桌面版；网页控制台随 Docker 镜像更新） */
  readonly updates?: Updates;
  /** 改中转服务器的设置（只有桌面版） */
  readonly serverSettings?: ServerSettings;
  /** 设置面板里的那些开关（只有桌面版；托盘菜单里改的也是同一份） */
  readonly settings?: Settings;
  /**
   * 控制台自己的本机偏好（只有桌面版：写 config.toml 旁边的 prefs.json，见 src-tauri/src/prefs.rs）。
   * 网页版没有这一条：浏览器里的 localStorage 本来就存得住（见 lib/prefs.ts）
   */
  readonly prefs?: Prefs;
  /** 设置面板「控制与配对」里的控制码、配对码（只有桌面版） */
  readonly hostCodes?: HostCodesSource;
  /** 设置面板「被控行为」第一排：正在控制本机的控制端（只有桌面版） */
  readonly hostControllers?: HostControllersSource;
  /** 退出登录：清掉访问密码的 Cookie 回登录页（只有网页版设了 AIRHAND_WEB_PASSWORD 时才有意义） */
  readonly logout?: () => Promise<void>;
  /** 这台服务器设了访问密码吗（只有网页版）：决定设置面板里要不要出现「退出登录」 */
  readonly needsLogin?: () => Promise<boolean>;
}

/**
 * 控制台自己的本机偏好：桌面版存在 config.toml 旁边的小 JSON 文件里（见 src-tauri/src/prefs.rs），
 * 因为控制台窗口是隐私模式建的、localStorage 存不住（见 lib/prefs.ts）
 */
export interface Prefs {
  /** 改一项（`value` 为 `null`：删掉这一项，回到默认值）。写不进去只在这次有效 */
  set(key: string, value: string | null): Promise<void>;
}

/** 无边框窗口的操作。拖动和双击最大化由 Tauri 按 data-tauri-drag-region 处理 */
export interface WindowFrame {
  /** 由界面主动发起拖动窗口：专注模式下没有标题栏，靠工具栏的抓手（Tauri 的 startDragging） */
  startDragging(): Promise<void>;
  minimize(): Promise<void>;
  toggleMaximize(): Promise<void>;
  isMaximized(): Promise<boolean>;
  /** 窗口大小变化（包括最大化 / 还原）。返回取消订阅的函数 */
  onResized(cb: () => void): () => void;
  /** 请求关闭：和点系统的关闭按钮、Alt+F4 一样，先经过 onCloseRequested */
  close(): Promise<void>;
  /** 直接关闭，不再询问（关闭控制台 = 回到被控端模式） */
  destroy(): Promise<void>;
  /** 用户要关闭窗口：回调返回 false 时先不关（界面询问之后再调用 destroy）。返回取消订阅的函数 */
  onCloseRequested(cb: () => boolean): () => void;
}

export const api: Backend = isTauri() ? tauriBackend() : webBackend();

/** Rust 命令失败时返回的是 Problem；其它异常（例如前端自己抛出的）包装成 failed */
export function toProblem(e: unknown): Problem {
  if (typeof e === "object" && e !== null && typeof (e as { kind?: unknown }).kind === "string") return e as Problem;
  return { kind: "failed", detail: e instanceof Error ? e.message : String(e) };
}
