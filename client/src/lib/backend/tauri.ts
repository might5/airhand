// 桌面版：控制台是 Tauri 窗口，控制端服务在同一个进程里（client/src-tauri）。
//
// 会话和网页版一样走 WebSocket（console.ts）：连的是本程序只监听 127.0.0.1 的服务，地址由 `console_url` 命令给出，
// 带着随机令牌（见 src-tauri/src/console.rs）。窗口、语言、我的设备这些还是 Tauri 的命令和事件。
// 剪贴板由 Rust 同步这台电脑的。
import { invoke } from "@tauri-apps/api/core";
import type { ThemePref } from "../theme";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type {
  Backend,
  HostCodes,
  HostCodesSource,
  HostController,
  HostControllersSource,
  PopoutFrames,
  SavedDevice,
  ServerConfig,
  ServerSettings,
  Prefs,
  Settings,
  SettingsSnapshot,
  UpdateStatus,
  Updates,
  WindowFrame,
} from "../api";
import { ConsoleLink } from "../console";
import type { Lang } from "../i18n";
import { OS } from "../os";

/** 把异步注册的监听变成同步返回的取消函数 */
function unlistenLater(p: Promise<UnlistenFn>): () => void {
  return () => void p.then((f) => f());
}

function windowFrame(): WindowFrame {
  const w = getCurrentWindow();
  return {
    startDragging: () => w.startDragging(),
    minimize: () => w.minimize(),
    toggleMaximize: () => w.toggleMaximize(),
    isMaximized: () => w.isMaximized(),
    onResized: (cb) => unlistenLater(w.onResized(() => cb())),
    close: () => w.close(),
    destroy: () => w.destroy(),
    onCloseRequested: (cb) =>
      unlistenLater(
        w.onCloseRequested((e) => {
          if (cb()) return;
          e.preventDefault();
          // 例如在任务栏上关闭最小化的窗口：先把窗口拿出来，用户才看得到询问
          void w.unminimize().then(() => w.setFocus());
        }),
      ),
  };
}

/** 弹出窗口（见 lib/popout.ts、src-tauri/src/popout.rs） */
const popoutFrames: PopoutFrames = {
  setFullscreen: (label, on) => invoke<void>("popout_set_fullscreen", { label, on }),
  isFullscreen: (label) => invoke<boolean>("popout_fullscreen", { label }),
  focus: (label) => invoke<void>("popout_focus", { label }),
  close: (label) => invoke<void>("popout_close", { label }),
};

/** 自动更新（见 src-tauri/src/update/）：状态由 Rust 维护，托盘菜单里的操作也会发 update-changed */
const updates: Updates = {
  status: () => invoke<UpdateStatus>("update_status"),
  onChanged: (cb) => unlistenLater(listen<UpdateStatus>("update-changed", (e) => cb(e.payload))),
  check: () => invoke<void>("update_check"),
  install: () => invoke<void>("update_install"),
  openPage: () => invoke<void>("update_open_page"),
  setChannel: (channel) => invoke<void>("update_set_channel", { channel }),
  setAutoCheck: (on) => invoke<void>("update_set_auto_check", { on }),
};

/** 中转服务器的设置（见 src-tauri/src/config.rs 的 set_server）：保存后本机的被控端和控制台用新的设置重新连接 */
const serverSettings: ServerSettings = {
  get: () => invoke<ServerConfig>("server_config"),
  set: (server, fingerprint) => invoke<ServerConfig>("set_server_config", { server, fingerprint }),
};

/**
 * 设置面板里的开关（见 src-tauri/src/lib.rs 的 settings_get / settings_set）：写进 config.toml，
 * 能马上生效的（锁屏、静音、暂停隔空投送、自动启动、更新通道……）由 Rust 当场应用
 */
const settings: Settings = {
  get: () => invoke<SettingsSnapshot>("settings_get"),
  set: (name, value) => invoke<SettingsSnapshot>("settings_set", { key: name, value }),
  onChanged: (cb) => unlistenLater(listen<SettingsSnapshot>("settings-changed", (e) => cb(e.payload))),
};

/**
 * 控制台自己的本机偏好（见 src-tauri/src/prefs.rs）：桌面版存在 config.toml 旁边的 prefs.json。
 *
 * 必须走这条路：控制台窗口是隐私模式（见 src-tauri/src/lib.rs 的 `.incognito(true)`），localStorage 存不住，
 * 「连接默认」里的帧率改了 60、下次开又是一回事。读的那一头在 lib/prefs.ts（建窗时由 Rust 注入）
 */
const prefs: Prefs = {
  set: (key, value) => invoke<void>("prefs_set", { key, value }),
};

/**
 * 「控制与配对」里的那两个码（见 src-tauri/src/lib.rs 的 host_codes）：控制码连上中转服务器才有、
 * 配对码要等被控端启动，都在 Rust 的运行状态里，变了由 Rust 发 host-codes-changed。
 *
 * 换码也走这边（host_new_code / host_new_pairing）：新码由中转服务器分配、写进 config.toml，
 * 回来还是经 host-codes-changed 到界面上，这里不用自己改值
 */
