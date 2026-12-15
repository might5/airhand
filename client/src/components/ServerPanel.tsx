// 中转服务器：标签栏右侧那个状态胶囊（ServerIndicator），点开是它的详情（ServerPanel）。
//
// 桌面版在这里改服务器地址和证书指纹（ServerForm）：连不上服务器时用户首先会点开的就是它。
// 设置面板里的「中转服务器」一组用的也是这里的 ServerForm 和同一份 store（见 settings/RemoteGroups.tsx）。
//
// 以前这些和设置菜单挤在一个文件里（components/AppMenu.tsx）；设置改成画面中央的面板之后，
// 主菜单没有了，服务器详情单独一块，两边各自点开、互斥（store 的 openMenu）。
import { useEffect, useId, useState } from "react";
import { api, toProblem, type Problem, type ServerConfig } from "../lib/api";
import { useMenu } from "../lib/menu";
import { useT } from "../lib/i18n";
import { problemText } from "../lib/messages";
import { normalizeFingerprint, validServer } from "../lib/server-config";
import { serverStatus, store, useStore } from "../lib/store";
import { IconPencil, IconServer, IconWarn } from "./Icons";
import { Popover } from "./Popover";

/** 标签栏右侧的服务器状态：一直写着是什么状态；点一下在它下面打开服务器的详情 */
export function ServerIndicator() {
  const t = useT();
  const status = useStore(serverStatus);
  const server = useStore((s) => s.server);
  const app = useStore((s) => s.app);
  const { open, close, toggle } = useMenu("app:server");
  const label = t(`server.${server.state}`);
  return (
    <div className="menu-anchor">
      {/* 这颗也是标题栏里的原生玻璃键，只是内容换成「圆点 + 文字」：data-native-text 给出
          网页当前显示的那段字，圆点 / 文字的颜色由 nativeTitleButtons.ts 从计算样式里读，
          原生按同一套玻璃底画成胶囊（形状、内距、悬停提亮全部来自 AppKit）。 */}
      <button
        className={`server-ind ${status} ${server.state === "connecting" ? "trying" : ""} ${open ? "on" : ""}`}
        data-native-btn="server-status"
        data-native-text={t(`server.short.${status}`)}
        title={`${t("server.title")} · ${label}${app && server.state === "connected" ? ` · ${app.server}` : ""}`} aria-label={`${t("server.title")} · ${label}${app && server.state === "connected" ? ` · ${app.server}` : ""}`}
        aria-expanded={open}
        onClick={toggle}
      >
        <span className="dot" />
        <span className="server-ind-text">{t(`server.short.${status}`)}</span>
      </button>
      {open && <ServerPanel onClose={close} />}
    </div>
  );
}

export function ServerPanel({ onClose }: { onClose: () => void }) {
  const t = useT();
  const status = useStore(serverStatus);
  const server = useStore((s) => s.server);
  const problem = useStore((s) => s.serverProblem);
  const switching = useStore((s) => s.switchingServer);
  const app = useStore((s) => s.app);
  const [editing, setEditing] = useState(false);
  // 刚换了服务器设置、和控制端服务断开的那一下也写"正在连接"
  const state = switching && server.state === "disconnected" ? "connecting" : server.state;
  return (
    <Popover className="server-panel" onClose={onClose}>
      <div className="sp-head">
        <span className={`sp-icon ${status}`}>
          <IconServer size={18} />
        </span>
        <div className="sp-head-text">
          <div className="pop-title">{t("server.title")}</div>
          <div className={`sp-state ${status}`}>
            <span className="dot" />
            {t(`server.${state}`)}
          </div>
        </div>
      </div>

      {problem && status !== "connected" && (
        <div className="error-box left" role="alert">
          <IconWarn size={15} />
          <span>
            {problemText(problem)}
            <span className="block sp-retry">{t(server.state === "connecting" ? "server.retrying" : "server.retryLater")}</span>
          </span>
        </div>
      )}

      {app && editing && api.serverSettings ? (
        <ServerForm
          onCancel={() => setEditing(false)}
          onSaved={(cfg, changed) => {
            setEditing(false);
            if (changed) store.serverSwitched();
            store.setApp({ ...app, server: cfg.server, pinned: cfg.fingerprint !== "" });
          }}
        />
      ) : (
        app && (
          <div className="sp-field">
            <div className="am-row-line">
              <span className="am-label">{t("server.address")}</span>
              <span className="sp-tools">
                {!app.pinned && (
                  <span className="badge warn" title={t("server.unpinnedHint")}>
                    {t("server.unpinned")}
                  </span>
                )}
                {api.serverSettings && (
                  <button className="chip-btn" title={t("server.editHint")} aria-label={t("server.editHint")} onClick={() => setEditing(true)}>
                    <IconPencil size={12} />
                    <span>{t("server.edit")}</span>
                  </button>
                )}
              </span>
            </div>
            <div className="sp-addr mono">{app.server}</div>
          </div>
        )
      )}

      {!editing && <p className="sp-hint">{t("server.hint")}</p>}
    </Popover>
  );
}

