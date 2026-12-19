import { useId } from "react";
import type { Codec, QualitySettings } from "../lib/api";
import { useT } from "../lib/i18n";
import { CODEC_PRIORITY, codecUsable } from "../lib/codec";
import { ENHANCE_LEVELS } from "../lib/enhance";
import {
  CODEC_LABEL,
  FPS_LEVELS,
  PRESETS,
  codecHint,
  matchPreset,
  presetDesc,
  presetName,
  presetSettings,
} from "../lib/presets";
import type { RemoteSession } from "../lib/session";
import { store, useSession, useStore } from "../lib/store";
import { IconFit, IconInfo } from "./Icons";
import { Popover } from "./Popover";

/**
 * 分辨率上限与码率都由预设决定（见 lib/presets.ts）：面板上不再单独给分档与滑块，
 * 免得和上面那排预设互相打架（选了「高清」还留着一条自己能拖的码率，谁说了算说不清）。
 */
export const fmtKbps = (k: number) =>
  k >= 1000 ? `${(k / 1000).toFixed(k >= 10000 ? 0 : 1)} Mbps` : `${Math.round(k)} kbps`;

/**
 * 左边一列的名称。有说明的带一个 ⓘ，鼠标停在名称上显示说明：说明文字不再平铺在面板里，窗口矮时也放得下。
 * `htmlFor`：点名称就切换右边的开关
 */
function Label({ text, hint, htmlFor }: { text: string; hint?: string; htmlFor?: string }) {
  return (
    <label className="qp-label" title={hint} htmlFor={htmlFor}>
      {text}
      {hint && <IconInfo size={12} />}
    </label>
  );
}

/**
 * 画质面板：预设一行，下面是发给对方的各项设置（左名称 / 右控件，一项一行），最后是只影响本机显示的画面增强
 * （光标怎么显示在工具栏的鼠标菜单里，见 SessionView）。
 * 标题与底部的编码器信息固定，中间放不下时滚动（高度上限见 Popover 的 --pop-max-h）
 */
