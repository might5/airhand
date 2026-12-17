// 控制台自己的本机偏好：「连接默认」那一份、界面细节的开关、最近连的地址……都是"这台电脑上、和对方无关"的选择。
//
// 为什么要多这一层，而不是直接 localStorage：控制台窗口是隐私模式建的（见 src-tauri 的 `.incognito(true)`），
// macOS 的 WKWebView、Windows 的 WebView2 隐私模式都不保存网页数据——localStorage 跟着窗口一起没。用户把
// 「连接默认」的帧率改成 60，关掉控制台再打开又变回 120，就是这么来的。
//
// 桌面版把同一批键值存到 config.toml 旁边的小 JSON 文件里（见 src-tauri/src/prefs.rs）：
// * 读：建窗时后端把它随初始化脚本注入 `window.__AIRHAND_PREFS__`，这里同步查——首帧之前就有值，不用等异步；
// * 写：`api.prefs.set` 写盘，界面不等它（照旧同步更新，存不下也只是这次有效，和原来的 localStorage 一个口径）。
//
// 网页版没有这条通道（`api.prefs` 是 undefined），还是走 localStorage：浏览器里本来就存得住。
import { api } from "./api";

/** 建窗时注入的那一份（键和存进去的字符串一一对应，见 prefs.rs 的 `all`） */
const boot: Record<string, string> = (globalThis as { __AIRHAND_PREFS__?: Record<string, string> }).__AIRHAND_PREFS__ ?? {};

/** 读一项本机偏好：没存过是 null */
export function readPref(key: string): string | null {
  if (Object.prototype.hasOwnProperty.call(boot, key)) return boot[key];
  // 桌面版首装（prefs.json 里还没这一项）、或网页版：看 localStorage。
  // 桌面版隐私模式下它只活这一次，但值本身是对的（比如同一个窗口里先写过一次）
  try {
    return globalThis.localStorage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

/** 改一项本机偏好（`null` = 删掉这一项，回到默认值）：桌面版写盘，网页版写 localStorage */
export function writePref(key: string, value: string | null) {
  // 这次先记在内存里：同一个窗口里再读到的就是刚写的（不必等写盘回来）
  if (value === null) delete boot[key];
  else boot[key] = value;
  if (api.prefs) {
    void api.prefs.set(key, value).catch(() => {
      // 写不进去（磁盘满、目录不可写）：只在这次有效，和原来的 localStorage 一样不打断用户
    });
    return;
  }
  try {
    if (value === null) globalThis.localStorage?.removeItem(key);
    else globalThis.localStorage?.setItem(key, value);
  } catch {
    // 存不了（浏览器禁用了存储）：只在这次有效
  }
}
