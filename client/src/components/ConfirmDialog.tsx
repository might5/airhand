// 关闭控制台 / 切换为被控端之前的确认：这两个操作会断开所有会话。
import { quit } from "../lib/actions";
import { DismissLevel, useDismiss } from "../lib/dismiss";
import { useT } from "../lib/i18n";
import { store, useStore } from "../lib/store";
import { IconPower } from "./Icons";

export function ConfirmDialog() {
  const t = useT();
  const c = useStore((s) => s.confirm);

  // 最上面那一层：Esc / 返回键先关它（见 lib/dismiss.ts）
  useDismiss("confirm", c !== null, DismissLevel.dialog, () => store.setConfirm(null));

  if (!c) return null;
  const cancel = () => store.setConfirm(null);
  return (
    <div
      className="modal-backdrop"
      data-tauri-drag-region="false"
      onPointerDown={(e) => e.target === e.currentTarget && cancel()}
    >
      <div className="modal" role="alertdialog" aria-modal="true" aria-labelledby="confirm-title">
        <div className="modal-icon">
          <IconPower size={20} />
        </div>
        <h3 id="confirm-title">{t(`confirm.${c.kind}.title`)}</h3>
        <p>{t(`confirm.${c.kind}.body`, { n: c.sessions })}</p>
        <div className="modal-actions">
          <button className="ghost-btn" onClick={cancel}>
            {t("confirm.cancel")}
          </button>
          {/* 默认焦点在这里：Enter 确认，Esc 取消 */}
          <button className="danger-btn" autoFocus onClick={() => void quit(c.kind)}>
            {t(`confirm.${c.kind}.ok`)}
          </button>
        </div>
      </div>
    </div>
  );
}
