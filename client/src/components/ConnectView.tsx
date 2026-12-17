// 新建连接标签：输入控制码连接；下面是"我的设备"（连接过的电脑，保存在 config.toml 里），点一下就连。
//
// 输入的内容放在 store 里（Draft），切到别的标签再回来时还在。
import { useEffect, useRef, useState } from "react";
import type { SavedDevice } from "../lib/api";
import { fmtCode, forgetDevice, openSession, renameDevice, resetDraft, restoreDevice } from "../lib/actions";
import { canConnect, deviceKey, deviceTitle, matchDevice, relativeTime } from "../lib/devices";
import { getLang, useT } from "../lib/i18n";
import { problemText, sessionStateText } from "../lib/messages";
import { bestCodec } from "../lib/codec";
import { defaultQuality } from "../lib/conn-defaults";
import type { RemoteSession } from "../lib/session";
import { store, useSession, useStore, type Draft } from "../lib/store";
import { DeviceThumb, IconBolt, IconClose, IconMonitor, IconPencil, IconSearch, IconWarn } from "./Icons";

/** 这些问题要用户输入配对码（对方的身份变了也是：重新配对才认新的身份） */
const PAIRING_PROBLEMS = new Set(["pairingRequired", "pairingFailed", "pairingUnavailable", "hostKeyChanged"]);

