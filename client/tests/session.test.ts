import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import vm from "node:vm";
import { stripTypes } from "./strip.ts";
import { ConnectionAttempt } from "../src/lib/connection-attempt.ts";
import { renderPlan } from "../src/lib/enhance.ts";
import { fitSize, stricter, viewMaxShort } from "../src/lib/fit.ts";
import * as media from "../src/lib/media.ts";
import { hitTest, layoutTiles, placeDisplays } from "../src/lib/screens.ts";
import { RemoteInput } from "../src/lib/input.ts";
import { resolveTouchStyle } from "../src/lib/touch.ts";

/** 沙箱里建的对象原型不同，按 JSON 比较 */
const plain = (v: unknown) => JSON.parse(JSON.stringify(v));

/** 假的 canvas：记下样式，位置从样式里读（设备像素比例是 1） */
function fakeCanvas() {
  const style: any = {};
  const px = (v: string | undefined) => parseFloat(v ?? "0") || 0;
  return {
    style,
    removed: false,
    remove() { this.removed = true; },
    getBoundingClientRect: () => ({ left: px(style.left), top: px(style.top), width: px(style.width), height: px(style.height) }),
  };
}

/** 假的弹出窗口（见 popout.ts）：显示区域固定，关掉时和真的一样调用 onClosed */
function fakePopout(w: number, h: number) {
  const p: any = {
    screen: { style: {}, addEventListener() {}, focus() {}, getBoundingClientRect: () => ({ left: 0, top: 0 }) },
    viewport: { w, h }, dpr: 1, closed: false, onClosed: null, onResize: null, onChange: null,
    focus() {},
    close() {
      if (p.closed) return;
      p.closed = true;
      p.onClosed?.();
    },
  };
  return p;
}

// Load the actual session class with browser/backend dependencies replaced by
// small fakes. This tests delivery ordering without a WebView or network.
function sessionHarness(connect?: (code: string, resume: any, opts: any) => Promise<any>, opts?: { clock?: boolean }) {
  const source = fs.readFileSync(new URL("../src/lib/session.ts", import.meta.url), "utf8")
    .replace(/^import[\s\S]*?from "[^"]+";\r?\n/gm, "");
  const js = stripTypes(source).replace(/\bexport\s+/g, "") + "\nglobalThis.RemoteSession = RemoteSession;";
  let sink: any;
  let resolve: (value: any) => void = () => {};
  const calls: any[] = [];
  const timers: (() => void)[] = [];
  // 每个定时器排的延时（毫秒）：过场要亮多久这类"时长"断言靠它（见 Windows 换尺寸那一条）
  const delays: number[] = [];
  const storeState: any = { enhance: "off", decoders: ["h264"] };
  // 可控时钟（只给要断言"过场亮多久 / 等多久"的用例用，见 `opts.clock`）：默认还是真时间
  let nowMs = 1_000_000;
  const advance = (ms: number) => { nowMs += ms; };
  const FakeDate = class extends Date { static now() { return nowMs; } };
  const sandbox: any = {
    ...(opts?.clock ? { Date: FakeDate } : {}),
    console, performance, clearTimeout, setTimeout, queueMicrotask, ConnectionAttempt,
    fitSize, stricter, viewMaxShort, renderPlan, media, hitTest, layoutTiles, placeDisplays, RemoteInput, resolveTouchStyle, devicePixelRatio: 1,
    codecUsable: () => true, bestCodec: () => "h264",
    // 「连接默认」（lib/conn-defaults.ts）：沙箱没有 localStorage，按 DEFAULT_CONN 来
    loadConnDefaults: () => ({ audio: true, mic: false, avSync: false, avBufferMs: 120, privacy: false, preset: "balanced", route: "auto" }),
    store: { get: () => storeState },
    toProblem: (e: any) => e,
    api: {
      connect: (c: any, o: any, _view: any, onEvent: any) => {
        sink = onEvent;
        return connect ? connect(c, o.resume, o) : new Promise(res => { resolve = res; });
      },
      command: async (c: any) => {
        calls.push(
          c.cmd === "settings" ? [c.cmd, c.sid, c.settings]
          : c.cmd === "mic" ? [c.cmd, c.sid, c.enabled]
          : c.cmd === "privacy" ? [c.cmd, c.sid, c.on]
          : c.cmd === "view" ? [c.cmd, c.sid, plain(c.streams)]
          : c.cmd === "adaptive" ? [c.cmd, c.sid, c.on]
          : [c.cmd, c.sid],
        );
      },
    },
    // 延时发送用的定时器：由测试手动触发
    window: {
      setTimeout: (fn: () => void, ms?: number) => {
        timers.push(fn);
        delays.push(ms ?? 0);
        return timers.length;
      },
    },
  };
  vm.runInNewContext(js, sandbox);
  const session = Object.create(sandbox.RemoteSession.prototype);
  Object.assign(session, {
    attempt: new ConnectionAttempt(), disposed: false, sid: null, state: "connecting", settings: {}, visible: true,
    sentView: null, viewAt: -Infinity, viewport: null, displays: [], currentDisplay: 0,
    shown: [0], maxStreams: 1, allDisplays: false, wantName: null, sentLayouts: [],
    // 第 0 路的 canvas（构造函数里建的）；之后要的假的 canvas 由 newCanvas 建（记着它在哪个窗口里）
    canvases: [fakeCanvas()], canvasHome: [null], screen: { style: {}, getBoundingClientRect: () => ({ left: 0, top: 0 }) },
    newCanvas(home: any) { const c: any = fakeCanvas(); c.home = home; return c; },
    popouts: new Map(), opening: new Map(), cursorCss: new WeakMap(),
    view: { setSync() {}, setAudio() {}, setLayout() {}, dispose() {}, addCanvas() {} }, frames: [{ w: 16, h: 9 }],
    input: { reset() {}, setTouchStyle() {} },
    cursorSlots: new Map(), resume: null, hostKey: null, safety: null, pairing: null,
    deadCodecs: new Set(),
    onlineAt: -1, attemptAt: 0, retries: 0, dismissedTips: new Set(),
    emit() {}, syncAudio() {}, syncMic() {}, applySyncState() {}, onConnected() { calls.push("connected"); },
  });
  return { session, calls, timers, delays, store: storeState, advance, event: (ev: any) => sink(ev), resolve: () => resolve({ sid: 7, resume: [], hostName: "host", hostOs: "Android" }) };
}