const hostCodes: HostCodesSource = {
  get: () => invoke<HostCodes>("host_codes"),
  onChanged: (cb) => unlistenLater(listen<HostCodes>("host-codes-changed", (e) => cb(e.payload))),
  newCode: () => invoke<void>("host_new_code"),
  newPairing: () => invoke<void>("host_new_pairing"),
};

/**
 * 设置面板「被控行为」第一排：现在有谁在控制本机（见 src-tauri/src/lib.rs 的 host_controls / host_kick）。
 * 谁连进来了只有被控端知道，变了由 Rust 发 host-controls-changed
 */
const hostControllers: HostControllersSource = {
  get: () => invoke<HostController[]>("host_controls"),
  onChanged: (cb) =>
    unlistenLater(listen<HostController[]>("host-controls-changed", (e) => cb(e.payload))),
  // 不传 sessionId：断开所有（和托盘菜单里那项一样）
  kick: (sessionId) => invoke<void>("host_kick", { sessionId: sessionId ?? null }),
};

class DesktopConsole extends ConsoleLink implements Backend {
  readonly kind = "desktop" as const;
  readonly frame = windowFrame();
  readonly popouts = popoutFrames;
  readonly updates = updates;
  readonly serverSettings = serverSettings;
  readonly settings = settings;
  readonly prefs = prefs;
  readonly hostCodes = hostCodes;
  readonly hostControllers = hostControllers;

  constructor() {
    super(() => invoke<string>("console_url"));
  }

  localClipboardText() {
    return invoke<string>("clipboard_text");
  }

  switchToHost() {
    return invoke<void>("switch_to_host");
  }

  loadDevices() {
    return invoke<SavedDevice[]>("devices_load");
  }

  // 解锁密码不进控制台的 JSON（见 src-tauri 的 `unlock` 命令）
  unlock(sid: number, password: string, submit: boolean) {
    return invoke<void>("unlock", { sid, password, submit });
  }

  unlockStore(hostKey: string, password: string) {
    return invoke<void>("unlock_store", { hostKey, password });
  }

  unlockLoad(hostKey: string) {
    return invoke<string | null>("unlock_load", { hostKey });
  }

  /** 存过没有：只查属性、不取明文，所以不会让钥匙串弹授权框 */
  unlockHas(hostKey: string) {
    return invoke<boolean>("unlock_has", { hostKey });
  }

  unlockForget(hostKey: string) {
    return invoke<void>("unlock_forget", { hostKey });
  }

  saveDevices(devices: SavedDevice[]) {
    return invoke<void>("devices_save", { devices });
  }

  setLanguage(lang: Lang) {
    return invoke<void>("set_language", { lang });
  }

  setTheme(theme: ThemePref) {
    return invoke<void>("set_theme", { theme });
  }

  onLangChanged(cb: (lang: Lang) => void) {
    return unlistenLater(listen<Lang>("lang-changed", (e) => cb(e.payload)));
  }

  // 原生菜单栏（src-tauri/src/menu.rs）：菜单项自己处理得了的（退出、隐藏、全屏）在 Rust 里就地处理，
  // 和界面状态有关的（新标签、关标签、多屏总览、工具栏）转成这个事件
  onMenu(cb: (id: string) => void) {
    return unlistenLater(listen<string>("menu", (e) => cb(e.payload)));
  }

  // 托盘「设置…」开的小窗口被换成整只控制台（见 src-tauri/src/lib.rs 的 open_console）
  onSettingsOnlyChanged(cb: (only: boolean) => void) {
    return unlistenLater(listen<boolean>("settings-only-changed", (e) => cb(e.payload)));
  }

  // 不直接用 setFullscreen：无边框窗口全屏时还要停用拖动边缘改大小（见 src-tauri/src/fullscreen.rs）
  setWindowFullscreen(on: boolean) {
    return invoke<void>("set_fullscreen", { on });
  }

  // 窗口全屏了没有。macOS 的全屏有两种：界面发起的那种是 Rust 自己把窗口铺满屏幕（见
  // src-tauri/src/fullscreen.rs），绿色按钮、菜单进出的是系统全屏空间。两种都由 Rust 推过来
  // （见 src-tauri/src/lib.rs 的 report_fullscreen），进和出两个方向都有。
  // Windows / Linux 的全屏是我们自己 set 的，只有界面会退出，照旧看尺寸变化 + 问一次 isFullscreen
  onWindowFullscreen(cb: (on: boolean) => void) {
    if (OS === "mac") return unlistenLater(listen<boolean>("window-fullscreen", (e) => cb(e.payload)));
    return unlistenLater(
      getCurrentWindow().onResized(async () => {
        if (!(await invoke<boolean>("window_fullscreen"))) cb(false);
      }),
    );
  }
}

export function tauriBackend(): Backend {
  return new DesktopConsole();
}
