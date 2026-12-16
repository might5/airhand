// 「连接默认」这一组：每次连上一台电脑时的起点——声音、麦克风、音画同步与缓冲、画质预设、防窥模式。
//
// 怎么和悬浮条分工：
// * 这里 = 以后每次都这样（连接时按这里的值开）；
// * 画面右上角悬浮条里的开关 = 只对这次连着的这台电脑有效，改完不写回这里（见 lib/session.ts）。
// 值存在本机（lib/conn-defaults.ts 的 localStorage），不进 config.toml：这是控制台自己的偏好，
// 和外观、语言一样，跟着这台电脑走。
import { useState } from "react";
import { BUFFER_LEVELS } from "../../lib/avsync";
import { CODEC_PRIORITY, codecUsable } from "../../lib/codec";
import { loadConnDefaults, saveConnDefaults, type ConnDefaults } from "../../lib/conn-defaults";
import { RoutePreference } from "../Route";
import { api } from "../../lib/api";
import { useT } from "../../lib/i18n";
import { CODEC_LABEL, FPS_LEVELS, PRESETS, codecHint, presetDesc, presetName } from "../../lib/presets";
import { useStore } from "../../lib/store";
import { Group, GroupHint, Row, Toggle } from "./Section";

export function ConnGroup() {
  const t = useT();
  const [conn, setConn] = useState<ConnDefaults>(() => loadConnDefaults());
  // 本机探测到的可解码格式（App.tsx 里 supportedDecoders() 探完写进 store）。
  // 还没探完时只有 h264：那几个格式先灰着，探完自然会亮（见 lib/codec.ts）。
  const decoders = useStore((s) => s.decoders);
  // 改一项就存一项：这一组没有「保存」按钮，勾上就算数（和本机那几个开关一致）
  const set = (patch: Partial<ConnDefaults>) => setConn(saveConnDefaults(patch));

  return (
    <Group title={t("settings.section.conn")} scope="remote">
      <GroupHint>{t("settings.connHint")}</GroupHint>

      {/* 声音两行：连上就播放对方的声音 / 连上就把本机麦克风发过去 */}
      <Toggle
        label={t("settings.conn.audio")}
        hint={t("settings.conn.audioHint")}
        checked={conn.audio}
        onChange={(v) => set({ audio: v })}
      />
      <Toggle
        label={t("settings.conn.mic")}
        hint={t("settings.conn.micHint")}
        checked={conn.mic}
        onChange={(v) => set({ mic: v })}
      />

      {/* 音画同步与缓冲档位：和悬浮条里那两行是同一套档位（见 lib/avsync.ts），只是这里定的是默认值。
          缓冲只在打开同步时才有意义（关着的时候它是被忽略的值），所以跟着开关一起显隐 */}
      <Toggle
        label={t("session.avSync")}
        hint={t("session.avSyncHint")}
        checked={conn.avSync}
        onChange={(v) => set({ avSync: v })}
      />
      {conn.avSync && (
        <Row label={t("session.avBuffer")} hint={t("session.avBufferHint")}>
          <div className="segmented wrap" role="group" aria-label={t("session.avBuffer")}>
            {BUFFER_LEVELS.map((ms) => (
              <button
                key={ms}
                className={conn.avBufferMs === ms ? "active" : ""}
                aria-pressed={conn.avBufferMs === ms}
                onClick={() => set({ avBufferMs: ms })}
              >
                {ms === 0 ? t("session.avBufferOff") : t("session.avBufferLevel", { ms })}
              </button>
            ))}
          </div>
        </Row>
      )}

      {/* 防窥：连上就请对方把显示器全部熄掉。对方设置里不允许、或者装不上虚拟显示器的，连上时会在画面上提示 */}
      <Toggle
        label={t("settings.conn.privacy")}
        hint={t("settings.conn.privacyHint")}
        checked={conn.privacy}
        onChange={(v) => set({ privacy: v })}
      />

      {/* 画质：五档预设一行，下面是选中那档的摘要（分辨率 / 帧率 / 码率） */}
      <Row label={t("settings.conn.quality")} hint={presetDesc(conn.preset)}>
        <div className="segmented wrap" role="group" aria-label={t("settings.conn.quality")}>
          {PRESETS.map((p) => (
            <button
              key={p.id}
              className={conn.preset === p.id ? "active" : ""}
              aria-pressed={conn.preset === p.id}
              title={presetDesc(p.id)}
              onClick={() => set({ preset: p.id })}
            >
              {presetName(p.id)}
            </button>
          ))}
        </div>
      </Row>
      <div className="am-hint">{t("settings.conn.qualityHint")}</div>

      {/* 编码：自动就按本机解码能力挑压缩率最高的（和以前一样），也可以钉死一种。
          本机解不动的格式置灰——连上了也只会黑屏，不如不让人选；「自动」永远可选。 */}
      <Row
        label={t("settings.conn.codec")}
        hint={conn.codec === "auto" ? t("settings.conn.codecAutoHint") : codecHint(conn.codec)}
      >
        <div className="segmented wrap" role="group" aria-label={t("settings.conn.codec")}>
          <button
            className={conn.codec === "auto" ? "active" : ""}
            aria-pressed={conn.codec === "auto"}
            title={t("settings.conn.codecAutoHint")}
            onClick={() => set({ codec: "auto" })}
          >
            {t("settings.conn.codecAuto")}
          </button>
          {CODEC_PRIORITY.map((c) => {
            const ok = codecUsable(c, decoders);
            const why = t("quality.noDecoder");
            return (
              <button
                key={c}
                className={conn.codec === c ? "active" : ""}
                aria-pressed={conn.codec === c}
                disabled={!ok}
                title={ok ? codecHint(c) : why}
                aria-label={ok ? codecHint(c) : why}
                onClick={() => set({ codec: c })}
              >
                {CODEC_LABEL[c]}
              </button>
            );
          })}
        </div>
      </Row>
      <div className="am-hint">{t("settings.conn.codecHint")}</div>

      {/* 帧率：只有 60 / 90 / 120 三档，改一项就存。这个值同时决定被控端采集的节拍
          和虚拟显示器的刷新率（见 host/pipeline.rs 与 virtual_display 的 set_quality） */}
      <Row label={t("settings.conn.fps")}>
        <div className="segmented wrap" role="group" aria-label={t("settings.conn.fps")}>
          {FPS_LEVELS.map((f) => (
            <button
              key={f}
              className={conn.fps === f ? "active" : ""}
              aria-pressed={conn.fps === f}
              onClick={() => set({ fps: f })}
            >
              {t("settings.conn.fpsLevel", { fps: f })}
            </button>
          ))}
        </div>
      </Row>
      <div className="am-hint">{t("settings.conn.fpsHint")}</div>

      {/* 选路：自动 / 优先直连 / 仅中转。改的是下次连接和重连怎么选路，不打断当前会话 */}
      <RoutePreference value={conn.route} onChange={(route) => set({ route })} />
      <div className="am-hint">{t("route.apply")}</div>
      {/* 网页版的「直连」是服务器 ↔ 被控端之间的事，浏览器到服务器那一跳始终是中转，得说明白 */}
      {!api.settings && <div className="am-hint">{t("route.webNote")}</div>}
    </Group>
  );
}
