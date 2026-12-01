// 远程解锁屏幕的界面（见 lib/unlock.ts 的说明、airhand_proto 的「远程解锁」）。
//
// 三种样子：
// * 要密码（第一次连、上次失败后重试、用户手动点了「解锁屏幕」）：弹一个窗，勾了「记住」才存进本机凭据库；
// * 正在投递：「正在把密码输进对方的锁屏界面……」；
// * 解开了 / 失败了：画面下方一条状态，成功 3 秒后淡出，失败可以让用户重试或改密码。
//
// 密码只在提交那一刻从输入框读一次，投完不在会话里留着（见 RemoteSession.sendUnlock）。
import { useEffect, useRef, useState } from "react";
import { useT } from "../lib/i18n";
import type { RemoteSession } from "../lib/session";
import { useSession } from "../lib/store";
import { api } from "../lib/api";
import { failureText, retriable } from "../lib/unlock";
import { IconLock, IconWarn } from "./Icons";

/** 会话视图里的一小块：状态条（成功 / 正在投递）和失败时的浮层 */
export function UnlockStatus({ s, onAsk }: { s: RemoteSession; onAsk: () => void }) {
  const t = useT();
  useSession(s);
  const st = s.unlockState;
  if (st.kind === "sending") {
    return (
      <div className="unlock-bar">
        <IconLock size={16} />
        <span>{t("unlock.sending")}</span>
      </div>
    );
  }
  if (st.kind === "done") {
    return (
      <div className="unlock-bar ok">
        <IconLock size={16} />
        <span>{t("unlock.done")}</span>
      </div>
    );
  }
  if (st.kind !== "failed") return null;
  return (
    <div className="unlock-bar bad">
      <IconWarn size={16} />
      <span>{failureText(st.reason)}</span>
      {retriable(st.reason) && (
        <button className="ghost-btn small" onClick={onAsk}>
          {t("unlock.retry")}
        </button>
      )}
    </div>
  );
}

/** 输密码的弹窗 */
export function UnlockDialog({ s }: { s: RemoteSession }) {
  const t = useT();
  useSession(s);
  const input = useRef<HTMLInputElement>(null);
  const [password, setPassword] = useState("");
  const [remember, setRemember] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const st = s.unlockState;
  const asking = st.kind === "asking";
  // 网页版没有系统凭据库：勾了也只能记住这一页（见 lib/unlock.ts 的 PAGES）
  const canStore = api.kind !== "web";

  useEffect(() => {
    if (!asking) return;
    setPassword("");
    setError(null);
    // 弹窗一出来就把光标放进密码框
    const timer = window.setTimeout(() => input.current?.focus(), 0);
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape") s.cancelUnlock();
    };
    window.addEventListener("keydown", esc);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("keydown", esc);
    };
  }, [asking, s]);

  if (!asking) return null;
  const reason = st.reason;
  return (
    <div
      className="modal-backdrop"
      onPointerDown={(e) => e.target === e.currentTarget && s.cancelUnlock()}
    >
      <form
        className="modal unlock-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="unlock-title"
        onSubmit={(e) => {
          e.preventDefault();
          if (password === "") {
            setError(t("unlock.field"));
            return;
          }
          void s.sendUnlock(password, remember);
          setPassword("");
        }}
      >
        <div className="modal-icon">
          <IconLock size={20} />
        </div>
        <h3 id="unlock-title">{t("unlock.title")}</h3>
        <p>{s.hostName ? t("unlock.body", { host: s.hostName }) : t("unlock.bodyNoHost")}</p>
        {reason && <p className="unlock-hint">{failureText(reason)}</p>}
        <input
          ref={input}
          type="password"
          className="unlock-input"
          autoComplete="off"
          spellCheck={false}
          placeholder={t("unlock.field")}
          value={password}
          onChange={(e) => {
            setPassword(e.target.value);
            setError(null);
          }}
        />
        {error && <p className="unlock-hint">{error}</p>}
        <label className="unlock-remember">
          <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
          <span>{canStore ? t("unlock.remember") : t("unlock.rememberWeb")}</span>
        </label>
        <div className="modal-actions">
          <button type="button" className="ghost-btn" onClick={() => s.cancelUnlock()}>
            {t("unlock.cancel")}
          </button>
          <button type="submit" className="primary-btn" autoFocus>
            {t("unlock.send")}
          </button>
        </div>
      </form>
    </div>
  );
}
