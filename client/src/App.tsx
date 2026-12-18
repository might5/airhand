import { useEffect, useRef } from "react";
import { ConfirmDialog } from "./components/ConfirmDialog";
import { ConnectView } from "./components/ConnectView";
import { GridView } from "./components/GridView";
import { Popouts } from "./components/PopoutView";
import { SessionView } from "./components/SessionView";
import { SettingsHost } from "./components/SettingsHost";
import { TitleBar } from "./components/TitleBar";
import { WebUnsupported, webUnsupported } from "./components/WebUnsupported";
import { allowClose, applyFullscreen, closeTab, loadDevices, reopenLast } from "./lib/actions";
import { api } from "./lib/api";
import { supportedDecoders } from "./lib/codec";
import { installDismissKey } from "./lib/dismiss";
import { setLang, useLang } from "./lib/i18n";
import { mod } from "./lib/keys";
import { markPlatform } from "./lib/platform";
import { store, useStore } from "./lib/store";

markPlatform();

export function App() {
  // 语言切换时整个界面重新渲染
  useLang();
  // 网页版：不是安全页面（HTTPS / localhost）或浏览器太旧，没有视频解码可用
  const unsupported = webUnsupported();
  return (
    <>
      {unsupported ? <WebUnsupported reason={unsupported} /> : <Console />}
    </>
  );
}

/**
 * 标签页的快捷键（桌面版；网页版里浏览器自己要用这些键）。
 * macOS 上是 Command，其它平台是 Ctrl（见 lib/keys.ts）。
 * 正在看一台连着的电脑时一律不处理：键盘归对方（远程画面有焦点时按键根本到不了这里）。
 */
function shortcut(e: KeyboardEvent): boolean {
  if (api.kind !== "desktop" || !mod(e) || e.altKey) return false;
  const st = store.get();
  if (st.confirm || st.sessions.find((s) => s.id === st.view)?.state === "live") return false;
  const key = e.key.toLowerCase();
  if (e.key === "Tab" || e.key === "PageDown" || e.key === "PageUp") {
    store.cycle(e.shiftKey || e.key === "PageUp" ? -1 : 1);
  } else if (key === "t") {
    if (e.shiftKey) reopenLast();
    else store.newTab();
  } else if (key === "w" && !e.shiftKey) {
    closeTab(st.view);
  } else if (/^Digit[1-9]$/.test(e.code) && !e.shiftKey) {
    store.selectTab(Number(e.code.slice(5)));
  } else {
    return false;
  }
  return true;
}

/**
 * 原生菜单栏（macOS 的「文件 / 显示 / 窗口」、Windows 的窗口菜单）点了哪一项，
 * 见 src-tauri/src/menu.rs。菜单项自己处理得了的（退出、隐藏、最小化、全屏）不进这里。
 * 返回 false 表示这一项此刻没有可执行的对象（例如没有会话时点「关闭标签」）。
 */
function menuAction(id: string): boolean {
  const st = store.get();
  switch (id) {
    case "new_connection":
      store.newTab();
      return true;
    case "close_tab":
      if (st.view === "new" && !st.draft) return false;
      closeTab(st.view);
      return true;
    case "reopen_tab":
      reopenLast();
      return true;
    case "overview":
      if (st.sessions.length === 0) return false;
      store.setView("grid");
      return true;
    case "next_tab":
      store.cycle(1);
      return true;
    case "prev_tab":
      store.cycle(-1);
      return true;
    case "toggle_bar":
      store.setBarShown(!st.barShown);
      return true;
    case "toggle_immersive": {
      if (!st.sessions.some((s) => s.id === st.view)) return false;
      const on = !st.immersive;
      store.setImmersive(on);
      void applyFullscreen(on);
      return true;
    }
    case "settings":
      store.askSettings();
      return true;
    default:
      return false;
  }
}