test("文字分块保留 emoji 的代理对，每块都能独立编码成 UTF-8", () => {
  const { session } = sessionHarness();
  const pieces: string[] = [];
  session.input = { enqueue(events: any[]) { pieces.push(...events.map(e => e.text)); } };
  const text = "x".repeat(511) + "😀" + "𠮷".repeat(600) + "\r\n末尾";
  session.sendText(text);
  assert.equal(pieces.join(""), text.replace(/\r\n/g, "\r"));
  for (const piece of pieces) {
    assert.ok(Array.from(piece).length <= 512);
    assert.equal(Buffer.from(piece, "utf8").toString("utf8"), piece);
  }
});

test("Closed before connect reply cannot resurrect SID, erase reason or remember a device", async () => {
  const h = sessionHarness();
  const connecting = h.session.start();
  h.event({ type: "closed", reason: { kind: "codeChanged" }, retry: false });
  h.resolve();
  await connecting;
  assert.equal(h.session.state, "closed");
  assert.equal(h.session.sid, null);
  assert.equal(h.session.closedReason.kind, "codeChanged");
  assert.deepEqual(h.calls, [["disconnect", 7]]);
});

test("按显示区域请求分辨率：空闲时马上发，连续变化时停下来再发，原始大小时不限", () => {
  const h = sessionHarness();
  const s = h.session;
  Object.assign(s, {
    sid: 7, scaleMode: "fit", interactive: true,
    settings: { fps: 30, bitrateKbps: 4000, maxShort: 1080, adaptive: true, codec: "h264" },
    displays: [{ index: 0, name: "A", width: 2880, height: 1800 }], viewport: { w: 1600, h: 1000 },
  });
  const views = () => h.calls.filter((c) => c[0] === "view").map((c) => c[2]);

  s.updateView();
  assert.deepEqual(views(), [[{ display: 0, maxShort: 1000 }]], "空闲时马上发");
  s.updateView();
  assert.equal(views().length, 1, "没变不重发");

  // 拖动窗口：连续变化只在停下来之后发最后一次
  s.viewport = { w: 1500, h: 900 };
  s.updateView();
  s.viewport = { w: 1400, h: 850 };
  s.updateView();
  assert.equal(views().length, 1);
  h.timers.at(-1)!();
  assert.deepEqual(views().at(-1), [{ display: 0, maxShort: 850 }]);

  // 用户选的上限不和它混在一起：画质设置照原样发，被控端取较严的
  s.settings = { ...s.settings, maxShort: 720 };
  s.pushSettings();
  assert.equal(h.calls.filter((c) => c[0] === "settings").at(-1)[2].maxShort, 720);

  // 原始大小：不按窗口限制
  s.scaleMode = "native";
  s.viewAt = -Infinity;
  s.updateView();
  assert.deepEqual(views().at(-1), [{ display: 0, maxShort: 0 }]);
});

test("多屏：同时看所有显示器时每一路按它在拼好的画面里的大小要分辨率，选了的那个在第 0 路；切换马上发", () => {
  const h = sessionHarness();
  const s = h.session;
  // 左边 4K、右边 1080p，底边对齐；窗口 2880×1080
  const displays = [
    { index: 0, name: "A", x: 0, y: 0, width: 3840, height: 2160, primary: true },
    { index: 1, name: "B", x: 3840, y: 1080, width: 1920, height: 1080, primary: false },
  ];
  Object.assign(s, { sid: 7, scaleMode: "fit", interactive: true, viewport: { w: 2880, h: 1080 }, emit() {}, releaseAll() {} });
  s.onEvent({ type: "hello", hostname: "pc", os: "Windows", version: "1", displays, current: 1, shown: [1], maxStreams: 4,
    codecs: ["h264"], platform: "windows", touch: false, actions: [] });
  const views = () => h.calls.filter((c) => c[0] === "view").map((c) => c[2]);
  assert.equal(s.canShowAll, true);
  // 只看一个：对方开始时给的那个
  assert.deepEqual(views(), [[{ display: 1, maxShort: 0 }]]);
  s.setAllDisplays(true);
  // 拼起来 5760×2160，缩到 2880×1080（一半）：选了的 B 在第 0 路，短边各自减半（不低于 360）
  assert.deepEqual(views().at(-1), [{ display: 1, maxShort: 540 }, { display: 0, maxShort: 1080 }]);
  // 对方按这个开始发两路：画面按位置摆好，鼠标在哪一块上就是哪一路
  s.onEvent({ type: "displays", displays, current: 1, shown: [1, 0] });
  assert.equal(s.canvases.length, 2);
  s.hostEl = { offsetWidth: 2880, offsetHeight: 1080, getBoundingClientRect: () => ({ width: 2880, height: 1080 }) };
  s.frames = [{ w: 960, h: 540 }, { w: 1920, h: 1080 }];
  s.applyCursor = () => {};
  s.layout();
  assert.equal(s.screen.style.width, "2880px");
  const [b, a] = s.canvases.map((c: any) => c.getBoundingClientRect());
  assert.deepEqual(plain(a), { left: 0, top: 0, width: 1920, height: 1080 });
  assert.deepEqual(plain(b), { left: 1920, top: 540, width: 960, height: 540 });
  assert.deepEqual(plain(s.locate(2000, 600)), { x: 80 / 960, y: 60 / 540, stream: 0 });
  assert.deepEqual(plain(s.locate(100, 100)), { x: 100 / 1920, y: 100 / 1080, stream: 1 });
  // 落在 B 上面的空白里：最近的是 B 的上边
  assert.deepEqual(plain(s.locate(2400, 100)), { x: 0.5, y: 0, stream: 0 });
  // 只看 A：马上发，一路
  s.selectDisplay(0);
  assert.deepEqual(views().at(-1), [{ display: 0, maxShort: 1080 }]);
  assert.equal(s.allDisplays, false);
  // 对方换了显示器的顺序（插拔）：按名字还是看 A（它现在是第 1 个）
  s.onEvent({ type: "displays", displays: [displays[1], displays[0]], current: 1, shown: [1] });
  assert.deepEqual(views().at(-1), [{ display: 1, maxShort: 1080 }]);
  const sent = views().length;
  s.onEvent({ type: "displays", displays: [displays[1], displays[0]], current: 1, shown: [1] });
  assert.equal(views().length, sent, "没变不重发");
});

