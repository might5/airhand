// 触摸屏才用得上的东西（鼠标菜单里的触摸方式、发送快捷键菜单里的软键盘）什么时候出现。
//
// 不看 `navigator.maxTouchPoints`：桌面端也常常大于 0（带触屏的笔记本、某些 WebView 恒报非零），
// 用鼠标键盘的人就会一直看到碰不上的选项。真用手指点过才算数：本次会话里摸过一次，
// 就一直当作触摸屏（不因为静默一会儿就收起，免得要找的选项忽隐忽现）；从来没摸过就不出现。
// 换页、重开窗口重新判断。
import { useSyncExternalStore } from "react";

/** 本次会话里有没有用手指点过屏幕 */
let touched = false;
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

function visible(): boolean {
  return touched;
}

function mark(): void {
  if (touched) return;
  touched = true;
  notify();
}

function onPointer(event: PointerEvent): void {
  // 鼠标是 "mouse"，触控笔是 "pen"：后者有 hover、和鼠标一样用，不算触摸屏
  if (event.pointerType === "touch") mark();
}

if (typeof window !== "undefined") {
  // 捕获阶段：按钮自己的处理（阻止冒泡、preventDefault）不影响判断
  window.addEventListener("pointerdown", onPointer, true);
  // 老 WebView 没有 Pointer Events 时兜底
  window.addEventListener("touchstart", mark, true);
}

function subscribe(onChange: () => void): () => void {
  listeners.add(onChange);
  return () => {
    listeners.delete(onChange);
  };
}

/** 本次会话里有触控操作就一直为 true：触摸方式、软键盘这些选项据此显示 */
export function useTouchable(): boolean {
  return useSyncExternalStore(subscribe, visible, () => false);
}
