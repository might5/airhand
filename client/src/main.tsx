import { isTauri, invoke } from "@tauri-apps/api/core";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { SETTINGS_MENU } from "./lib/menu";
import { store } from "./lib/store";
import "./lib/theme";
import "./styles.css";

// 仅开发模式：方便用 DevTools / 自动化脚本查看会话状态（例如测量音画同步）
if (import.meta.env.DEV) Object.assign(window, { __airhand: { store } });

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

/**
 * 桌面版：控制台窗口在创建时是隐藏的（见 src-tauri/src/lib.rs 的 visible(false)）。
 *
 * macOS 上窗口一出现，最底下那层系统 Liquid Glass 就已经铺满整窗了，而网页还要过一会儿才画出
 * 第一帧——先显示窗口就会"先闪一整片玻璃、再跳出内容"。所以等这里画好首帧再让后端把窗口显示出来。
 *
 * 两帧 rAF：第一帧 React 已经提交 DOM，第二帧样式与合成就绪，这时显示出来不会看到半成品。
 * 但窗口还没 order front，WebKit 的遮挡检测有可能把 rAF 一起挂起——那样就只剩后端的超时兜底，
 * 每次打开都得干等一秒多。所以另起一个定时器当保险：rAF 不走也一定会去请求显示。
 *
 * 「字体就绪」也等一等：文字换成最终字形的那一下同样是一次内容跳变；等不到就照样显示，别拖。
 */
if (isTauri()) {
  const show = () => {
    // 启动底色（index.html 里的 #boot）先撤掉：后端在收到 console_ready 的那一帧才把窗口从
    // alpha 0 拨到 1，露出来必须是最终画面，不能再盖着一层要淡出的底
    document.getElementById("boot")?.remove();
    void invoke("console_ready").catch(() => {});
  };
  const withFonts = () => {
    const fonts = document.fonts;
    if (!fonts) return show();
    // 字体加载卡住时不能陪它卡（最多等 500 毫秒）
    void Promise.race([
      fonts.ready.catch(() => undefined),
      new Promise((r) => setTimeout(r, 500)),
    ]).then(show);
  };
  // 托盘菜单的「设置…」：窗口是点它才打开的，那一刻界面还没挂上监听，事件发过来会丢，
  // 后端先把这件事记下，这里取一次（取完就清，见 src-tauri/src/lib.rs 的 take_pending_settings）。
  // "settings-only" = 这一次的窗口只是用来改设置的（不画标签栏和连接页，关掉面板就关窗）。
  // 这只是兜底：建窗时后端已经把「这是设置窗口」注入成 window.__AIRHAND_SETTINGS_ONLY__，
  // store 初始化就按它摆好了第一帧（见 lib/store.ts 的 BOOT_SETTINGS_ONLY）。
  // 真要走到这里，说明后端那会儿没读到标记（例如窗口早就开着、这次是重新点托盘），
  // 那就直接同步把面板打开 —— 不要再绕着 settingsSignal 转一手，那条路只在组件挂载之后才认账。
  void invoke<"console" | "settings-only" | null>("take_pending_settings")
    .then((pending) => {
      if (!pending) return;
      if (pending === "settings-only") store.setSettingsOnly(true);
      store.setOpenMenu(SETTINGS_MENU);
    })
    .catch(() => {})
    .then(() => {
      requestAnimationFrame(() => requestAnimationFrame(withFonts));
      setTimeout(withFonts, 300);
    });
}