test("弹出窗口：一个显示器放到单独的窗口里，主窗口拼剩下的；每一路按各自的窗口要分辨率；关掉窗口就放回来", () => {
  const h = sessionHarness();
  const s = h.session;
  const displays = [
    { index: 0, name: "A", x: 0, y: 0, width: 3840, height: 2160, primary: true },
    { index: 1, name: "B", x: 3840, y: 1080, width: 1920, height: 1080, primary: false },
  ];
  const added: any[] = [];
  Object.assign(s, {
    sid: 7, scaleMode: "fit", interactive: true, viewport: { w: 2880, h: 1080 }, emit() {},
    hostEl: { offsetWidth: 2880, offsetHeight: 1080, getBoundingClientRect: () => ({ width: 2880, height: 1080 }) },
    input: { mode: "auto", releaseAll() {}, reset() {}, setRemoteCursorHidden() {}, setTouchStyle() {} },
    applyCursor() {}, cursorVisible: true,
  });
  s.view = { ...s.view, addCanvas: (i: number, c: any) => added.push([i, c.home ?? null]) };
  s.onEvent({ type: "hello", hostname: "pc", os: "Windows", version: "1", displays, current: 0, shown: [0], maxStreams: 4,
    codecs: ["h264"], platform: "windows", touch: false, actions: [] });
  s.state = "live";
  const views = () => h.calls.filter((c) => c[0] === "view").map((c) => c[2]);

  // 只看 A 的时候：A 是主窗口里仅有的一个，不能弹出去；B 可以（多要一路）
  assert.equal(s.canPopOut(0), false);
  assert.equal(s.canPopOut(1), true);
  // 同时看两个：哪个都能弹出去，但主窗口里要留一个
  s.setAllDisplays(true);
  s.onEvent({ type: "displays", displays, current: 0, shown: [0, 1] });
  s.frames = [{ w: 1920, h: 1080 }, { w: 960, h: 540 }];
  assert.equal(s.canPopOut(0), true);
  assert.equal(s.canPopOut(1), true);

  const p = fakePopout(1920, 1080);
  s.attachPopout("B", p);
  assert.equal(s.isPopped(1), true);
  assert.equal(s.canPopOut(0), false, "主窗口里只剩 A 了");
  // B 的那一路换了一个在弹出窗口里的 canvas 交给 Worker
  assert.deepEqual(added.at(-1), [1, p]);
  assert.equal(s.canvases[1].home, p);
  // A 在主窗口里独占整个显示区域，B 按弹出窗口的大小（1:1，不限）
  assert.deepEqual(views().at(-1), [{ display: 0, maxShort: 1080 }, { display: 1, maxShort: 0 }]);
  assert.equal(s.screen.style.width, "1920px");
  assert.equal(p.screen.style.width, "1920px", "画面还是旧的大小：小于窗口，等比放大到放得下");
  // 主窗口里的鼠标只会落在 A 上；弹出窗口里的是 B 那一路
  assert.deepEqual(plain(s.locate(1900, 1000)), { x: 1900 / 1920, y: 1000 / 1080, stream: 0 });
  assert.equal(s.locatePopout(p, 10, 10).stream, 1);

  // 用户关掉了弹出窗口：B 放回主窗口（又换一个 canvas），和之前一样拼在一起
  p.close();
  assert.equal(s.isPopped(1), false);
  assert.deepEqual(added.at(-1), [1, null]);
  assert.deepEqual(views().at(-1), [{ display: 0, maxShort: 1080 }, { display: 1, maxShort: 540 }]);
  assert.equal(s.screen.style.width, "2880px");

  // 只看 A 的时候弹出 B：多要一路给它，弹出窗口里的 canvas 在对方发之前就建好
  s.setAllDisplays(false);
  s.onEvent({ type: "displays", displays, current: 0, shown: [0] });
  const q = fakePopout(1280, 720);
  s.attachPopout("B", q);
  assert.deepEqual(views().at(-1), [{ display: 0, maxShort: 1080 }, { display: 1, maxShort: 720 }]);
  assert.equal(s.canvases[1].home, q);
  // 对方把 B 拔掉了：关掉它的窗口
  s.onEvent({ type: "displays", displays: [displays[0]], current: 0, shown: [0] });
  assert.equal(q.closed, true);
  assert.equal(s.popoutWindows.length, 0);
});

test("画面增强：只给正在操作的会话，关着时不发显示区域；增强时和 1:1 一样对齐到设备像素", () => {
  const h = sessionHarness();
  const s = h.session;
  const layouts: any[] = [];
  const style: any = {};
  // 窗口尺寸按布局尺寸量（见 lib/session.ts 的 measureViewport）：offsetWidth/offsetHeight
  const area = (width: number, height: number) => ({ offsetWidth: width, offsetHeight: height, getBoundingClientRect: () => ({ width, height }) });
  Object.assign(s, {
    view: { setLayout: (_stream: number, a: any, l: string) => layouts.push([a, l]) },
    hostEl: area(1920, 1080),
    screen: { style, getBoundingClientRect: () => ({ left: 10.3, top: 5.6 }) },
    frames: [{ w: 1280, h: 720 }], scaleMode: "fit", interactive: true,
    // 过场（见 session.ts 的 turning）此刻不盖着：已连上、首帧已上屏、也没在换尺寸
    state: "live", painted: true, firstStable: true,
    applyCursor() {}, updateView() {},
  });
  s.layout();
  assert.deepEqual(plain(layouts), [[null, "off"]]);
  assert.equal(style.width, "1920px");
  assert.equal(s.canvases[0].style.width, "1920px");
  assert.equal(style.left, "", "浏览器要放大，对齐也没用");
  // 关着时窗口变了不用告诉 Worker
  s.hostEl = area(1600, 900);
  s.layout();
  assert.equal(layouts.length, 1);

  h.store.enhance = "medium";
  s.refreshLayout();
  assert.deepEqual(plain(layouts.at(-1)), [{ w: 1600, h: 900 }, "medium"]);
  assert.equal(style.width, "1600px");
  assert.notEqual(style.left, "", "canvas 就是显示的大小：对齐到设备像素");
  s.layout();
  assert.equal(layouts.length, 2, "没变不重发");

  // 多屏总览的缩略图：不增强
  s.interactive = false;
  s.layout();
  assert.deepEqual(plain(layouts.at(-1)), [null, "off"]);
  // 原始大小（1:1）显示：没有显示区域
  Object.assign(s, { interactive: true, scaleMode: "native" });
  s.layout();
  assert.deepEqual(plain(layouts.at(-1)), [null, "medium"]);
});

const granted = { sid: 7, resume: [9], hostName: "host", hostOs: "Windows", hostKey: "ab".repeat(32), safety: "123-456" };