function Console() {
  const view = useStore((s) => s.view);
  const sessions = useStore((s) => s.sessions);
  const immersive = useStore((s) => s.immersive);
  const chrome = useStore((s) => s.chrome);
  // 这只是托盘「设置…」开出来改设置的小窗口（见 src-tauri/src/lib.rs 的 open_settings）
  const settingsOnly = useStore((s) => s.settingsOnly);

  useEffect(() => {
    const unLang = api.onLangChanged(setLang);
    void api.appInfo().then((info) => {
      store.setApp(info);
      setLang(info.lang);
    });
    void api.serverStatus().then(store.setServer);
    // 自动更新（桌面版）：设置里显示，找到新版本时齿轮上有个小点
    const unUpdate = api.updates?.onChanged(store.setUpdate);
    void api.updates?.status().then(store.setUpdate);
    void loadDevices();
    void supportedDecoders().then(store.setDecoders);
    const unStatus = api.onServerStatus(store.setServer);
    const unOnline = api.onHostOnline(store.hostOnline);
    // 原生菜单栏点了哪一项（见 src-tauri/src/menu.rs）
    const unMenu = api.onMenu(menuAction);
    // 托盘「打开控制台」把这只「只改设置」的小窗口换成了整只控制台：收起设置面板，露出标签栏和连接页
    const unSettingsOnly = api.onSettingsOnlyChanged((only) => {
      store.setSettingsOnly(only);
      if (!only) store.setOpenMenu(null);
    });
    // Esc / 返回键的唯一入口：只关最上面那一层（见 lib/dismiss.ts）
    const unDismiss = installDismissKey();
    // 关闭窗口（标题栏的关闭按钮、任务栏、Alt+F4、macOS 的红灯）：有会话时先确认
    const unClose = api.frame?.onCloseRequested(allowClose);
    const onKey = (e: KeyboardEvent) => {
      // 屏蔽 WebView 自带的刷新/查找/打印等快捷键，避免误触
      if (e.key === "F5" || ((e.ctrlKey || e.metaKey) && ["r", "p", "f", "g", "j", "u"].includes(e.key.toLowerCase()))) {
        e.preventDefault();
      } else if (shortcut(e)) {
        e.preventDefault();
      }
    };
    window.addEventListener("keydown", onKey);
    const noMenu = (e: MouseEvent) => {
      if (!(e.target instanceof HTMLInputElement)) e.preventDefault();
    };
    window.addEventListener("contextmenu", noMenu);
    // 网页版：关闭或刷新标签页会断开所有会话，先让浏览器确认一下
    const confirmLeave = (e: BeforeUnloadEvent) => {
      if (api.kind === "web" && store.get().sessions.length > 0) e.preventDefault();
    };
    window.addEventListener("beforeunload", confirmLeave);
    // 全屏被系统退出（长按 Esc、系统快捷键……）时同步状态
    const exitImmersive = () => {
      if (store.get().immersive) store.setImmersive(false);
    };
    const onFullscreenChange = () => {
      if (!document.fullscreenElement) exitImmersive();
    };
    document.addEventListener("fullscreenchange", onFullscreenChange);
    // 原生全屏进出的唯一入口：界面自己发起的那种由 Rust 在铺满窗口之后推过来，点绿色按钮、菜单里的
    // 「进入全屏幕」（系统全屏空间）由窗口尺寸变化推过来，值没变就不推，所以进出两个方向都只认这一条
    const unWinFs = api.onWindowFullscreen((on) => {
      // 进全屏：界面跟着换成全屏的样子（藏起标签栏和标题栏、工具栏悬浮在顶端）。
      // 退出：只把状态收回来，窗口由 Rust / 系统放回原来的位置大小
      if (on) {
        if (!store.get().immersive) store.setImmersive(true);
      } else {
        exitImmersive();
      }
    });
    return () => {
      unStatus();
      unOnline();
      unMenu();
      unSettingsOnly();
      unDismiss();
      unLang();
      unUpdate?.();
      unClose?.();
      unWinFs();
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("contextmenu", noMenu);
      window.removeEventListener("beforeunload", confirmLeave);
      document.removeEventListener("fullscreenchange", onFullscreenChange);
    };
  }, []);

  // 退出沉浸模式（包括关掉了全屏中的会话、切到了别的页面）时，窗口也退出全屏
  const wasImmersive = useRef(immersive);
  useEffect(() => {
    if (wasImmersive.current && !immersive) void applyFullscreen(false);
    wasImmersive.current = immersive;
  }, [immersive]);

  const active = sessions.find((s) => s.id === view);
  // 专注模式：有会话时把标签栏也收起来（没会话的话还得靠标签栏切换，不能收）
  const compact = chrome === "compact" && !!active;

  return (
    <div
      className={`app ${immersive ? "immersive" : ""} ${compact ? "compact" : ""} ${
        settingsOnly ? "settings-only" : ""
      }`}
    >
      {/* 只改设置的小窗口（见 src-tauri/src/lib.rs 的 open_settings）：只画一块设置面板，
          连标签栏和连接页都不要——用户点的是「设置…」，不该被一整只控制台挡在前面 */}
      {settingsOnly ? null : (
        <>
          {!immersive && !compact && <TitleBar />}
          <main className="main">
            {view === "grid" && sessions.length > 0 ? (
              <GridView />
            ) : active ? (
              <SessionView key={active.id} s={active} />
            ) : (
              <ConnectView />
            )}
          </main>
          <ConfirmDialog />
        </>
      )}
      {/* 设置面板：常驻挂在这里（而不是挂在齿轮按钮下面），全屏 / 专注模式下标题栏不渲染，
          按 Cmd+, 或原生菜单里的「设置…」也能打开；面板自己用 portal 贴到 body 上、居中浮出 */}
      <SettingsHost />
      {/* 放在单独窗口里的显示器：界面渲染到那些窗口里（portal） */}
      <Popouts />
    </div>
  );
}
