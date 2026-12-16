// 设置面板的「宿主」：常驻在 App 顶层（不管有没有标签、是不是全屏、是不是专注模式），
// 负责三件在这一层才能做好的事：
//
// 1. **全屏 / 专注模式下也能打开**：标题栏这时候不渲染，齿轮按钮跟着不见了，
//    Cmd+, 和原生菜单「设置…」就没有人接。所以把「打开」的开关放到这里，一直挂在 App 上。
// 2. **互斥**：开关仍然是 store 的 openMenu（全应用一份），和服务器详情、会话工具栏那排菜单共用。
// 3. **打开期间不把键鼠转给远程画面**：SessionView 的 canvas 用 openMenu 判断（见 SessionView 的 CanvasHost），
//    所以在这里打开就等于停下了远程输入；关掉之后再 focusActive() 把键盘还给远程画面。
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { api } from "../lib/api";
import { SETTINGS_MENU, settingsOpen, useMenu } from "../lib/menu";
import { useSettingsSync } from "../lib/settings";
import { store, useStore } from "../lib/store";
import { SettingsPanel } from "./SettingsPanel";

/** 关掉面板的动画时长（见 styles.css 的 .settings-panel.closing），到点才真的卸载 */
const CLOSE_MS = 90;

export function SettingsHost() {
  const open = useStore(settingsOpen);
  const { close } = useMenu(SETTINGS_MENU);
  // 这只是托盘「设置…」开出来改设置的小窗口：面板就是窗口的全部内容，关掉面板就等于关掉窗口
  //（见 src-tauri/src/lib.rs 的 open_settings）
  const settingsOnly = useStore((s) => s.settingsOnly);
  /** 面板是不是还挂在 DOM 里（关闭动画播完才摘） */
  const [mounted, setMounted] = useState(open);

  // 设置值：挂上就拉一次，之后跟着 Rust 的 "settings-changed" 走（托盘里改的也同步过来）
  useSettingsSync();

  // 原生菜单的「设置…」和 Cmd+,：Rust 把菜单事件转成 settingsSignal，这里消费。
  // 已经打开着就不动它，别变成「按一下开、再按一下关」
  const signal = useStore((s) => s.settingsSignal);
  const seen = useRef(signal);
  useEffect(() => {
    if (signal === seen.current) return;
    seen.current = signal;
    store.setOpenMenu(SETTINGS_MENU);
  }, [signal]);

  // 关闭：先播 90ms 的反向动画，再卸载
  useEffect(() => {
    if (open) {
      setMounted(true);
      return;
    }
    if (!mounted) return;
    const timer = window.setTimeout(() => setMounted(false), CLOSE_MS);
    return () => clearTimeout(timer);
  }, [open, mounted]);

  if (!mounted) return null;
  // 「只改设置」的窗口里关掉面板 = 这次想干的活干完了：直接关窗，别留一只空壳等用户再点一次关闭
  const onClose = () => {
    close();
    if (settingsOnly) void api.frame?.destroy();
  };
  return createPortal(
    <SettingsPanel closing={!open} onClose={onClose} inWindow={settingsOnly} />,
    document.body,
  );
}