test("开始时的画质和要不要声音在连接选项里（对方在握手里就知道），连上之后不再另外发", async () => {
  let opts: any;
  const h = sessionHarness(async (_code, _resume, o) => {
    opts = o;
    return granted;
  });
  const s = h.session;
  let enabled = 0;
  const settings = { fps: 60, bitrateKbps: 8000, maxShort: 1080, adaptive: true, codec: "h265" };
  Object.assign(s, {
    settings, audioEnabled: true, foreground: true, audioOn: false,
    audio: { enable() { enabled++; }, disable() {} },
  });
  // 用真正的 syncAudio：连上之后声音已经开着，不用再发 audio 命令
  delete s.syncAudio;
  await s.start();
  // 沙箱里建的对象原型不同，按 JSON 比较
  assert.deepEqual(JSON.parse(JSON.stringify(opts.settings)), settings);
  assert.equal(opts.audio, true);
  assert.equal(s.audioOn, true);
  assert.equal(enabled, 1);
  assert.deepEqual(h.calls.filter((c) => Array.isArray(c) && (c[0] === "audio" || c[0] === "settings")), []);

  // 不在前台（例如切到了别的标签）：开始时不要声音
  let opts2: any;
  const h2 = sessionHarness(async (_code, _resume, o) => {
    opts2 = o;
    return granted;
  });
  Object.assign(h2.session, { settings, audioEnabled: true, foreground: false });
  await h2.session.start();
  assert.equal(opts2.audio, false);
});

test("游戏模式：连接选项里就让对方把光标画进画面；换了模式马上发新的画质；保存的画质里不带它", async () => {
  let opts: any;
  const h = sessionHarness(async (_code, _resume, o) => {
    opts = o;
    return granted;
  });
  const s = h.session;
  // 保存的画质里就算带着（之前存的、Rust 那边读回来的）也不算数：只看鼠标模式
  const settings = { fps: 60, bitrateKbps: 8000, maxShort: 1080, adaptive: true, codec: "h265", drawCursor: false };
  const input: any = { mode: "game", relative: true, reset() {} };
  Object.assign(s, { settings, input });
  await s.start();
  assert.equal(opts.settings.drawCursor, true);
  assert.equal(s.settings.drawCursor, false, "the saved quality isn't touched");
  assert.deepEqual(h.calls.filter((c) => Array.isArray(c) && c[0] === "settings"), []);

  // 换成自动模式：发不带 drawCursor 的画质
  input.mode = "auto";
  s.pushSettings();
  const sent = h.calls.filter((c) => Array.isArray(c) && c[0] === "settings");
  assert.equal(sent.length, 1);
  assert.equal("drawCursor" in sent[0][2], false);

  // 本机指针：游戏模式锁定着不显示，放开了（没锁定）显示普通的指针，好去点画面
  const style: any = {};
  Object.assign(s, { screen: { style } });
  input.mode = "game";
  s.refreshCursor();
  assert.equal(style.cursor, "none");
  input.relative = false;
  s.refreshCursor();
  assert.equal(style.cursor, "default");
});

test("对方是手机：没有鼠标模式，记着的游戏模式也改回自动（不让对方画光标）", () => {
  const h = sessionHarness();
  const s = h.session;
  const modes: any[] = [];
  const input: any = { mode: "game", reset() {}, setMode(m: string, notify: boolean) { modes.push([m, notify]); this.mode = m; }, setTouchStyle() {} };
  Object.assign(s, { sid: 7, settings: { fps: 30, bitrateKbps: 4000, maxShort: 1080, adaptive: true, codec: "h264" }, input });
  h.session.onEvent({
    type: "hello", hostname: "phone", os: "Android 15", platform: "android", actions: [], version: "0.3.0",
    displays: [], current: 0, shown: [], codecs: ["h264"],
  });
  assert.deepEqual(modes, [["auto", false]]);
  const sent = h.calls.filter((c) => Array.isArray(c) && c[0] === "settings");
  assert.equal(sent.length, 1);
  assert.equal("drawCursor" in sent[0][2], false);
});

test("端到端：记下对方的公钥、之后只认它；要配对码时不自动重连，输入之后带着它连一次", async () => {
  const tried: any[] = [];
  let answer: () => Promise<any> = async () => { throw { kind: "pairingRequired" }; };
  const h = sessionHarness(async (_code, _resume, opts) => {
    tried.push({ hostKey: opts.hostKey, pairing: opts.pairing });
    return answer();
  });
  await h.session.connect().catch((e: any) => h.session.scheduleRetry(e));
  assert.equal(h.session.state, "closed", "要用户输入配对码，不自动重连");
  assert.equal(h.timers.length, 0);

  answer = async () => granted;
  h.session.pairWith("482 913");
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(tried.at(-1), { hostKey: null, pairing: "482913" });
  assert.equal(h.session.hostKey, granted.hostKey);
  assert.equal(h.session.safety, "123-456");

  // 之后重连：带着记下的公钥，不再带配对码
  h.session.sid = null;
  await h.session.connect();
  assert.deepEqual(tried.at(-1), { hostKey: granted.hostKey, pairing: null });

  // 对方的身份变了：不自动重连，也不能不验证就换成新的；用户输入配对码重新配对，配对码认的是对方，记下新的
  answer = async () => { throw { kind: "hostKeyChanged" }; };
  h.session.sid = null;
  await h.session.connect().catch((e: any) => h.session.scheduleRetry(e));
  assert.equal(h.session.state, "closed");
  assert.equal("trustNewIdentity" in h.session, false);
  const changed = { ...granted, hostKey: "cd".repeat(32) };
  answer = async () => changed;
  h.session.pairWith("135 790");
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(tried.at(-1), { hostKey: granted.hostKey, pairing: "135790" });
  assert.equal(h.session.hostKey, changed.hostKey);
});

test("从我的设备打开不在线的设备：带着凭证等它上线，不再拿控制码试一次（那样会算一次猜错）", async () => {
  const tried: any[] = [];
  const h = sessionHarness(async (_code, resume) => {
    tried.push(resume);
    throw { kind: "hostOffline" };
  });
  h.session.resume = [1, 2, 3];
  await h.session.open();
  assert.deepEqual(tried, [[1, 2, 3]]);
  assert.equal(h.session.state, "waiting");
});

