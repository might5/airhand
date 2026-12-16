// 设置面板「控制与配对」里的那两个码：控制码、配对码。
//
// 它们不归控制台管：控制码要连上中转服务器才有，配对码要等被控端启动，
// 真正的值在 Rust 的运行状态里（status::HostCodes）。所以这里不自己算、也不缓存第二份：
// 面板打开时问一次 Rust，之后跟着它发来的 "host-codes-changed" 走
// （见 src-tauri/src/lib.rs 的 host_codes）——换了控制码、配对码变了，面板上的码就跟着变。
//
// 只有桌面版有这份状态：网页版控制台所在的那台电脑没有本机被控端，api.hostCodes 是 undefined，
// 这里一直是 null，界面据此不显示这两个码。
import { useEffect, useState } from "react";
import { api, type HostCodes } from "./api";

/** 本机现在的那些码；还没读到时是 null（面板里显示"正在读取"） */
export function useHostCodes(): HostCodes | null {
  const [codes, setCodes] = useState<HostCodes | null>(null);
  useEffect(() => {
    const h = api.hostCodes;
    if (!h) return;
    let live = true;
    h.get().then(
      (c) => {
        if (live) setCodes(c);
      },
      // 读不到就先空着：面板上显示"还没连上"，下一次事件来了会补上
      () => {},
    );
    const off = h.onChanged((c) => setCodes(c));
    return () => {
      live = false;
      off();
    };
  }, []);
  return codes;
}

/** 换一个控制码（配对码也换一个，配对过的控制端全部忘掉）。被控端没在跑时 reject，界面据此提示 */
export function newCode(): Promise<void> {
  const h = api.hostCodes;
  // 网页版没有本机被控端：这两个码压根不显示，按一下也不该发生
  if (!h) return Promise.resolve();
  return h.newCode();
}

/** 换一个配对码（暂停了的配对随之恢复，配对过的控制端不受影响）。被控端没在跑时 reject */
export function newPairing(): Promise<void> {
  const h = api.hostCodes;
  if (!h) return Promise.resolve();
  return h.newPairing();
}
