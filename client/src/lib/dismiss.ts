// 「退出当前层」的唯一入口。
//
// 桌面版：Esc；Android：返回键 / 返回手势；iOS：下划与关闭按钮。三端各有一个这样的栈，
// 语义完全一样，只是触发源不同（桌面见 installDismissKey，Android 见 DismissStack.kt，
// iOS 见 DismissStack.swift）。为什么要有它：以前每个弹出层各自 window.addEventListener("keydown")，
// 一次 Esc 能同时关掉两层（例如专注模式的工具栏和它上面的画质面板），而且层与层谁在上只能靠
// 监听器的注册顺序猜。现在只有一个监听器，按键只交给栈顶那一层。
//
// 栈的两条规矩：
// * 先关「层更浅」的：对话框盖在面板上，面板盖在工具栏上（level 大的在上）；
// * 同一层里后登记的在上（画质面板盖在主菜单上）。
// close() 返回 false 表示不用它管（例如这一层此刻正在忙），接着交给下一层。

import { useEffect, useRef } from "react";

/** 浮层深浅：数字大的先关。别自己编数字，从这里挑。从上面一层的视角排：
 *  对话框 > 弹出层 > 面板 > 工具栏 / 浮条 > 沉浸与全屏 > 提示 */
export const DismissLevel = {
  /** 只提示、不拦按键（toast） */
  toast: 0,
  /** 全屏 / 沉浸模式：所有面板都关了之后才轮到它 */
  immersive: 10,
  /** 浮在画面上的工具栏、收纳区（弹出层盖在它们上面，所以比弹出层先关） */
  bar: 20,
  /** 占一块地方的面板：设置里的分类、搜索 */
  panel: 30,
  /** 弹出层：主菜单、画质面板、服务器面板、下拉 */
  popover: 40,
  /** 对话框：关闭确认、解锁 —— 最上面，先关它 */
  dialog: 50,
} as const;

export type DismissLevelValue = (typeof DismissLevel)[keyof typeof DismissLevel];

interface Layer {
  id: string;
  level: number;
  close: () => boolean | void;
  /** 后登记的在上面 */
  seq: number;
}

let seq = 0;
const stack: Layer[] = [];
/** 触发源（Esc / 返回键）在真正关层之前：有的层要在关的一刻做点别的（例如把键盘还给远程画面） */
const listeners = new Set<(id: string) => void>();

/** 登记一层。返回注销函数（在 effect 的清理里调用） */
export function pushDismiss(id: string, level: number, close: () => boolean | void): () => void {
  const layer: Layer = { id, level, close, seq: ++seq };
  // 同一个 id 重复登记时顶掉旧的（热更新、依赖变化时不会留下两层）
  const old = stack.findIndex((l) => l.id === id);
  if (old >= 0) stack.splice(old, 1);
  stack.push(layer);
  return () => {
    const i = stack.findIndex((l) => l === layer);
    if (i >= 0) stack.splice(i, 1);
  };
}

/**
 * 从外面关掉某一层：点了「解锁」这类要让开当前面板的动作时用（弹窗要露出来）。
 * 层自己会判断能不能关（close 返回 false 时什么都不做）。
 */
export function closeDismiss(id: string): void {
  stack.find((l) => l.id === id)?.close();
}

/** 栈里有没有东西（没有的话 Esc 照旧发给远程电脑） */
export function hasDismissable(): boolean {
  return stack.length > 0;
}

/** 当前最上面那一层的 id（测试与调试用） */
export function topDismissId(): string | null {
  const cur = current();
  return cur ? cur.id : null;
}

/** 栈里最上面那一层（level 大的优先，同 level 后登记的优先） */
function current(): Layer | undefined {
  let best: Layer | undefined;
  for (const l of stack) {
    if (!best || l.level > best.level || (l.level === best.level && l.seq > best.seq)) best = l;
  }
  return best;
}

/**
 * 关掉最上面那一层。返回 true 表示有人处理了（调用方要 preventDefault）。
 * close() 说 false 的那层留在栈里，继续问下一层。
 */
export function dismissTop(): boolean {
  // 从最上面往下问：谁先应就关谁，一关就停（一次按键只关一层）
  for (const l of ordered()) {
    for (const fn of listeners) fn(l.id);
    if (l.close() === false) continue;
    const i = stack.indexOf(l);
    if (i >= 0) stack.splice(i, 1);
    return true;
  }
  return false;
}

/** 从最上层到最下层排好的副本（level 大的在前，同 level 后登记的在前） */
function ordered(): Layer[] {
  return [...stack].sort((a, b) => b.level - a.level || b.seq - a.seq);
}

/** 某一层被关掉之前通知（把键盘还给远程画面这类收尾） */
export function onBeforeDismiss(fn: (id: string) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/**
 * 键盘上「退出当前层」的那个键：桌面版是 Esc。
 * 只在栈里有东西时拦下按键；栈空时照旧（远程画面里的 Esc 要发给对方）。
 * 返回撤掉监听的函数。
 */
export function installDismissKey(): () => void {
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || e.defaultPrevented) return;
    // 输入法组字时的 Esc 是取消组字，不算退出
    if (e.isComposing) return;
    if (!hasDismissable()) return;
    // 拖动窗口时的 Esc、图标选择器的 Esc 等由浏览器 / 系统自己处理的，不抢
    if (dismissTop()) e.preventDefault();
  };
  window.addEventListener("keydown", onKey);
  return () => window.removeEventListener("keydown", onKey);
}

/**
 * 组件里用：active 为真时把这一层放进栈，变假或卸载时拿出来。
 * close 用 ref 存：每次渲染换新函数也不用重新登记（登记顺序就是层级顺序）。
 */
export function useDismiss(id: string, active: boolean, level: number, close: () => boolean | void) {
  const fn = useRef(close);
  fn.current = close;
  useEffect(() => {
    if (!active) return;
    return pushDismiss(id, level, () => fn.current());
  }, [id, active, level]);
}