test("凭证作废了（kicked）：还没连上过就用控制码直接连，连上过就不再自动重连", async () => {
  const tried: any[] = [];
  const h = sessionHarness(async (_code, resume) => {
    tried.push(resume);
    if (resume !== null) throw { kind: "kicked" };
    return granted;
  });
  h.session.resume = [1];
  await h.session.open();
  assert.deepEqual(tried, [[1], null]);
  assert.equal(h.session.sid, 7);
  assert.deepEqual(h.session.resume, [9]);

  // 连上过之后断了，重连时凭证已经作废（断线期间对方断开了所有控制端）：不自动用控制码连回去
  tried.length = 0;
  h.session.sid = null;
  await h.session.connect().catch((e: any) => h.session.scheduleRetry(e));
  assert.deepEqual(tried, [[9]]);
  assert.equal(h.session.state, "closed");
  assert.equal(h.session.closedReason.kind, "kicked");
  assert.equal(h.session.resume, null, "之后手动重连是普通的连接请求");
});

test("光标形状按槽位缓存：只带槽位的包换成缓存里的形状，新的会话清空", () => {
  const h = sessionHarness();
  const s = h.session;
  Object.assign(s, { input: { reset() {}, setRemoteCursorHidden() {} }, applyCursor() {} });
  const header = (flags: number, slot: number, w = 0) => {
    const b = new Uint8Array(media.HEADER_LEN + w * w * 4);
    b[0] = media.CURSOR;
    b[1] = flags;
    b[2] = slot;
    b[3] = media.HEADER_LEN;
    const dv = new DataView(b.buffer);
    dv.setUint16(8, w, true);
    dv.setUint16(10, w, true);
    b.fill(slot, media.HEADER_LEN);
    return b;
  };
  const push = (b: Uint8Array) => s.onCursor(b);
  push(header(1 | 2, 3, 2));
  const three = s.cursorRaw;
  assert.equal(three.w, 2);
  push(header(1 | 2, 5, 1));
  assert.equal(s.cursorRaw.w, 1);
  push(header(1 | 4, 3));
  assert.equal(s.cursorRaw, three, "槽位 3 里的形状");
  assert.equal(three.rgba[0], 3);
  // 缓存里没有的槽位（不应该发生）：保持原样
  push(header(1 | 4, 9));
  assert.equal(s.cursorRaw, three);
  // 只改可见性
  push(header(0, 0));
  assert.equal(s.cursorRaw, three);
  assert.equal(s.cursorVisible, false);
  // 新的会话：槽位从头开始
  void s.start();
  assert.equal(s.cursorSlots.size, 0);
});

test("光标画在画面里（对方拖动、缩放窗口）：默认照样显示本地光标，设置里关了就不显示；鼠标照常用绝对坐标", () => {
  const h = sessionHarness();
  const s = h.session;
  h.store.localCursor = true;
  const style: any = {};
  const hidden: boolean[] = [];
  Object.assign(s, { screen: { style }, input: { relative: false, setRemoteCursorHidden(h: boolean) { hidden.push(h); } } });
  const push = (flags: number) => {
    const b = new Uint8Array(media.HEADER_LEN);
    b[0] = media.CURSOR;
    b[1] = flags;
    b[3] = media.HEADER_LEN;
    s.onCursor(b);
  };
  push(1);
  assert.equal(style.cursor, "default", "还没有形状：普通的指针");
  push(1 | 8);
  assert.equal(style.cursor, "default", "默认照样显示本机的光标");
  h.store.localCursor = false;
  s.refreshCursor();
  assert.equal(style.cursor, "none", "关掉之后马上不显示");
  push(1);
  assert.equal(style.cursor, "default", "画面里没有光标了：照常显示");
  push(1 | 8);
  assert.equal(style.cursor, "none");
  assert.deepEqual(hidden, [false, false, false, false], "一直没有改发相对移动");
});

test("麦克风：对方说了能接、开关打开、正在查看时才告诉对方打开；对方 ready 才采集；切走、断开、本机不允许时关掉", async () => {
  const h = sessionHarness();
  const s = h.session;
  const capture: string[] = [];
  let refuse: string | null = null;
  Object.assign(s, {
    sid: 7, foreground: true, micEnabled: false, micState: null, micDetail: null, micError: null,
    micOn: false, micCapturing: false,
    mic: {
      start: async () => {
        capture.push("start");
        if (refuse) throw refuse;
      },
      stop: () => capture.push("stop"),
    },
  });
  delete s.syncMic;
  const mics = () => h.calls.filter((c) => Array.isArray(c) && c[0] === "mic").map((c) => c[2]);
  const settle = () => new Promise((r) => setTimeout(r, 0));

  // 对方还没说（版本旧的对方不会说）：开关打开也不发
  s.setMicEnabled(true);
  assert.deepEqual(mics(), []);
  // 对方最初没有 Steam，后来装上了：准备驱动期间不采集，也不重复发送打开请求
  s.onEvent({ type: "mic", state: "steamMissing", detail: null });
  s.onEvent({ type: "mic", state: "noDevice", detail: null });
  s.onEvent({ type: "mic", state: "preparing", detail: null });
  s.onEvent({ type: "mic", state: "setupFailed", detail: "restart required" });
  assert.equal(s.micDetail, "restart required");
  assert.deepEqual(mics(), [true]);
  assert.deepEqual(capture, []);
  // 设备有了：开始采集，不用再告诉对方
  s.onEvent({ type: "mic", state: "ready", detail: null });
  assert.deepEqual(capture, ["start"]);
  assert.equal(s.micLive, true);
  assert.deepEqual(mics(), [true]);
  // 对方打不开了：停止采集，对方还开着（它在重试）
  s.onEvent({ type: "mic", state: "failed", detail: "0x8889000A" });
  assert.deepEqual(capture, ["start", "stop"]);
  assert.equal(s.micDetail, "0x8889000A");
  s.onEvent({ type: "mic", state: "ready", detail: null });
  // 切到别的标签：对方放开设备，切回来再打开
  s.setForeground(false);
  assert.deepEqual(mics(), [true, false]);
  assert.deepEqual(capture, ["start", "stop", "start", "stop"]);
  s.setForeground(true);
  assert.deepEqual(mics(), [true, false, true]);
  // 本机不允许用麦克风：开关关掉、告诉对方，原因留着；再打开时清掉
  s.setMicEnabled(false);
  refuse = "denied";
  s.setMicEnabled(true);
  await settle();
  assert.equal(s.micError, "denied");
  assert.equal(s.micEnabled, false);
  assert.equal(s.micLive, false);
  assert.deepEqual(mics(), [true, false, true, false, true, false]);
  refuse = null;
  s.setMicEnabled(true);
  assert.equal(s.micError, null);
  assert.equal(s.micLive, true);
  // 会话断了：停止采集，不用告诉（对方已经不在了）；对方不支持时什么也不发
  const sent = mics().length;
  s.sid = null;
  s.syncMic();
  assert.equal(capture.at(-1), "stop");
  assert.equal(mics().length, sent);
  s.sid = 8;
  s.micState = "unsupported";
  s.syncMic();
  assert.equal(mics().length, sent);
});

