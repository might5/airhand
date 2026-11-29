import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";

/** 触摸方式、软键盘这些选项的显隐（lib/touchable.ts）：假的 window */
function harness() {
  const source = fs.readFileSync(new URL("../src/lib/touchable.ts", import.meta.url), "utf8")
    .replace(/^import[\s\S]*?from "[^"]+";\r?\n/gm, "");
  const js = stripTypeScriptTypes(source).replace(/\bexport\s+/g, "")
    + "\nglobalThis.__useTouchable = useTouchable;";

  const handlers = new Map<string, (event: any) => void>();

  const sandbox: any = {
    window: { addEventListener: (type: string, fn: (event: any) => void) => { handlers.set(type, fn); } },
    // 只读快照，不订阅：这里的断言都直接问当前值
    useSyncExternalStore: (_subscribe: unknown, getSnapshot: () => boolean) => getSnapshot(),
  };
  vm.runInNewContext(js, sandbox);

  return {
    visible: () => sandbox.__useTouchable() as boolean,
    pointer: (pointerType: string) => handlers.get("pointerdown")!({ pointerType }),
    touchStart: () => handlers.get("touchstart")!({}),
  };
}

test("没摸过屏幕：鼠标菜单里没有触摸方式，键盘菜单里没有软键盘", () => {
  const { visible } = harness();
  assert.equal(visible(), false);
});

test("鼠标和触控笔不算触控操作，触摸方式、软键盘不出现", () => {
  const { pointer, visible } = harness();
  pointer("mouse");
  pointer("pen");
  assert.equal(visible(), false);
});

test("手指点过一次之后，本次会话里一直都有（不会因为静默而收起）", () => {
  const { pointer, visible } = harness();
  pointer("touch");
  assert.equal(visible(), true);
  pointer("touch");
  assert.equal(visible(), true);
});

test("老 WebView 没有 Pointer Events：touchstart 也算触控操作", () => {
  const { touchStart, visible } = harness();
  touchStart();
  assert.equal(visible(), true);
});