export function ConnectView() {
  const t = useT();
  const draft = useStore((s) => s.draft);
  const server = useStore((s) => s.server);
  const serverProblem = useStore((s) => s.serverProblem);
  const decoders = useStore((s) => s.decoders);
  const devices = useStore((s) => s.devices);
  const inputs = useRef<(HTMLInputElement | null)[]>([]);

  // 新建连接标签总是有的时候才显示这一页；万一没有（例如状态不一致），补一个
  useEffect(() => {
    if (!draft) store.newTab();
  }, [draft]);

  const busy = draft?.busy ?? false;
  const error = draft?.error ?? null;

  // 打开这一页时光标放在第一个还没填的格子里
  useEffect(() => {
    const digits = store.get().draft?.digits ?? [];
    const i = digits.findIndex((d) => !d);
    inputs.current[i < 0 ? 5 : i]?.focus();
    // 只在挂载时定位：之后由用户自己点
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    // 要配对码时光标留在配对码里
    if (!busy && error && !PAIRING_PROBLEMS.has(error.kind)) inputs.current[5]?.focus();
  }, [busy, error]);

  if (!draft) return null;
  const { pairing } = draft;
  // store 里没满六格时补回空格，免得少画几格
  const digits = draft.digits.length === 6 ? draft.digits : ["", "", "", "", "", ""];
  // 还不知道对方支持什么：先按本机能解码的选，连上后会按双方都支持的重新选（见 RemoteSession.fitCodec）；
  // 设置里手选了格式的就在 defaultQuality 里用那一种（decoders 传进去判断还解不解得动）
  const codec = bestCodec(decoders);
  const quality = defaultQuality(codec, decoders);
  const code = digits.join("");
  // 能不能连：输够了六位控制码（且不以 0 开头，见 lib/devices.canConnect）
  const ready = canConnect(code);
  const online = server.state === "connected";
  // 输入的是我的设备里的：告诉用户是哪台
  const known = canConnect(code) ? devices.find((d) => d.code === code) : undefined;

  // 对方要配对码（或者已经粘贴 / 输入了配对码）：显示配对码一栏
  const pairingProblem = error && PAIRING_PROBLEMS.has(error.kind);
  const showPairing = pairingProblem || pairing.length > 0;
  const pairingReady = /^\d{6}$/.test(pairing);

  const setFrom = (start: number, text: string) => {
    const only = text.replace(/\D/g, "");
    if (!only) return;
    const next = [...digits];
    let i = start;
    let used = 0;
    for (const ch of only) {
      if (i > 5) break;
      next[i++] = ch;
      used++;
    }
    // 一次粘贴了控制码和配对码（12 位）：后面 6 位是配对码
    const rest = only.slice(used);
    const patch: Partial<Draft> = { digits: next, error: null };
    if (start === 0 && rest.length === 6) patch.pairing = rest;
    store.patchDraft(patch);
    inputs.current[Math.min(i, 5)]?.focus();
  };

  const connect = () => {
    if (!ready || busy || !online) return;
    const pair = pairingReady ? pairing : null;
    void openSession(code, quality, { pairing: pair });
  };

  /** 我的设备：画质按设置里的「连接默认」走（连着的时候在悬浮条里临时调，只对那一次有效） */
  const openDevice = (d: SavedDevice) => void openSession(d.code, quality);

  /** 控制码那六格：粘贴、退格、方向键那套处理都在这儿 */
  const codeField = (
    <div className="nt-field">
      <div
        className={`code-inputs ${error ? "invalid" : ""}`}
        onPaste={(e) => (e.preventDefault(), setFrom(0, e.clipboardData.getData("text")))}
      >
        {digits.map((d, i) => (
          <input
            key={i}
            ref={(el) => {
              inputs.current[i] = el;
            }}
            className={`code-box ${d ? "filled" : ""} ${i === 3 ? "gap" : ""}`}
            value={d}
            inputMode="numeric"
            autoComplete="off"
            maxLength={1}
            disabled={busy}
            aria-label={`${t("connect.code")} ${i + 1}`}
            onFocus={(e) => e.target.select()}
            onChange={(e) => {
              const v = e.target.value;
              if (v.length > 1) return setFrom(i, v);
              if (/^\d$/.test(v)) setFrom(i, v);
            }}
            onKeyDown={(e) => {
              if (e.key === "Backspace") {
                e.preventDefault();
                const next = [...digits];
                if (next[i]) next[i] = "";
                else if (i > 0) {
                  next[i - 1] = "";
                  inputs.current[i - 1]?.focus();
                }
                store.patchDraft({ digits: next, error: null });
              } else if (e.key === "Delete") {
                e.preventDefault();
                const next = [...digits];
                next[i] = "";
                store.patchDraft({ digits: next, error: null });
              } else if (e.key === "ArrowLeft" && i > 0) inputs.current[i - 1]?.focus();
              else if (e.key === "ArrowRight" && i < 5) inputs.current[i + 1]?.focus();
              else if (e.key === "Home") inputs.current[0]?.focus();
              else if (e.key === "End") inputs.current[5]?.focus();
              else if (e.key === "Enter") connect();
            }}
          />
        ))}
      </div>
    </div>
  );

  return (
    <div className="newtab">
      <div className="nt-wrap">
        {/* 标题与提示在卡片外、左对齐：和移动端首页一致 */}
        <div className="nt-sec-head">
          <h1>{t("connect.title")}</h1>
          <p>{t("connect.hint")}</p>
        </div>

        <section className="nt-card">
          {(known || (code.length > 0 && !busy)) && (
            <div className="nt-label">
              <span>{known && <span className="nt-known">{t("devices.known", { name: deviceTitle(known) })}</span>}</span>
              {code.length > 0 && !busy && (
                <button className="text-btn" onClick={() => (resetDraft(), inputs.current[0]?.focus())}>
                  {t("connect.clear")}
                </button>
              )}
            </div>
          )}

          {codeField}

          {showPairing && (
            <div className="nt-field">
              <div className="nt-label">
                <span>{t("connect.pairing")}</span>
              </div>
              <input
                className={`pairing-input ${pairingProblem && !pairingReady ? "invalid" : ""}`}
                value={pairing}
                inputMode="numeric"
                autoComplete="off"
                maxLength={7}
                placeholder="000 000"
                disabled={busy}
                aria-label={t("connect.pairing")}
                autoFocus={!!pairingProblem}
                onChange={(e) => store.patchDraft({ pairing: e.target.value.replace(/\D/g, "").slice(0, 6) })}
                onKeyDown={(e) => {
                  if (e.key === "Enter") connect();
                }}
              />
              <div className="preset-desc muted small">{t("connect.pairingHint")}</div>
            </div>
          )}

          {error && (
            <div className="error-box" role="alert">
              <IconWarn size={15} />
              <span>{problemText(error)}</span>
            </div>
          )}
          {/* 连不上服务器：说明为什么连接按钮不能点（会自动重试，重试期间也留着） */}
          {!online && serverProblem && (
            <div className="error-box soft" role="status">
              <span className={`dot ${server.state === "connecting" ? "connecting" : "closed"}`} />
              <span>
                {problemText(serverProblem)}
                <span className="muted small block">
                  {t(server.state === "connecting" ? "server.retrying" : "server.retryLater")}
                </span>
              </span>
            </div>
          )}

          <button
            className="primary-btn"
            disabled={!ready || busy || !online}
            onClick={connect}
          >
            {busy ? <span className="spinner" /> : <IconBolt size={18} />}
            <span>
              {busy
                ? t("connect.busy")
                : !online
                  ? t("connect.waitServer")
                  : t("connect.go")}
            </span>
          </button>
        </section>

        <MyDevices onOpen={openDevice} busy={busy} online={online} />
      </div>
      {/* 底部液态玻璃胶囊：脉波 + 标语，纯装饰，不响应点击 */}
      <div className="nt-dock" aria-hidden>
        <PulseMark />
        <span>{t("home.tagline")}</span>
      </div>
    </div>
  );
}

