// 远程解锁屏幕的界面（见 lib/unlock.ts 的说明、airhand_proto 的「远程解锁」）。
//
// 三种样子：
// * 要密码（第一次连、上次失败后重试、用户手动点了「解锁屏幕」）：弹一个窗，勾了「记住」才存进本机凭据库；
// * 正在投递：「正在把密码输进对方的锁屏界面……」；
// * 解开了 / 失败了：画面下方一条状态，成功 3 秒后淡出，失败可以让用户重试或改密码。
//
// 网页版（`api.kind === "web"`）没有系统凭据库，多出两条路（见 lib/unlock.ts 的 vault / enableVault）：
// * 默认关着：每次连上照旧手输密码，「记住」这个勾选框不出现（浏览器里没地方存）；
// * 用户勾「启用自动解锁（本浏览器）」并设一个主密码之后，密码加密存在浏览器里；下次打开页面要先解库
//   （输主密码），解开就把存着的密码自动投过去。也可以选「这次只输一次」，回到手输。
//
// 密码只在提交那一刻从输入框读一次，投完不在会话里留着；主密码同理，派生完密钥就从状态里清掉
// （见 RemoteSession.sendUnlock 与 backend/web.ts 的 vaultEnable）。
import { useEffect, useRef, useState } from "react";
import { useT } from "../lib/i18n";
import type { RemoteSession } from "../lib/session";
import { useSession } from "../lib/store";
import { api, type UnlockFailure, type UnlockVaultStatus } from "../lib/api";
import {
  disableVault,
  enableVault,
  failureText,
  loadPassword,
  retriable,
  unlockVault,
  vaultStatus,
} from "../lib/unlock";
import { IconLock, IconWarn } from "./Icons";

/**
 * 会话视图顶部那条解锁提示：对方的锁着屏、正在投递、解开了、没解开都在这里，
 * 需要用户动手的那两种（锁着 / 没解开）后面直接跟一颗按钮，不用翻工具栏菜单。
 *
 * 位置和样式跟画面的其他提示同一条竖列（见 SessionView 的 `.top-stack`），
 * 每条右边都有个 ✕：关掉之后这次连接里不再出现（同一条失败原因也只在关掉前出现）。
 */
