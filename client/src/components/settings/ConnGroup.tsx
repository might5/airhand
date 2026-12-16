// 「连接默认」这一组：每次连上一台电脑时的起点——声音、麦克风、音画同步与缓冲、画质预设、防窥模式。
//
// 怎么和悬浮条分工：
// * 这里 = 以后每次都这样（连接时按这里的值开）；
// * 画面右上角悬浮条里的开关 = 只对这次连着的这台电脑有效，改完不写回这里（见 lib/session.ts）。
// 值存在本机（lib/conn-defaults.ts 的 localStorage），不进 config.toml：这是控制台自己的偏好，
// 和外观、语言一样，跟着这台电脑走。
import { useState } from "react";
import { BUFFER_LEVELS } from "../../lib/avsync";
import { loadConnDefaults, saveConnDefaults, type ConnDefaults } from "../../lib/conn-defaults";
import { RoutePreference } from "../Route";
import { api } from "../../lib/api";
import { useT } from "../../lib/i18n";
import { PRESETS, presetDesc, presetName } from "../../lib/presets";
import { Group, GroupHint, Row, Toggle } from "./Section";

export function ConnGroup() {
  const t = useT();
  const [conn, setConn] = useState<ConnDefaults>(() => loadConnDefaults());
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

      {/* 音画同步与缓冲档位：和悬浮条里那两行是同一套档位（见 lib/avsync.ts），只是这里定的是默认值 */}
      <Toggle
        label={t("session.avSync")}
        hint={t("session.avSyncHint")}
        checked={conn.avSync}
        onChange={(v) => set({ avSync: v })}
      />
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

      {/* 选路：自动 / 优先直连 / 仅中转。改的是下次连接和重连怎么选路，不打断当前会话 */}
      <RoutePreference value={conn.route} onChange={(route) => set({ route })} />
      <div className="am-hint">{t("route.apply")}</div>
      {/* 网页版的「直连」是服务器 ↔ 被控端之间的事，浏览器到服务器那一跳始终是中转，得说明白 */}
      {!api.settings && <div className="am-hint">{t("route.webNote")}</div>}
    </Group>
  );
}
