// 「远程 · 共用」那 2 组设置：中转服务器（共用）/ 设备记忆（远程）。
//
// 这两组和上面 6 组不是一回事，所以单独一块、徽标也不同：
// * 中转服务器是这台电脑「控制别人」和「被别人控制」共用的同一个地址（改了两边都换过去）；
// * 设备记忆是控制端这边的记录——连过谁、下次直接点开，只在控制台里有用。
import { useState } from "react";
import { api } from "../../lib/api";
import { deviceTitle, fmtCode, sortDevices } from "../../lib/devices";
import { useT } from "../../lib/i18n";
import { forgetDevice } from "../../lib/actions";
import { store, useStore } from "../../lib/store";
import { IconPencil, OsIcon } from "../Icons";
import { ServerForm } from "../ServerPanel";
import { Group, GroupHint, Row } from "./Section";

// ───────────────────── 中转服务器（共用） ─────────────────────

/**
 * 中转服务器：地址和证书指纹。控制端和被控端共用这一份（config.toml），
 * 改完 Rust 会把两边都换过去，和控制端服务的连接会断开一下。
 */
export function ServerGroup() {
  const t = useT();
  const app = useStore((s) => s.app);
  const [editing, setEditing] = useState(false);
  return (
    <Group title={t("settings.section.server")} scope="shared">
      <GroupHint>{t("settings.serverHint")}</GroupHint>
      {app &&
        (editing && api.serverSettings ? (
          <ServerForm
            onCancel={() => setEditing(false)}
            onSaved={(cfg, changed) => {
              setEditing(false);
              if (changed) store.serverSwitched();
              store.setApp({ ...app, server: cfg.server, pinned: cfg.fingerprint !== "" });
            }}
          />
        ) : (
          <div className="am-row am-stack">
            <div className="am-row-line">
              <span className="am-label">{t("server.address")}</span>
              <span className="sp-tools">
                {!app.pinned && (
                  <span className="badge warn" title={t("server.unpinnedHint")}>
                    {t("server.unpinned")}
                  </span>
                )}
                {api.serverSettings && (
                  <button
                    className="chip-btn"
                    title={t("server.editHint")}
                    aria-label={t("server.editHint")}
                    onClick={() => setEditing(true)}
                  >
                    <IconPencil size={12} />
                    <span>{t("server.edit")}</span>
                  </button>
                )}
              </span>
            </div>
            <div className="sp-addr mono">{app.server}</div>
            <div className="am-hint">{t("server.hint")}</div>
          </div>
        ))}
    </Group>
  );
}

// ───────────────────── 设备记忆（远程） ─────────────────────

/** 设备记忆：连过的电脑记在配置文件里，下次「新建连接」里直接点开；这里能看能忘掉 */
export function DevicesGroup() {
  const t = useT();
  const list = useStore((s) => s.devices);
  const saved = useStore((s) => s.devicesSaved);
  // 只列最近 8 台：再多的在「新建连接」里翻，这里不铺一屏
  const shown = sortDevices(list).slice(0, 8);
  return (
    <Group title={t("settings.section.devices")} scope="remote">
      <GroupHint>{t(api.kind === "web" ? "settings.devices.web" : "settings.devices.hint")}</GroupHint>
      {shown.length === 0 ? (
        <Row label={t("settings.devices.title")}>
          <span className="muted small">{t("settings.devices.empty")}</span>
        </Row>
      ) : (
        shown.map((d) => (
          <div className="am-row" key={d.code}>
            <span className="settings-device">
              <span className="settings-device-icon">
                <OsIcon os={d.os} size={14} />
              </span>
              <span className="settings-device-text">
                <span className="am-value" title={deviceTitle(d)}>
                  {deviceTitle(d)}
                </span>
                <span className="muted small">{fmtCode(d.code)}</span>
              </span>
            </span>
            <button className="chip-btn" onClick={() => forgetDevice(d.code)}>
              {t("settings.devices.forget")}
            </button>
          </div>
        ))
      )}
      {list.length > shown.length && (
        <div className="am-row am-stack">
          <div className="am-hint">{t("settings.devices.more", { count: list.length - shown.length })}</div>
        </div>
      )}
      {/* 存不进配置文件时（比如配置文件所在目录没有写权限）就只在内存里，刷新后没了——说一声 */}
      {!saved && (
        <div className="am-row am-stack">
          <div className="am-hint">{t("settings.devices.unsaved")}</div>
        </div>
      )}
    </Group>
  );
}