export function QualityPanel({
  s,
  onClose,
  embed = false,
}: {
  s: RemoteSession;
  onClose: () => void;
  /** 嵌在别的菜单里（工具栏那颗「声音与画质」按钮）时不套弹层外壳，只出内容 */
  embed?: boolean;
}) {
  const t = useT();
  useSession(s);
  const decoders = useStore((st) => st.decoders);
  const enhance = useStore((st) => st.enhance);
  const adaptiveResId = useId();
  const hidpiId = useId();
  const adaptiveMode = useStore((st) => st.adaptiveMode);
  const hidpiRes = useStore((st) => st.hidpiRes);
  // 对端会不会按这边窗口重建显示器（见 session 的 `adaptiveHost`）：macOS 和 Windows 会。
  // 连 Linux / 手机时这一行置灰——调它对面尺寸一点不变，留着能点只会让人以为功能坏了
  const canAdaptive = s.adaptiveHost;
  const adaptiveHint = canAdaptive ? t("quality.adaptiveResHint") : t("quality.adaptiveResUnsupported");
  const cur = s.settings;
  const preset = matchPreset(cur);

  const apply = (patch: Partial<QualitySettings>) => s.updateSettings({ ...s.settings, ...patch });
  const codecOk = (c: Codec) => codecUsable(c, decoders, s.hostCodecs);
  // 高亮对方实际在用的格式（与工具栏一致）：请求的格式对方建不起来时会回退到 H.264
  const activeCodec = s.encoder?.codec ?? cur.codec;
  const encoderLine =
    s.encoder &&
    t("quality.encoder", {
      name: s.encoder.name,
      kind: s.encoder.hardware ? t("quality.hardware") : t("quality.software"),
      size: `${s.encoder.width}×${s.encoder.height}`,
    });

  const body = (
    <>
      <div className="qp-head pop-title">{t("quality.title")}</div>

      <div className="qp-body">
        {/* 预设一行（五档，不再常驻一颗禁用的「自定义」）：说明只给选中的那一档留一行摘要，
            其余收在按钮的悬停提示里 —— 和 iOS 那颗「声音与画质」面板同一套形态 */}
        <div className="qp-preset">
          <div className="segmented" role="group" aria-label={t("quality.preset")}>
            {/* 帧率是独立维度（在「连接默认」里选），切预设必须把当前值带上，否则会被打回默认档 */}
            {PRESETS.map((p) => (
              <button
                key={p.id}
                className={preset === p.id ? "active" : ""}
                title={presetDesc(p.id)} aria-label={presetDesc(p.id)}
                onClick={() => s.updateSettings(presetSettings(p.id, cur.codec, cur.fps))}
              >
                {presetName(p.id)}
              </button>
            ))}
            {/* 「自定义」不是第六档：码率/分辨率在别处被改过（旧会话、连接默认）而对不上任何预设时，这时才显示 */}
            {preset === null && (
              <button className="active" disabled>
                {t("quality.custom")}
              </button>
            )}
          </div>
          <div className="qp-preset-note">{preset ? presetDesc(preset) : t("quality.customNote")}</div>
        </div>

        <div className="qp-grid">
          {/* 控制端的选择（不随连接保存，见 store.ts）：对方补屏用的虚拟显示器按这个窗口的大小建。
              开 = 窗口一变就重排（自动）；关 = 手动，点下面那颗按钮才重排。
              对端不是 macOS / Windows 时置灰（见 `adaptiveHost`）：对面不会按它重建屏 */}
          <Label text={t("quality.adaptiveRes")} hint={adaptiveHint} htmlFor={adaptiveResId} />
          <input
            id={adaptiveResId}
            type="checkbox"
            className="switch"
            title={adaptiveHint}
            aria-label={t("quality.adaptiveRes")}
            checked={adaptiveMode === "auto"}
            disabled={!canAdaptive}
            onChange={(e) => store.setAdaptiveMode(e.target.checked ? "auto" : "manual")}
          />

          {/* 手动模式专用的那一行：点一下才按当前窗口重排对方的虚拟屏。
              过场进行中也不锁死（以前 `s.resizing` 时会禁用）：点了没反应反而让人以为按钮坏了，
              连点最多是把同一个尺寸再报一遍，被控端认得出来。
              对端不会重建屏时这一行不出现（见 `adaptiveHost`） */}
          {canAdaptive && adaptiveMode === "manual" && (
            <>
              <span />
              <button
                className="qp-fit-btn"
                title={t("quality.fitWindowHint")} aria-label={t("quality.fitWindowHint")}
                disabled={s.state !== "live"}
                onClick={() => s.fitWindow()}
              >
                <IconFit size={14} />
                {s.resizing ? t("quality.fitWindowSending") : t("quality.fitWindow")}
              </button>
            </>
          )}

          {/* 帧率：只有 60 / 90 / 120 三档（见 presets 的 FPS_LEVELS），和对方虚拟显示器的刷新率是同一套档位。
              改这里只动本次远程（「连接默认」在设置面板里），和上面几项一样是重发一次设置 */}
          <Label text={t("quality.fps")} hint={t("quality.fpsHint")} />
          <div className="segmented" role="group" aria-label={t("quality.fps")}>
            {FPS_LEVELS.map((f) => (
              <button
                key={f}
                className={cur.fps === f ? "active" : ""}
                aria-pressed={cur.fps === f}
                onClick={() => apply({ fps: f })}
              >
                {t("settings.conn.fpsLevel", { fps: f })}
              </button>
            ))}
          </div>

          {/* 补屏清不清楚由用户定（见 store 的 hidpiRes）：2 倍屏字大又清楚，但不是每块屏都吃得消 */}
          <Label text={t("quality.hidpiRes")} hint={t("quality.hidpiResHint")} htmlFor={hidpiId} />
          <input
            id={hidpiId}
            type="checkbox"
            className="switch"
            checked={hidpiRes}
            onChange={(e) => store.setHidpiRes(e.target.checked)}
          />

          <Label text={t("quality.codec")} />
          <div className="segmented">
            {CODEC_PRIORITY.map((c) => {
              const ok = codecOk(c);
              const why = !decoders.includes(c) ? t("quality.noDecoder") : t("quality.noEncoder");
              return (
                <button
                  key={c}
                  className={activeCodec === c ? "active" : ""}
                  disabled={!ok}
                  onClick={() => apply({ codec: c, manualCodec: true })}
                  title={ok ? codecHint(c) : why} aria-label={ok ? codecHint(c) : why}
                >
                  {CODEC_LABEL[c]}
                </button>
              );
            })}
          </div>

          {/* 本机显示的偏好，不发给对方；所有连接通用（见 store.ts） */}
          <div className="qp-section">{t("quality.local")}</div>
          <Label text={t("quality.enhance")} hint={t("quality.enhance.hint")} />
          <div className="segmented">
            {ENHANCE_LEVELS.map((l) => (
              <button key={l} className={enhance === l ? "active" : ""} onClick={() => store.setEnhance(l)}>
                {t(`quality.enhance.${l}`)}
              </button>
            ))}
          </div>
        </div>
      </div>

      {encoderLine && (
        <div className="qp-foot" title={encoderLine}>
          {encoderLine}
        </div>
      )}
    </>
  );

  if (embed) return <div className="quality-panel embed">{body}</div>;
  return (
    // 「更多」面板也是功能层的一块弹层：材质由玻璃层统一给（外面的 Popover 已经接了
    // 原生玻璃与让位，见 lib/nativeGlass.ts），这里不再自己叠任何背景/描边。
    <Popover className="quality-panel" onClose={onClose}>
      {body}
    </Popover>
  );
}