export function UnlockStatus({
  s,
  onAsk,
  onRetry,
}: {
  s: RemoteSession;
  onAsk: (reason: UnlockFailure | null) => void;
  /** 失败条上的「重试」：存着密码就直接再投一次，没存着才弹窗（见 RemoteSession.retryUnlock） */
  onRetry?: (reason: UnlockFailure | null) => void;
}) {
  const t = useT();
  useSession(s);
  /** 用户亲手关掉的条目：锁屏那条记 `locked`，失败那条按原因记，换了原因就再出来一次 */
  const [hidden, setHidden] = useState<Set<string>>(() => new Set());
  const hide = (key: string) => setHidden((prev) => new Set(prev).add(key));
  const closeBtn = (key: string) => (
    <button className="unlock-close" title={t("unlock.dismiss")} aria-label={t("unlock.dismiss")} onClick={() => hide(key)}>
      ✕
    </button>
  );
  const st = s.unlockState;
  if (st.kind === "idle") {
    // 对方的屏幕锁着、这台被控端又允许远程解锁：先把「解锁」摆出来
    if (!s.unlockable || s.locked !== true || hidden.has("locked")) return null;
    return (
      <div className="unlock-bar">
        <IconLock size={16} />
        <span>{t("unlock.locked")}</span>
        <button className="primary-btn small" onClick={() => onAsk(null)}>
          {t("unlock.send")}
        </button>
        {closeBtn("locked")}
      </div>
    );
  }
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
  const key = `failed:${st.reason}`;
  if (hidden.has(key)) return null;
  return (
    <div className="unlock-bar bad">
      <IconWarn size={16} />
      <span>{failureText(st.reason)}</span>
      {retriable(st.reason) && (
        <button className="primary-btn small" onClick={() => (onRetry ?? onAsk)(st.reason)}>
          {t("unlock.retry")}
        </button>
      )}
      {closeBtn(key)}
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
  // 网页版没有系统凭据库：默认每次手输，只有用户主动开启「自动解锁（本浏览器）」之后密码才加密存在浏览器里
  const isWeb = api.kind === "web";
  /** 浏览器里自动解锁库的状态（桌面版一直 null，表示没有这个概念） */
  const [vault, setVault] = useState<UnlockVaultStatus | null>(null);
  /** 库相关的说明（解开了但没存密码、清空了、刚关掉……） */
  const [note, setNote] = useState<string | null>(null);
  /** 主密码（只在内存里，派生完密钥就清掉） */
  const [master, setMaster] = useState("");
  const [master2, setMaster2] = useState("");
  /** 勾了「启用自动解锁（本浏览器）」：提交时顺手建库并把密码加密存进去 */
  const [autoOn, setAutoOn] = useState(false);
  /** 库开着但本页还没解：先请用户解库；选了「这次只输一次」就跳过去 */
  const [skip, setSkip] = useState(false);
  /** 输入框里的密码是从本机存着的那条填进去的（用户没改就还是原密码） */
  const [reused, setReused] = useState(false);
  const [busy, setBusy] = useState(false);

  const needMaster = isWeb && vault !== null && vault.enabled && !vault.unlocked && !skip;

  useEffect(() => {
    if (!asking) return;
    setPassword("");
    setError(null);
    setNote(null);
    setMaster("");
    setMaster2("");
    setAutoOn(false);
    setSkip(false);
    setBusy(false);
    setVault(null);
    setReused(false);
    // 弹窗一出来就把光标放进密码框
    const timer = window.setTimeout(() => input.current?.focus(), 0);
    // 失败后重试、或者手点「解锁屏幕」：默认把本机存着的密码填进输入框 —— 不动它直接点「解锁」就是用原密码
    // 再试一次，用户主动改成新密码才用新的。网页版要先解库才取得到（没有就是空框手输，见 lib/unlock.ts）
    let live = true;
    void loadPassword(s.hostKey).then((saved) => {
      if (!live || !saved) return;
      // 用户已经开始输了就不动他输入的内容
      if (input.current?.value) return;
      setPassword(saved);
      setReused(true);
    });
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape") s.cancelUnlock();
    };
    window.addEventListener("keydown", esc);
    return () => {
      live = false;
      window.clearTimeout(timer);
      window.removeEventListener("keydown", esc);
    };
  }, [asking, s]);

  // 网页版：查一下这台浏览器里有没有开自动解锁、本页解出主密码没有
  useEffect(() => {
    if (!asking || !isWeb) return;
    let live = true;
    void vaultStatus().then((v) => {
      if (live) setVault(v);
    });
    return () => {
      live = false;
    };
  }, [asking, isWeb]);

  /** 解库：主密码对了就取存着的密码自动投；这台设备没存密码就转成手输 */
  async function unlockStore() {
    if (master === "") {
      setError(t("unlock.field"));
      return;
    }
    setBusy(true);
    setError(null);
    const r = await unlockVault(master, s.hostKey);
    setBusy(false);
    setMaster("");
    if (r.kind === "ok") {
      setVault((prev) => (prev ? { ...prev, unlocked: true } : prev));
      const saved = await loadPassword(s.hostKey);
      if (saved) {
        void s.sendUnlock(saved, false);
        return;
      }
      // 解开了，但这台设备在本浏览器里没存密码：转成手输（顺手可以勾上自动解锁）
      setSkip(true);
      setNote(t("unlock.vaultNoPassword"));
      return;
    }
    if (r.kind === "wrong") {
      setError(t("unlock.vaultWrong", { left: r.left }));
      return;
    }
    if (r.kind === "wiped") {
      setVault((prev) => (prev ? { ...prev, count: Math.max(0, prev.count - 1) } : prev));
      setSkip(true);
      setNote(t("unlock.vaultWiped"));
      return;
    }
    // 库没了（被清掉、或者这个浏览器用不了）：直接手输
    setVault((prev) => (prev ? { ...prev, enabled: false, unlocked: false, count: 0 } : prev));
    setSkip(true);
  }

  /** 提交密码：网页版勾了自动解锁就先建库（密码直接加密存进去，不经手明文之外的任何地方） */
  async function submit() {
    if (password === "") {
      setError(t("unlock.field"));
      return;
    }
    if (isWeb && autoOn) {
      setBusy(true);
      const r = await enableVault(master, master2, password, s.hostKey);
      setBusy(false);
      if (r === "short") {
        setError(t("unlock.vaultMasterShort"));
        return;
      }
      if (r === "mismatch") {
        setError(t("unlock.vaultMasterMismatch"));
        return;
      }
      if (r === "failed") {
        setError(t("unlock.vaultFail"));
        return;
      }
      setAutoOn(false);
      setMaster("");
      setMaster2("");
      setVault({ enabled: true, unlocked: true, count: s.hostKey ? 1 : 0, available: true });
      void s.sendUnlock(password, false);
      setPassword("");
      return;
    }
    void s.sendUnlock(password, remember);
    setPassword("");
  }

  /** 关掉自动解锁：连主密码的验证串和所有存着的密码一起清掉 */
  async function disable() {
    await disableVault();
    setVault((prev) => ({
      enabled: false,
      unlocked: false,
      count: 0,
      available: prev ? prev.available : true,
    }));
    setAutoOn(false);
    setMaster("");
    setMaster2("");
    setPassword("");
    setError(null);
    setNote(t("unlock.vaultDisabled"));
  }

  if (!asking) return null;
  const reason = st.reason;
  const usable = vault === null || vault.available;
  const canEnable = isWeb && !needMaster && vault !== null && vault.available && !vault.enabled;
  const enabledNow = isWeb && !needMaster && vault !== null && vault.enabled && vault.unlocked;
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
          void (needMaster ? unlockStore() : submit());
        }}
      >
        <div className="modal-icon">
          <IconLock size={20} />
        </div>
        {needMaster ? (
          <>
            <h3 id="unlock-title">{t("unlock.vaultTitle")}</h3>
            <p>{s.hostName ? t("unlock.vaultBody", { host: s.hostName }) : t("unlock.bodyNoHost")}</p>
            <input
              ref={input}
              type="password"
              className="unlock-input"
              autoComplete="off"
              spellCheck={false}
              placeholder={t("unlock.vaultMaster")}
              value={master}
              autoFocus
              onChange={(e) => {
                setMaster(e.target.value);
                setError(null);
              }}
            />
            {error && <p className="unlock-hint">{error}</p>}
            {note && <p className="unlock-hint">{note}</p>}
            <button type="button" className="ghost-btn small" onClick={() => void disable()}>
              {t("unlock.vaultDisable")}
            </button>
            <div className="modal-actions">
              <button
                type="button"
                className="ghost-btn"
                onClick={() => {
                  setSkip(true);
                  setError(null);
                  setMaster("");
                }}
              >
                {t("unlock.vaultUseOnce")}
              </button>
              <button type="submit" className="primary-btn" disabled={busy}>
                {busy ? t("unlock.vaultUnlocking") : t("unlock.vaultUnlock")}
              </button>
            </div>
          </>
        ) : (
          <>
            <h3 id="unlock-title">{t("unlock.title")}</h3>
            <p>{s.hostName ? t("unlock.body", { host: s.hostName }) : t("unlock.bodyNoHost")}</p>
            {reason && <p className="unlock-hint">{failureText(reason)}</p>}
            {reused && <p className="unlock-hint">{t("unlock.reuseSaved")}</p>}
            {note && <p className="unlock-hint">{note}</p>}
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
                setReused(false);
                setError(null);
              }}
            />
            {error && <p className="unlock-hint">{error}</p>}
            {!isWeb && (
              <label className="unlock-remember">
                <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
                <span>{t("unlock.remember")}</span>
              </label>
            )}
            {enabledNow && (
              <label className="unlock-remember">
                <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
                <span>{t("unlock.rememberWebVault")}</span>
              </label>
            )}
            {canEnable && (
              <label className="unlock-remember">
                <input type="checkbox" checked={autoOn} onChange={(e) => setAutoOn(e.target.checked)} />
                <span>{t("unlock.vaultEnable")}</span>
              </label>
            )}
            {autoOn && (
              <>
                <p className="unlock-hint">{t("unlock.vaultEnableHint")}</p>
                <input
                  type="password"
                  className="unlock-input"
                  autoComplete="new-password"
                  spellCheck={false}
                  placeholder={t("unlock.vaultMaster")}
                  value={master}
                  onChange={(e) => {
                    setMaster(e.target.value);
                    setError(null);
                  }}
                />
                <input
                  type="password"
                  className="unlock-input"
                  autoComplete="new-password"
                  spellCheck={false}
                  placeholder={t("unlock.vaultMaster2")}
                  value={master2}
                  onChange={(e) => {
                    setMaster2(e.target.value);
                    setError(null);
                  }}
                />
              </>
            )}
            {isWeb && !usable && <p className="unlock-hint">{t("unlock.vaultUnavailable")}</p>}
            {isWeb && vault !== null && vault.enabled && !autoOn && (
              <button type="button" className="ghost-btn small" onClick={() => void disable()}>
                {t("unlock.vaultDisable")}
              </button>
            )}
            <div className="modal-actions">
              <button type="button" className="ghost-btn" onClick={() => s.cancelUnlock()}>
                {t("unlock.cancel")}
              </button>
              <button type="submit" className="primary-btn" disabled={busy} autoFocus>
                {t("unlock.send")}
              </button>
            </div>
          </>
        )}
      </form>
    </div>
  );
}
