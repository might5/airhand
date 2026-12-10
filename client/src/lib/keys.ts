// 快捷键的按键和显示文案按平台分开：macOS 上是 Command，Windows / Linux 上是 Ctrl。
//
// 以前控制台的标签快捷键写死了 Ctrl（见 App.tsx 的 shortcut），macOS 上只能按 Ctrl+Tab 这种
// 谁都不会去按的组合，而 Command+W 这类系统习惯直接落空。现在按下表判断、按平台显示。
//
// macOS 的窗口 / 菜单动作（Command+Q、Command+M、Command+H、Command+,）交给原生菜单
// （见 src-tauri/src/menu.rs），这里只管控制台自己的快捷键。

import { OS, type Os } from "./platform";

/** 主修饰键：macOS 是 Command，其它是 Ctrl */
export const MOD: "meta" | "ctrl" = OS === "mac" ? "meta" : "ctrl";

/** 这个按键事件的主修饰键是否按下了（另一个平台的修饰键按了不算，避免误触） */
export function mod(e: { ctrlKey: boolean; metaKey: boolean; altKey: boolean }): boolean {
  return MOD === "meta" ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
}

/** Command（macOS）/ Ctrl（其它）在界面上怎么写 */
export const MOD_KEY = OS === "mac" ? "⌘" : "Ctrl";

/** 组合键的显示文案：keys("mod", "shift", "t") → macOS「⇧⌘T」、其它「Ctrl+Shift+T」 */
export function keys(...parts: string[]): string {
  if (OS === "mac") {
    return parts
      .map((p) => {
        switch (p.toLowerCase()) {
          case "mod":
            return "⌘";
          case "shift":
            return "⇧";
          case "alt":
            return "⌥";
          case "ctrl":
            return "⌃";
          case "tab":
            return "⇥";
          default:
            return p.toUpperCase();
        }
      })
      .join("");
  }
  return parts
    .map((p) => {
      const l = p.toLowerCase();
      if (l === "mod") return "Ctrl";
      if (l === "shift") return "Shift";
      if (l === "alt") return "Alt";
      if (l === "ctrl") return "Ctrl";
      return p.toUpperCase();
    })
    .join("+");
}

/**
 * 快捷键里用到的那几个键是否和当前焦点冲突：macOS 上 Ctrl+Tab 之类留给系统，
 * 这里只回答「该不该处理」。
 */
export function ownsShortcut(e: KeyboardEvent): boolean {
  // 远程画面有焦点时按键归对方（和 App.tsx 里原来的判断一致，见 shortcut）
  return OS === "mac" ? !e.ctrlKey : !e.metaKey;
}

export type { Os };
