import * as nodeModule from "node:module";
import { transformSync } from "rolldown/experimental";

/**
 * 去掉源码里的 TS 类型，方便丢进 vm 沙箱里跑。
 *
 * 首选 node:module 的 stripTypeScriptTypes（node >= 22.13）。本机 node 22.12.0
 * 还没有这个导出，退回用 vite 依赖里的 rolldown（oxc）做同样的转换。
 * 注意：本文件不参与 tsc --noEmit（tsconfig 只收 src 和 tests/protocol-contract.ts）。
 */
const nativeStrip = (
  nodeModule as { stripTypeScriptTypes?: (code: string, options?: { mode?: "strip" | "transform" }) => string }
).stripTypeScriptTypes;

export const stripTypes = (source: string): string => {
  if (nativeStrip) return nativeStrip(source);
  const out = transformSync("module.ts", source, { lang: "ts", sourcemap: false });
  return String(out.code);
};