/** 参考稿里的心电图（脉波）线，纯装饰；跟随文字色（currentColor），不再走品牌渐变 */
function PulseMark() {
  return (
    <svg width={22} height={14} viewBox="0 0 22 14" fill="none" aria-hidden style={{ color: "var(--text-2)" }}>
      <path
        d="M0 7H3.2L5 4.6L6.8 7H9.2L10.9 0.8L12.6 13.2L14.3 7H16.8L18.3 5.1L19.8 7H22"
        stroke="currentColor"
        strokeWidth={1.6}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** 超过这么多台时显示搜索框 */
const SEARCH_FROM = 7;

/** 我的设备：连接过的电脑，最近连过的在前面。点一下就连；可以重命名、移除（能撤销） */
function MyDevices({ onOpen, busy, online }: { onOpen: (d: SavedDevice) => void; busy: boolean; online: boolean }) {
  const t = useT();
  const devices = useStore((s) => s.devices);
  const saved = useStore((s) => s.devicesSaved);
  const sessions = useStore((s) => s.sessions);
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [removed, setRemoved] = useState<SavedDevice | null>(null);

  // 撤销的机会只保留一会儿
  useEffect(() => {
    if (!removed) return;
    const timer = window.setTimeout(() => setRemoved(null), 6000);
    return () => clearTimeout(timer);
  }, [removed]);

  if (devices.length === 0 && !removed) {
    // 第一次用：告诉用户连过的电脑会出现在这里
    return saved ? <p className="nt-empty muted small">{t("devices.empty")}</p> : null;
  }
  // 开着的那一个标签：按控制码找（和 store 的 recentKey 一个规矩）
  const open = new Map(sessions.map((s) => [s.code, s]));
  const sessionOf = (d: SavedDevice) => open.get(d.code);
  const shown = devices.filter((d) => matchDevice(d, query));

  return (
    <section className="nt-devices">
      <div className="section-title">
        <span>
          <IconMonitor size={14} />
          {t("devices.title")}
          <span className="count">{devices.length}</span>
        </span>
        {devices.length >= SEARCH_FROM ? (
          <label className="nt-search">
            <IconSearch size={14} />
            <input
              value={query}
              placeholder={t("devices.search")}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => e.key === "Escape" && setQuery("")}
            />
          </label>
        ) : (
          <span className="small">{t(saved ? "devices.hint" : "devices.hintWeb")}</span>
        )}
      </div>

      {removed && (
        <div className="undo-bar" role="status">
          <span>{t("devices.removed", { name: deviceTitle(removed) })}</span>
          <button
            className="text-btn"
            onClick={() => {
              restoreDevice(removed);
              setRemoved(null);
            }}
          >
            {t("devices.undo")}
          </button>
        </div>
      )}

      <div className="device-list">
        {shown.map((d) => (
          <DeviceItem
            key={deviceKey(d)}
            d={d}
            session={sessionOf(d)}
            // 要经中转信令，服务器没连上就点不动
            disabled={busy || !online}
            editing={editing === deviceKey(d)}
            onOpen={() => onOpen(d)}
            onEdit={(on) => setEditing(on ? deviceKey(d) : null)}
            onForget={() => {
              forgetDevice(d.code);
              setRemoved(d);
            }}
          />
        ))}
      </div>
      {shown.length === 0 && <p className="nt-empty muted small">{t("devices.noMatch")}</p>}
    </section>
  );
}

function DeviceItem({
  d,
  session,
  disabled,
  editing,
  onOpen,
  onEdit,
  onForget,
}: {
  d: SavedDevice;
  /** 已经打开的标签（点一下就切过去） */
  session: RemoteSession | undefined;
  disabled: boolean;
  editing: boolean;
  onOpen: () => void;
  onEdit: (on: boolean) => void;
  onForget: () => void;
}) {
  const t = useT();
  useSession(session);
  const title = deviceTitle(d);
  const ref = d.code;
  const sub = fmtCode(d.code);
  // 打开着的可以随时切过去；其余的要等服务器连上、没有正在进行的连接
  const off = disabled && !session;
  const status = session
    ? session.state === "live"
      ? t("devices.open")
      : sessionStateText(session)
    : relativeTime(d.lastUsed, Date.now(), getLang() === "zh" ? "zh-CN" : "en");
  const finish = (value: string | null) => {
    if (value !== null) renameDevice(ref, value);
    onEdit(false);
  };

  return (
    <div
      role="button"
      tabIndex={0}
      className={`device-item ${session ? "open" : ""} ${off ? "disabled" : ""} ${editing ? "editing" : ""}`}
      title={[title !== d.name && d.name, d.os, sub].filter(Boolean).join(" · ")}
      onClick={() => !off && !editing && onOpen()}
      onKeyDown={(e) => e.key === "Enter" && !off && !editing && onOpen()}
    >
      {/* 缩略图按对端系统画「机身 + 标志性壁纸」，比一个系统图标更好认 */}
      <span className="avatar" aria-hidden>
        <DeviceThumb os={d.os} size={44} />
      </span>
      <span className="device-meta">
        {editing ? (
          <input
            className="device-rename"
            autoFocus
            defaultValue={title}
            maxLength={60}
            onClick={(e) => e.stopPropagation()}
            onFocus={(e) => e.target.select()}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Enter") finish(e.currentTarget.value);
              else if (e.key === "Escape") finish(null);
            }}
            onBlur={(e) => finish(e.currentTarget.value)}
          />
        ) : (
          <span className="device-name">{title}</span>
        )}
        <span className="device-sub">
          {session && <span className={`dot ${session.state}`} />}
          {sub}
          {status && ` · ${status}`}
        </span>
      </span>
      {!editing && (
        <span className="device-actions">
          <button
            className="icon-btn subtle"
            title={t("devices.rename")} aria-label={t("devices.rename")}
            onClick={(e) => {
              e.stopPropagation();
              onEdit(true);
            }}
          >
            <IconPencil size={13} />
          </button>
          <button
            className="icon-btn subtle"
            title={t("devices.forget")} aria-label={t("devices.forget")}
            onClick={(e) => {
              e.stopPropagation();
              onForget();
            }}
          >
            <IconClose size={13} />
          </button>
        </span>
      )}
    </div>
  );
}