test("防窥模式：对方说了状态才能开；打开时先显示正在打开；开着时重连在连接选项里带上；对方说没能打开就关掉", async () => {
  let opts: any;
  const h = sessionHarness(async (_code, _resume, o) => {
    opts = o;
    return granted;
  });
  const s = h.session;
  Object.assign(s, { privacyWanted: false, privacyState: null, privacyDetail: null });
  await s.start();
  assert.equal(opts.privacy, false);
  const sent = () => h.calls.filter((c) => Array.isArray(c) && c[0] === "privacy");

  // 对方还没说（不是 Windows、版本旧）：不发
  s.setPrivacy(true);
  assert.deepEqual(sent(), []);
  h.event({ type: "privacy", state: "off", detail: null });
  assert.equal(s.privacyWanted, false);

  s.setPrivacy(true);
  assert.deepEqual(sent(), [["privacy", 7, true]]);
  assert.equal(s.privacyState, "starting");
  h.event({ type: "privacy", state: "on", detail: null });
  assert.equal(s.privacyWanted, true);

  // 断线重连：在握手里就告诉对方接着开着，状态等对方重新说
  await s.start();
  assert.equal(opts.privacy, true);
  assert.equal(s.privacyState, null);
  assert.equal(sent().length, 1, "重连不另外发命令");

  // 对方没能打开（已经恢复原样）：关掉，下次重连不再要
  h.event({ type: "privacy", state: "failed", detail: "the virtual display didn't show up" });
  assert.equal(s.privacyWanted, false);
  assert.equal(s.privacyDetail, "the virtual display didn't show up");
  await s.start();
  assert.equal(opts.privacy, false);
});

test("stale completion cannot finish a newer attempt", () => {
  const attempt = new ConnectionAttempt();
  const old = attempt.begin();
  attempt.invalidate();
  const current = attempt.begin();
  attempt.finish(old);
  assert.equal(attempt.accepts(old), false);
  assert.equal(attempt.accepts(current), true);
  assert.equal(attempt.attempting, true);
  attempt.finish(current);
  assert.equal(attempt.attempting, false);
});

test("对方 Mac 走 Wi-Fi 的提示：不盖住别的提示，撤下时只撤自己，关掉过就不再提示", () => {
  const h = sessionHarness();
  const s = h.session;
  const awdl = (active: boolean) => s.onEvent({ type: "notice", notice: { kind: "awdl", active } });
  s.notice = null;
  awdl(true);
  assert.equal(s.notice?.kind, "awdl");
  // 对方插上了网线 / 暂停了 AWDL
  awdl(false);
  assert.equal(s.notice, null);
  // 正显示着别的提示：不盖住它，撤下时也不动它
  s.onEvent({ type: "notice", notice: { kind: "missingPermissions", screen: false, input: true } });
  awdl(true);
  assert.equal(s.notice?.kind, "missingPermissions");
  awdl(false);
  assert.equal(s.notice?.kind, "missingPermissions");
  s.dismissNotice();
  // 关掉了它：这个标签页里不再提示（重连之后对方会再说一遍）
  awdl(true);
  assert.equal(s.notice?.kind, "awdl");
  s.dismissNotice();
  awdl(false);
  awdl(true);
  assert.equal(s.notice, null);
  // 别的提示照常显示
  s.onEvent({ type: "notice", notice: { kind: "noDisplays" } });
  assert.equal(s.notice?.kind, "noDisplays");
});

test("对方电脑被标记成 Windows To Go 的提示：不盖住别的提示，关掉过就不再提示，和 Wi-Fi 的提示各管各的", () => {
  const h = sessionHarness();
  const s = h.session;
  const wtg = () => s.onEvent({ type: "notice", notice: { kind: "windowsToGo" } });
  s.notice = null;
  wtg();
  assert.equal(s.notice?.kind, "windowsToGo");
  s.dismissNotice();
  // 关掉了：重连时对方再说一遍也不再提示
  wtg();
  assert.equal(s.notice, null);
  // 关掉它不影响 Wi-Fi 的提示
  s.onEvent({ type: "notice", notice: { kind: "awdl", active: true } });
  assert.equal(s.notice?.kind, "awdl");
  // 正显示着别的提示：不盖住它
  const other = sessionHarness().session;
  other.onEvent({ type: "notice", notice: { kind: "noDisplays" } });
  other.onEvent({ type: "notice", notice: { kind: "windowsToGo" } });
  assert.equal(other.notice?.kind, "noDisplays");
});

test("连上之后要把窗口尺寸重报一遍：首次连接也按窗口建屏，不用手动把自适应分辨率切一下", async () => {
  const h = sessionHarness(async () => granted);
  const s = h.session;
  // 默认：自适应分辨率开着、自动模式
  Object.assign(h.store, { adaptiveRes: true, adaptiveMode: "auto", hidpiRes: true });
  Object.assign(s, {
    settings: { fps: 60, bitrateKbps: 8000, maxShort: 1080, adaptive: true, codec: "h265" },
    // 窗口 1440×900、2 倍屏：报出去的应该是设备像素
    hostEl: { ownerDocument: { defaultView: { innerWidth: 1440, innerHeight: 900, devicePixelRatio: 2 } } },
  });
  await s.start();
  // 首报不是当场发：`scheduleViewport` 给一帧级的短安静期，等画面区域摆好再报（见 session.ts）
  while (h.timers.length) h.timers.shift()!();
  assert.deepEqual(plain(s.sentViewport), { w: 2880, h: 1800, scale: 200 });
  const viewports = h.calls.filter((c) => Array.isArray(c) && c[0] === "viewport");
  assert.deepEqual(viewports, [["viewport", 7]], "连上之后报了一次，不多不少");
  // 「自适应分辨率」开关也得说一次：被控端只认开了它的控制端报的尺寸，没收到就按默认 1080p 建屏。
  // 尺寸先到（对方先记下）、开关后到（这时它按记下的尺寸建，不用等稳定那 800ms）
  const sent = h.calls.filter((c) => Array.isArray(c) && (c[0] === "viewport" || c[0] === "adaptive"));
  assert.deepEqual(sent, [["viewport", 7], ["adaptive", 7, true]], "首次连接画质没变也要把开关带上");
});

