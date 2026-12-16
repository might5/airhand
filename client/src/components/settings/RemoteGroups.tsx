// 「远程 · 共用」那几组设置：连接默认、中转服务器（共用）、设备记忆（远程）。
//
// 这两组和上面 6 组不是一回事，所以单独一块、徽标也不同：
// * 中转服务器是这台电脑「控制别人」和「被别人控制」共用的同一个地址（改了两边都换过去）；
// * 设备记忆是控制端这边的记录——连过谁、下次直接点开，只在控制台里有用。
import { Fragment, useEffect, useState } from "react";
import { api } from "../../lib/api";
import { deviceKey, deviceTitle, fmtCode, sortDevices } from "../../lib/devices";
import { useT } from "../../lib/i18n";
import { forgetDevice } from "../../lib/actions";
import { store, useStore } from "../../lib/store";
import { closeDismiss } from "../../lib/dismiss";
import { forgetPassword, passwordStored, savePassword } from "../../lib/unlock";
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

/**
 * 设备记忆：连过的电脑记在配置文件里，下次「新建连接」里直接点开；这里能看、能忘掉，
 * 也能逐台管理「远程解锁」用的密码（以前只能连上以后在鼠标菜单里点，现在收拢到这台电脑这一行下）。
 * 密码本身不进配置文件：桌面版在系统凭据库（macOS 钥匙串 / Windows DPAPI），网页版在浏览器的加密库里，
 * 键都绑着对方的公钥指纹，所以这里只能按设备一台一台改。
 */
