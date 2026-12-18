// 本机（控制台所在的电脑）是什么系统。
//
// 单独一个文件、谁都不引：`lib/backend/tauri.ts` 要按系统选全屏事件的拿法，而它是 `lib/api.ts`
// 一开头就建的，platform.ts 又反过来引 api —— 放进 platform.ts 就成了循环。
export type Os = "mac" | "win" | "linux";

const ua = typeof navigator === "undefined" ? "" : navigator.platform || navigator.userAgent;

export const OS: Os = /Mac/.test(ua) ? "mac" : /Win/.test(ua) ? "win" : "linux";