/**
 * 改服务器地址和证书指纹（桌面版）。规则和 Rust 的一样（见 server-config.ts），填得不对时就在输入框下面说明、不让保存。
 * 保存后 Rust 写进 config.toml，本机的被控端和控制台马上换过去；`changed`：设置变了（和控制端服务的连接会断开一下）
 */
export function ServerForm({ onCancel, onSaved }: { onCancel: () => void; onSaved: (cfg: ServerConfig, changed: boolean) => void }) {
  const t = useT();
  const settings = api.serverSettings!;
  const [cfg, setCfg] = useState<ServerConfig | null>(null);
  const [address, setAddress] = useState("");
  const [fingerprint, setFingerprint] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Problem | null>(null);
  const addressId = useId();
  const fpId = useId();

  useEffect(() => {
    let live = true;
    settings.get().then(
      (c) => {
        if (!live) return;
        setCfg(c);
        setAddress(c.server);
        setFingerprint(c.fingerprint);
      },
      (e) => live && setError(toProblem(e)),
    );
    return () => {
      live = false;
    };
  }, [settings]);

  if (!cfg) {
    return error ? (
      <div className="error-box left" role="alert">
        <IconWarn size={15} />
        <span>{problemText(error)}</span>
      </div>
    ) : (
      <div className="sp-loading">
        <span className="spinner tiny" />
      </div>
    );
  }

  const addressOk = validServer(address);
  const fp = normalizeFingerprint(fingerprint);
  const changed = address.trim() !== cfg.server || fp !== cfg.fingerprint;
  const isDefault = address.trim() === cfg.defaultServer && fp === cfg.defaultFingerprint;
  // 没有固定指纹、还是这个服务器时，给看第一次连接时记住的证书（可以和服务器日志对一下，一键固定）
  const remembered = !fp && address.trim() === cfg.server ? cfg.remembered : null;
  const canSave = addressOk && fp !== null && changed && !busy;

  const save = async () => {
    if (!canSave || fp === null) return;
    setBusy(true);
    setError(null);
    try {
      const next = await settings.set(address.trim(), fp);
      onSaved(next, next.server !== cfg.server || next.fingerprint !== cfg.fingerprint);
    } catch (e) {
      setError(toProblem(e));
      setBusy(false);
    }
  };

  return (
    <form
      className="sp-form"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <div className="sp-field">
        <label className="am-label" htmlFor={addressId}>
          {t("server.address")}
        </label>
        <input
          id={addressId}
          className={`sp-input mono ${address.trim() && !addressOk ? "invalid" : ""}`}
          value={address}
          placeholder={cfg.defaultServer}
          spellCheck={false}
          autoComplete="off"
          autoCapitalize="off"
          autoFocus
          disabled={busy}
          onChange={(e) => setAddress(e.target.value)}
        />
        {address.trim() && !addressOk && <div className="sp-invalid">{t("server.invalidAddress")}</div>}
      </div>

      <div className="sp-field">
        <label className="am-label" htmlFor={fpId}>
          {t("server.fingerprint")} <span className="sp-optional">{t("server.optional")}</span>
        </label>
        <textarea
          id={fpId}
          className={`sp-input mono ${fp === null ? "invalid" : ""}`}
          rows={2}
          value={fingerprint}
          placeholder={t("server.fingerprintPlaceholder")}
          spellCheck={false}
          autoComplete="off"
          autoCapitalize="off"
          disabled={busy}
          onChange={(e) => setFingerprint(e.target.value)}
          // 指纹里没有换行：回车和地址栏一样是保存
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void save();
            }
          }}
        />
        {fp === null ? (
          <div className="sp-invalid">{t("server.invalidFingerprint")}</div>
        ) : (
          <div className="am-hint">{t(fp ? "server.pinnedHint" : "server.unpinnedEditHint")}</div>
        )}
        {remembered && (
          <div className="sp-remembered">
            <div className="am-row-line">
              <span>{t("server.remembered")}</span>
              <button type="button" className="text-btn" disabled={busy} onClick={() => setFingerprint(remembered)}>
                {t("server.pinRemembered")}
              </button>
            </div>
            <div className="mono">{remembered}</div>
          </div>
        )}
      </div>

      <div className="am-hint">{t("server.applyHint")}</div>

      {error && (
        <div className="error-box left" role="alert">
          <IconWarn size={15} />
          <span>{problemText(error)}</span>
        </div>
      )}

      <div className="sp-actions">
        {!isDefault && (
          <button
            type="button"
            className="text-btn"
            title={t("server.useDefaultHint")} aria-label={t("server.useDefaultHint")}
            disabled={busy}
            onClick={() => {
              setAddress(cfg.defaultServer);
              setFingerprint(cfg.defaultFingerprint);
            }}
          >
            {t("server.useDefault")}
          </button>
        )}
        <span className="sp-spacer" />
        <button type="button" className="ghost-btn small" disabled={busy} onClick={onCancel}>
          {t("confirm.cancel")}
        </button>
        <button type="submit" className="primary-btn small" disabled={!canSave}>
          {busy && <span className="spinner tiny" />}
          {t("server.save")}
        </button>
      </div>
    </form>
  );
}