export function DevicesGroup() {
  const t = useT();
  const list = useStore((s) => s.devices);
  const saved = useStore((s) => s.devicesSaved);
  // 只列最近 8 台：再多的在「新建连接」里翻，这里不铺一屏
  const shown = sortDevices(list).slice(0, 8);
  // 正在连着的会话（「解锁」只对连着的这一台、而且要在当前标签上才有意义：解锁弹窗画在会话视图里）
  const sessions = useStore((s) => s.sessions);
  const view = useStore((s) => s.view);
  /** 正在编辑密码的那台（deviceKey：有控制码按控制码，按地址直连过的按地址）；null = 都收着 */
  const [editing, setEditing] = useState<string | null>(null);
  const [pw, setPw] = useState("");
  /** 每台电脑存过密码没有（按对方公钥指纹问一次凭据库） */
  const [stored, setStored] = useState<Record<string, boolean>>({});
  /** 上一次操作的结果，显示在那一台下面 */
  const [note, setNote] = useState<{ id: string; text: string } | null>(null);

  // 列表变了（连了新机器、忘了旧机器）就重新问一遍
  const keySig = shown.map((d) => `${deviceKey(d)}:${d.hostKey ?? ""}`).join(",");
  useEffect(() => {
    let alive = true;
    const known = shown.filter((d) => d.hostKey);
    void Promise.all(known.map(async (d) => [d.code, await passwordStored(d.hostKey)] as const)).then((rows) => {
      if (alive) setStored(Object.fromEntries(rows));
    });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只跟着「哪几台、公钥变没变」走
  }, [keySig]);

  const close = () => {
    setEditing(null);
    setPw("");
    setNote(null);
  };

  const save = async (id: string, hostKey: string | null) => {
    if (pw === "") return;
    const ok = await savePassword(hostKey, pw);
    setPw("");
    if (!ok) {
      // 网页版没开启本地加密库、或者系统钥匙串拒绝了这一次写入
      setNote({
        id,
        text: t("settings.devices.unlockFailed", {
          detail: t(api.kind === "web" ? "settings.devices.unlockWebDetail" : "settings.devices.unlockKeychainDetail"),
        }),
      });
      return;
    }
    setStored((v) => ({ ...v, [id]: true }));
    setNote({ id, text: t("settings.devices.unlockSaved") });
    setEditing(null);
  };

  const clear = async (id: string, hostKey: string | null) => {
    await forgetPassword(hostKey);
    setStored((v) => ({ ...v, [id]: false }));
    setPw("");
    setEditing(null);
    setNote({ id, text: t("settings.devices.unlockCleared") });
  };

  return (
    <Group title={t("settings.section.devices")} scope="remote">
      <GroupHint>{t(api.kind === "web" ? "settings.devices.web" : "settings.devices.hint")}</GroupHint>
      {shown.length === 0 ? (
        <Row label={t("settings.devices.title")}>
          <span className="muted small">{t("settings.devices.empty")}</span>
        </Row>
      ) : (
        shown.map((d) => {
          const id = deviceKey(d);
          // 按地址直连过的没有控制码：这一行就用地址顶上（见 lib/devices 的 keyOf / deviceTitle）
          const sub = fmtCode(d.code) || (d.address ?? "").trim();
          const open = editing === id;
          const has = stored[id] ?? false;
          // 这台电脑的会话允许远程解锁、而且正连着：给一颗「解锁」按钮（原来在鼠标菜单里）
          const live = sessions.find((x) => (d.code ? x.code === d.code : x.direct === (d.address ?? "").trim()) && x.unlockable) ?? null;
          const liveHere = live !== null && live.id === view;
          return (
            <Fragment key={id}>
              <div className="am-row">
                <span className="settings-device">
                  <span className="settings-device-icon">
                    <OsIcon os={d.os} size={14} />
                  </span>
                  <span className="settings-device-text">
                    <span className="am-value" title={deviceTitle(d)}>
                      {deviceTitle(d)}
                    </span>
                    <span className="muted small">
                      {sub}
                      {has && ` · ${t("settings.devices.unlockSet")}`}
                    </span>
                  </span>
                </span>
                <span className="sp-tools">
                  {/* 解锁屏幕：原来是鼠标菜单里的一项，挪到这台电脑这一行；只在正连着、且允许解锁时出现 */}
                  {live && (
                    <button
                      className="chip-btn"
                      disabled={!liveHere}
                      title={liveHere ? t("settings.devices.unlockNowHint") : t("settings.devices.unlockNowFar")}
                      onClick={() => {
                        // 设置面板让开，解锁弹窗才看得见（弹窗画在会话视图里）
                        closeDismiss("settings-panel");
                        live.askUnlock(null);
                      }}
                    >
                      {t("settings.devices.unlockNow")}
                    </button>
                  )}
                  {/* 远程解锁的密码：一台一行，点开来改（也在这里清除） */}
                  <button
                    className={`chip-btn ${open ? "accent" : ""}`}
                    title={d.hostKey ? t("settings.devices.unlockHint") : t("settings.devices.unlockNoKey")}
                    disabled={!d.hostKey}
                    onClick={() => {
                      if (open) close();
                      else {
                        setEditing(id);
                        setPw("");
                        setNote(null);
                      }
                    }}
                  >
                    {t("settings.devices.unlock")}
                  </button>
                  <button className="chip-btn" onClick={() => forgetDevice({ code: d.code, address: d.address })}>
                    {t("settings.devices.forget")}
                  </button>
                </span>
              </div>

              {/* 展开的编辑区：一行密码输入 + 保存 / 清除，下面一行小字说明存在哪里 */}
              {open && (
                <div className="am-row am-stack device-unlock">
                  <div className="am-row-line">
                    <input
                      className="sp-input"
                      type="password"
                      autoFocus
                      value={pw}
                      placeholder={t("settings.devices.unlockPlaceholder")}
                      onChange={(e) => {
                        setPw(e.target.value);
                        setNote(null);
                      }}
                      onKeyDown={(e) => {
                        e.stopPropagation();
                        if (e.key === "Enter") void save(id, d.hostKey);
                        else if (e.key === "Escape") close();
                      }}
                    />
                    <button className="chip-btn accent" disabled={pw === ""} onClick={() => void save(id, d.hostKey)}>
                      {t("settings.devices.unlockSave")}
                    </button>
                    <button className="chip-btn" disabled={!has} onClick={() => void clear(id, d.hostKey)}>
                      {t("settings.devices.unlockClear")}
                    </button>
                  </div>
                  <div className="am-hint">{note && note.id === id ? note.text : t("settings.devices.unlockHint")}</div>
                </div>
              )}
            </Fragment>
          );
        })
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