test("首次连接的过场一直盖到第一帧画上屏、并且画面稳住才撤，我在外层等 `turning`", () => {
  const h = sessionHarness();
  const s = h.session;
  s.state = "connecting";
  assert.equal(s.turning, true, "连接中：过场从开始连就盖着");
  s.state = "live";
  s.painted = false;
  assert.equal(s.turning, true, "连上了但画面还没来：继续盖着（以前这里就撤了，那截是空窗）");
  // 首帧画上屏了，但被控端还在按新尺寸建屏、画面区域还会变几回：再盖一个观察期（见 FIRST_STABLE_MS）
  s.firstStable = false;
  s.painted = true;
  assert.equal(s.turning, true, "首帧刚上屏：再等画面稳住，别让人看见建屏途中那几次跳动");
  s.firstStable = true;
  assert.equal(s.turning, false, "画面稳住了才撤");
  s.resizing = true;
  assert.equal(s.turning, true, "换尺寸 / 重建画面还是看 resizing");
  s.disposed = true;
  assert.equal(s.turning, false);
});

test("重建画面的过场不看固定时长：只挂一档「放弃」兜底，中间不换说法，散场等首帧上屏", () => {
  const h = sessionHarness();
  const s = h.session;
  const got: string[] = [];
  Object.assign(s, {
    sid: 7, resizing: false, rebuilding: false, painted: false, resizeFrom: null,
    emit() { got.push("emit"); },
    endResizeHint() { got.push("end"); },
  });
  const before = h.timers.length;
  s.rebuildCaptureHint();
  assert.equal(h.timers.length - before, 1, "只剩「放弃」那一档：等久了不再换一句「还在适配」叠到球里");
  assert.equal(s.rebuilding, true);
  // 首帧画上屏：尺寸没变也算重建成功，等它稳住就散（定时器由测试手动触发）
  s.onPainted(16, 9);
  assert.equal(s.painted, true);
  h.timers.at(-1)!();
  assert.deepEqual(got.at(-1), "end");
});

test("拖动窗口改变分辨率：自动模式盖过场，手动模式和关掉自适应都只报尺寸", () => {
  const h = sessionHarness();
  const s = h.session;
  // 窗口大小：拖边框改的就是这几个数（h.hostEl 里引着同一个对象）
  const win: any = { innerWidth: 1440, innerHeight: 900, devicePixelRatio: 2 };
  // 被控端是 macOS 才会按这边的视口重建屏（`adaptiveHost` 由平台推断，见 session.ts）
  // 已连上、首帧已上屏、也没在等首帧稳住：过场散着，拖边框才会真的重报（见 pushViewport 的 waitingFrame 分支）
  Object.assign(s, {
    sid: 7, hostOs: "macOS", state: "live", painted: true, firstStable: true,
    hostEl: { ownerDocument: { defaultView: win } },
  });
  // 连上时按窗口报过一次（连上那次自己会挂过场，见 hello）
  s.pushViewport(true, false);
  const reports = () => h.calls.filter((c) => c[0] === "viewport").length;
  assert.equal(reports(), 1);

  // 自适应分辨率开着、自动模式：拖边框就是在给对方换分辨率，画面要盖着
  Object.assign(h.store, { adaptiveRes: true, adaptiveMode: "auto" });
  assert.equal(s.resizeHintNeeded(), true);
  Object.assign(win, { innerWidth: 1200, innerHeight: 760 });
  s.pushViewport(true, s.resizeHintNeeded());
  assert.equal(reports(), 2, "尺寸变了要重报");
  assert.equal(s.resizing, true, "顺手把过场挂上：新尺寸的第一帧上来之前画面一直糊着");
  assert.equal(s.resizeSize, "2400 × 1520", "中央写的是报出去的新尺寸");

  // 手动模式：窗口怎么动都不报（也不挂过场），等用户点「适配当前窗口」那一下才报
  Object.assign(h.store, { adaptiveRes: true, adaptiveMode: "manual" });
  s.resizing = false;
  assert.equal(s.resizeHintNeeded(), false);
  Object.assign(win, { innerWidth: 1000, innerHeight: 700 });
  s.pushViewport(true, s.resizeHintNeeded());
  assert.equal(s.resizing, false, "手动模式不挂过场");
  assert.equal(reports(), 2, "手动模式拖窗口不报：对方的分辨率只由用户点那一下决定");
  s.fitWindow();
  assert.equal(reports(), 3, "「适配当前窗口」才把尺寸报过去");

  // 自适应分辨率关着：画面只是本机缩放，换个大小不用重建屏，也不挂
  Object.assign(h.store, { adaptiveRes: false, adaptiveMode: "auto" });
  s.resizing = false;
  assert.equal(s.resizeHintNeeded(), false);
  Object.assign(win, { innerWidth: 900, innerHeight: 600 });
  s.pushViewport(true, s.resizeHintNeeded());
  assert.equal(s.resizing, false, "自适应关着不挂");

  // 自适应重新开着，但只挪了两像素（不到 VIEWPORT_STEP）：不重报，过场也不挂
  Object.assign(h.store, { adaptiveRes: true });
  Object.assign(win, { innerWidth: 902, innerHeight: 602 });
  s.pushViewport(true, s.resizeHintNeeded());
  assert.equal(s.resizing, false, "小于步进的重报跳过，连过场也不挂");
});

