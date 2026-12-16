import type { Codec, QualitySettings } from "./api";
import { t } from "./i18n";

export type PresetId = "saver" | "balanced" | "smooth" | "hd" | "native";

export interface Preset {
  id: PresetId;
  settings: Omit<QualitySettings, "codec" | "fps">;
}

/**
 * 帧率档位：只有 60 / 90 / 120 三档，和虚拟显示器的刷新率一一对应（见「连接默认」里的帧率行）。
 * 控制端提的这个值同时决定被控端采集的节拍与虚拟屏的刷新率 —— 三处必须是同一套档位。
 */
export const FPS_LEVELS = [60, 90, 120] as const;

/** 默认帧率：取最高档，屏幕带不动时由被控端吸附到它能跑的那一档 */
export const FPS = 120;

/** 预设：从省流到原画。码率是上限，画面静止时几乎不占带宽。名称与说明见 i18n.ts 的 preset.* */
export const PRESETS: Preset[] = [
  { id: "saver", settings: { bitrateKbps: 1200, maxShort: 720, adaptive: true } },
  { id: "balanced", settings: { bitrateKbps: 4000, maxShort: 1080, adaptive: true } },
  { id: "smooth", settings: { bitrateKbps: 8000, maxShort: 1080, adaptive: true } },
  { id: "hd", settings: { bitrateKbps: 16000, maxShort: 1440, adaptive: true } },
  { id: "native", settings: { bitrateKbps: 30000, maxShort: 0, adaptive: true } },
];

export const DEFAULT_PRESET: PresetId = "balanced";

export const presetName = (id: PresetId) => t(`preset.${id}`);
export const presetDesc = (id: PresetId) => t(`preset.${id}.desc`);
export const codecHint = (c: Codec) => t(`codec.hint.${c}`);

/**
 * 按预设 + 编码格式 + 帧率拼一份完整设置。
 *
 * 帧率是可选的第三参：不传就按默认档（FPS = 120）。调用方务必把用户选的那一档传进来，
 * 否则切一次预设就把帧率打回默认了（见 QualityPanel / ConnGroup）。
 */
export function presetSettings(id: PresetId, codec: Codec, fps: number = FPS): QualitySettings {
  const p = PRESETS.find((p) => p.id === id) ?? PRESETS[1];
  return { ...p.settings, fps, codec };
}

/** 判断当前设置是否与某个预设一致（帧率是独立维度，不参与判断） */
export function matchPreset(s: QualitySettings): PresetId | null {
  const p = PRESETS.find(
    (p) => p.settings.bitrateKbps === s.bitrateKbps && p.settings.maxShort === s.maxShort,
  );
  return p?.id ?? null;
}

export const CODEC_LABEL: Record<Codec, string> = {
  h264: "H264",
  h265: "H265",
  av1: "AV1",
};

/** 信息栏编码标签的软硬标识：硬解 `H/W`（橙色高亮），软解 `S/W`（次要色）。 */
export function codecMark(hardware: boolean): string {
  return hardware ? "H/W" : "S/W";
}
