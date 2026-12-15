// 设置面板「被控行为」第一排：现在有谁在控制本机。
//
// 谁连进来了只有被控端知道（端到端握手确认过的计算机名、安全码都在会话里），
// 真正的名单在 Rust 的运行状态里（status::Controlling）。所以这里不自己算、也不缓存第二份：
// 面板打开时问一次 Rust，之后跟着它发来的 "host-controllers-changed" 走
// （见 src-tauri/src/lib.rs 的 host_controls / host_kick）——有人连进来、自己断开、被踢掉，
// 这一行就跟着变。
//
// 只有桌面版有这份状态：网页版控制台所在的那台电脑没有本机被控端，api.hostControllers 是 undefined，
// 这里一直是 null，界面据此不显示这一行。
import { useEffect, useState } from "react";
import { api, type HostController } from "./api";

/** 正在控制本机的控制端；还没读到（网页版、读失败）时是 null */
export function useHostControllers(): HostController[] | null {
  const [list, setList] = useState<HostController[] | null>(null);
  useEffect(() => {
    const h = api.hostControllers;
    if (!h) return;
    let live = true;
    h.get().then(
      (c) => {
        if (live) setList(c);
      },
      // 读不到就先空着：下一次事件来了会补上
      () => {},
    );
    const off = h.onChanged((c) => setList(c));
    return () => {
      live = false;
      off();
    };
  }, []);
  return list;
}

/** 断开一个（`sessionId`）或者全部（不传）。被控端没在跑时什么也不会发生 */
export function kickController(sessionId?: number): Promise<void> {
  const h = api.hostControllers;
  if (!h) return Promise.resolve();
  return h.kick(sessionId);
}
