// 「连接默认」：设置面板里选的那一份，是每次连上一台电脑时的起点
// （播放对方声音 / 发送本机麦克风 / 音画同步与缓冲 / 画质预设与编码格式 / 防窥模式）。
//
// 和悬浮条里的开关不是一回事：悬浮条里改的只对这一次远程有效（见 lib/session.ts），
// 不写回这里；想改「以后每次连上都这样」就来设置里改。存在本机（桌面版 prefs.json，网页版 localStorage，
// 见 lib/prefs.ts），和外观、语言这些本机偏好一样，不进 config.toml。
import type { Codec, QualitySettings, RoutePolicy } from "./api";
import { DEFAULT_BUFFER_MS, clampBufferMs } from "./avsync";
import { CODEC_PRIORITY, bestCodec, codecUsable } from "./codec";
import { readPref, writePref } from "./prefs";
import { DEFAULT_PRESET, FPS, FPS_LEVELS, PRESETS, presetSettings, type PresetId } from "./presets";

/** 编码格式的默认选择：自动（按本机能力挑）或者指定一种 */
export type CodecChoice = Codec | "auto";

export interface ConnDefaults {
  /** 连上就播放对方的声音 */
  audio: boolean;
  /** 连上就把本机麦克风发给对方 */
  mic: boolean;
  /** 连上就打开音画同步 */
  avSync: boolean;
  /** 同步缓冲档位（毫秒，见 avsync.ts 的 BUFFER_LEVELS；0 = 关闭） */
  avBufferMs: number;
  /** 连上就请对方开防窥模式 */
  privacy: boolean;
  /** 连上时的画质预设 */
  preset: PresetId;
  /**
   * 连上时的编码格式：`"auto"` = 按本机解码能力挑压缩率最高的（还能随后随对端能力调整），
   * 具体格式 = 用户手选，连接后不再自动换（见 defaultQuality 里的 manualCodec）
   */
  codec: CodecChoice;
  /** 连上时的帧率：只有 60 / 90 / 120 三档，同时决定被控端虚拟显示器的刷新率 */
  fps: number;
  /** 选路偏好：自动 / 优先直连 / 仅中转（见 lib/api.ts 的 RoutePolicy） */
  route: RoutePolicy;
}

/** 存本机的键 */
const KEY = "airhand.conn";

export const DEFAULT_CONN: ConnDefaults = {
  audio: true,
  mic: false,
  avSync: false,
  avBufferMs: DEFAULT_BUFFER_MS,
  privacy: false,
  preset: DEFAULT_PRESET,
  codec: "auto",
  fps: FPS,
  route: "auto",
};

const isPreset = (v: unknown): v is PresetId => PRESETS.some((p) => p.id === v);
const isCodec = (v: unknown): v is Codec => CODEC_PRIORITY.some((c) => c === v);
const isCodecChoice = (v: unknown): v is CodecChoice => v === "auto" || isCodec(v);
const isRoute = (v: unknown): v is RoutePolicy => v === "auto" || v === "preferDirect" || v === "relayOnly";
/** 帧率只认 60 / 90 / 120 三档（见 presets.ts 的 FPS_LEVELS） */
const isFps = (v: unknown): v is number => FPS_LEVELS.some((f) => f === v);
const bool = (v: unknown, fallback: boolean) => (typeof v === "boolean" ? v : fallback);

/** 读「连接默认」：没存过、存坏了都按默认值来 */
export function loadConnDefaults(): ConnDefaults {
  const raw = readPref(KEY);
  if (!raw) return { ...DEFAULT_CONN };
  try {
    const p = JSON.parse(raw) as Partial<ConnDefaults>;
    return {
      audio: bool(p.audio, DEFAULT_CONN.audio),
      mic: bool(p.mic, DEFAULT_CONN.mic),
      avSync: bool(p.avSync, DEFAULT_CONN.avSync),
      avBufferMs: typeof p.avBufferMs === "number" ? clampBufferMs(p.avBufferMs) : DEFAULT_CONN.avBufferMs,
      privacy: bool(p.privacy, DEFAULT_CONN.privacy),
      preset: isPreset(p.preset) ? p.preset : DEFAULT_CONN.preset,
      codec: isCodecChoice(p.codec) ? p.codec : DEFAULT_CONN.codec,
      fps: isFps(p.fps) ? p.fps : DEFAULT_CONN.fps,
      route: isRoute(p.route) ? p.route : DEFAULT_CONN.route,
    };
  } catch {
    return { ...DEFAULT_CONN };
  }
}

/** 改一项（或几项）：存回本机，返回改完的整份 */
export function saveConnDefaults(patch: Partial<ConnDefaults>): ConnDefaults {
  const next = { ...loadConnDefaults(), ...patch };
  // 存本机：桌面版写 prefs.json（见 lib/prefs.ts——隐私模式下 localStorage 存不住，就是"改了 60 再开又变 120"
  // 的原因），网页版写 localStorage。存不了就只在这次有效
  writePref(KEY, JSON.stringify(next));
  return next;
}

/**
 * 连上一台电脑时的画质：设置里选的预设 + 设置里选的编码格式 + 设置里选的帧率。
 *
 * @param auto 本机探测下来「自动」该用哪种格式（调用方一般传 bestCodec(decoders)）
 * @param decoders 本机可解码的格式，用来判断手选的那一种现在还解不解得动
 *
 * 手选格式时务必带上 `manualCodec: true`：连上之后 session.ts 的 fitCodec() 会按对端能力
 * 重新挑格式并清掉手动标记，不置这个标记，用户的选择当场就被覆盖回「自动」的结果。
 */
export function defaultQuality(auto: Codec, decoders: Codec[] = []): QualitySettings {
  const conn = loadConnDefaults();
  const fallback = codecUsable(auto, decoders) ? auto : bestCodec(decoders);
  // 「自动」：交给本机能力挑，不置 manualCodec，连上后还能跟着对端换
  if (conn.codec === "auto") return presetSettings(conn.preset, fallback, conn.fps);
  // 手选：现在解不动了（比如换了浏览器、关了硬解）就退回「自动」，别让用户连上看到黑屏
  if (!codecUsable(conn.codec, decoders)) return presetSettings(conn.preset, fallback, conn.fps);
  return { ...presetSettings(conn.preset, conn.codec, conn.fps), manualCodec: true };
}