test("换尺寸的过场等被控端那块屏真的换好才散：Windows 上不按固定时长干等", () => {
  const h = sessionHarness(undefined, { clock: true });
  const s = h.session;
  const win: any = { innerWidth: 1440, innerHeight: 900, devicePixelRatio: 1 };
  Object.assign(s, {
    sid: 7, hostPlatform: "windows", hostOs: "Windows 11", state: "live",
    painted: true, firstStable: true,
    hostEl: { ownerDocument: { defaultView: win } },
    // 开始切之前被控端那块屏是 1440×900（见 `noteScreenResized`：拿它比才知道换没换）
    displays: [{ index: 0, name: "virtual", x: 0, y: 0, width: 1440, height: 900, primary: true }],
    shown: [0], currentDisplay: 0,
  });
  Object.assign(h.store, { adaptiveRes: true, adaptiveMode: "auto" });
  Object.assign(win, { innerWidth: 1000, innerHeight: 700 });
  s.pushViewport(true, s.resizeHintNeeded());
  assert.equal(s.resizing, true, "Windows 也挂过场");
  // 过场已经亮过底限（见 RESIZE_MIN_WINDOWS_MS），下面断言的就只剩"等实际生效"那一截
  h.advance(2000);

  // 新尺寸的画面先到，被控端那块屏还是旧的：这时候不能散，散开露出来的是黑的
  h.delays.length = 0;
  s.onPainted(1000, 700);
  assert.equal(s.resizing, true, "画面到了但要等被控端那头也换好");
  assert.equal(h.delays.length, 0, "屏没换好就不排收场计时：按实际完成时间等，不按秒数收（见 `finishResizeHint`）");
  h.advance(5000);
  s.onPainted(1000, 700);
  assert.equal(s.resizing, true, "再多等一会儿也不提前散：只认被控端那头真的换好");
  assert.equal(h.delays.length, 0);

  // 被控端热切好了，立刻重列显示器（`HostMsg::Displays` 报的是新尺寸）
  s.displays = [{ index: 0, name: "virtual", x: 0, y: 0, width: 1000, height: 700, primary: true }];
  s.noteScreenResized();
  assert.equal(h.delays.at(-1), 450, "实际生效之后再等 450ms 让显存里那帧换成新桌面");
  h.timers.at(-1)?.();
  assert.equal(s.resizing, false, "两样都到齐、余量也给过了才散");
});

test("macOS 上同一套判据只是余量更小：不等固定时长，也不拖慢", () => {
  const h = sessionHarness(undefined, { clock: true });
  const s = h.session;
  const win: any = { innerWidth: 1440, innerHeight: 900, devicePixelRatio: 1 };
  Object.assign(s, {
    sid: 7, hostPlatform: "mac", hostOs: "macOS 27", state: "live",
    painted: true, firstStable: true,
    hostEl: { ownerDocument: { defaultView: win } },
    displays: [{ index: 0, name: "virtual", x: 0, y: 0, width: 1440, height: 900, primary: true }],
    shown: [0], currentDisplay: 0,
  });
  Object.assign(h.store, { adaptiveRes: true, adaptiveMode: "auto" });
  Object.assign(win, { innerWidth: 1000, innerHeight: 700 });
  s.pushViewport(true, s.resizeHintNeeded());
  h.advance(2000);
  h.delays.length = 0;
  s.onPainted(1000, 700);
  s.displays = [{ index: 0, name: "virtual", x: 0, y: 0, width: 1000, height: 700, primary: true }];
  s.noteScreenResized();
  assert.equal(h.delays.at(-1), 160, "mac 换虚拟屏是瞬时的，实际生效后 160ms 就散");
});

test("被控端一直没报「屏换好了」：不按秒数提前收，等兜底时限才散", () => {
  const h = sessionHarness(undefined, { clock: true });
  const s = h.session;
  const win: any = { innerWidth: 1440, innerHeight: 900, devicePixelRatio: 1 };
  Object.assign(s, {
    sid: 7, hostPlatform: "windows", hostOs: "Windows 11", state: "live",
    painted: true, firstStable: true,
    hostEl: { ownerDocument: { defaultView: win } },
    displays: [{ index: 0, name: "virtual", x: 0, y: 0, width: 1440, height: 900, primary: true }],
    shown: [0], currentDisplay: 0,
  });
  Object.assign(h.store, { adaptiveRes: true, adaptiveMode: "auto" });
  Object.assign(win, { innerWidth: 1000, innerHeight: 700 });
  s.pushViewport(true, s.resizeHintNeeded());
  // 兜底那一记（见 RESIZE_GIVE_UP_WINDOWS_MS）：对方根本没打算换，不能永远盖着
  const giveUp = h.delays.lastIndexOf(12_000);
  assert.ok(giveUp >= 0, "挂了兜底计时");
  h.advance(2000);
  h.delays.length = 0;
  s.onPainted(1000, 700);
  assert.equal(h.delays.length, 0, "没有「等一声」的计时了：屏没换好就一直盖着（见 `finishResizeHint`）");
  h.advance(6000);
  s.onPainted(1000, 700);
  assert.equal(s.resizing, true, "6 秒也不提前散");
  assert.equal(h.delays.length, 0, "始终不排提前收场的计时");
  h.advance(6000);
  h.timers[giveUp]?.();
  assert.equal(s.resizing, false, "兜底到点才散");
});

test("Windows 被控端也按这边的视口重建屏（防窥 / 补屏的虚拟显示器跟着窗口走）", () => {
  const h = sessionHarness();
  const s = h.session;
  const win: any = { innerWidth: 1440, innerHeight: 900, devicePixelRatio: 1 };
  // 连上之后对方报了平台：Windows 现在也会照视口尺寸建那块虚拟显示器
  Object.assign(s, {
    sid: 7, hostPlatform: "windows", hostOs: "Windows 11", state: "live",
    painted: true, firstStable: true,
    hostEl: { ownerDocument: { defaultView: win } },
  });
  Object.assign(h.store, { adaptiveRes: true, adaptiveMode: "auto" });
  assert.equal(s.adaptiveHost, true, "Windows 的虚拟显示器照样跟着视口走");
  assert.equal(s.resizeHintNeeded(), true, "拖窗口就是让对方换分辨率，过场要挂");
  // 连上那次报尺寸自己会挂过场（见 hello），这里只补一版底数
  s.pushViewport(true, false);
  const reports = () => h.calls.filter((c) => c[0] === "viewport").length;
  assert.equal(reports(), 1, "连上就报一次");
  Object.assign(win, { innerWidth: 1200, innerHeight: 760 });
  s.pushViewport(true, s.resizeHintNeeded());
  assert.equal(reports(), 2, "尺寸变了要重报，Windows 也一样");
  assert.equal(s.resizeSize, "1200 × 760", "报的是这边的视口像素");

  // hello 之前只能按系统名称猜：Windows 认、Linux 不认（那边根本没有补屏）
  const guess = sessionHarness().session;
  Object.assign(guess, { hostPlatform: null, hostOs: "Windows 10" });
  Object.assign(h.store, { adaptiveRes: true, adaptiveMode: "auto" });
  assert.equal(guess.adaptiveHost, true);
  Object.assign(guess, { hostOs: "Linux 6.8" });
  assert.equal(guess.adaptiveHost, false, "Linux 不采纳报过去的尺寸");
});
