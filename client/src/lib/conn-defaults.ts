// 「连接默认」：设置面板里选的那一份，是每次连上一台电脑时的起点
// （播放对方声音 / 发送本机麦克风 / 音画同步与缓冲 / 画质预设 / 防窥模式）。
//
// 和悬浮条里的开关不是一回事：悬浮条里改的只对这一次远程有效（见 lib/session.ts），
// 不写回这里；想改「以后每次连上都这样」就来设置里改。存在本机（localStorage），
// 和外观、语言这些本机偏好一样，不进 config.toml。
import type { Codec, QualitySettings, RoutePolicy } from "./api";
import { DEFAULT_BUFFER_MS, clampBufferMs } from "./avsync";
import { DEFAULT_PRESET, PRESETS, presetSettings, type PresetId } from "./presets";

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
  route: "auto",
};

const isPreset = (v: unknown): v is PresetId => PRESETS.some((p) => p.id === v);
const isRoute = (v: unknown): v is RoutePolicy => v === "auto" || v === "preferDirect" || v === "relayOnly";
const bool = (v: unknown, fallback: boolean) => (typeof v === "boolean" ? v : fallback);

/** 读「连接默认」：没存过、存坏了都按默认值来 */
export function loadConnDefaults(): ConnDefaults {
  let raw: string | null = null;
  try {
    raw = globalThis.localStorage?.getItem(KEY) ?? null;
  } catch {
    return { ...DEFAULT_CONN };
  }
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
      route: isRoute(p.route) ? p.route : DEFAULT_CONN.route,
    };
  } catch {
    return { ...DEFAULT_CONN };
  }
}

/** 改一项（或几项）：存回本机，返回改完的整份 */
export function saveConnDefaults(patch: Partial<ConnDefaults>): ConnDefaults {
  const next = { ...loadConnDefaults(), ...patch };
  try {
    globalThis.localStorage?.setItem(KEY, JSON.stringify(next));
  } catch {
    // 存不了（比如浏览器禁用了存储）：只在这次有效
  }
  return next;
}

/** 连上一台电脑时的画质：设置里选的预设 + 本机现在能解的编码格式 */
export function defaultQuality(codec: Codec): QualitySettings {
  return presetSettings(loadConnDefaults().preset, codec);
}
