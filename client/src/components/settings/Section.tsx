// 设置面板里的小零件：分组（带「本机 / 远程 / 共用」徽标）、一行一项、开关、快捷键、复制路径。
//
// 行沿用原来主菜单那套 .am-row / .am-label / .am-hint（样式在 styles.css 里，两个地方长得一样），
// 这里只加分组标题和徽标。分组写清是哪边的设置，是因为同一块面板里既有「这台电脑」的开关，
// 也有「我用别人电脑时」的行为，混在一起看会以为是本机的。
import { useEffect, useId, useState, type ReactNode } from "react";
import { t, useT } from "../../lib/i18n";
import { IconCheck, IconCopy } from "../Icons";

/**
 * 这一组设置管的是谁：
 * * local：这台电脑自己的（作为被控端被连接时的行为、外观、更新……），改的是 config.toml；
 * * remote：连别人的电脑时的行为，跟着「我的设备」一起记在这台电脑上；
 * * shared：两边共用一份（中转服务器地址），改了对被控端和控制台都生效
 */
export type Scope = "local" | "remote" | "shared";

/** 分组标题右边的徽标 */
export function ScopeBadge({ scope }: { scope: Scope }) {
  return <span className={`scope-badge ${scope}`}>{t(`settings.scope.${scope}` as const)}</span>;
}

/** 一组设置：标题 + 徽标 + 里面的行 */
export function Group({ title, scope, children, id }: { title: string; scope: Scope; children: ReactNode; id?: string }) {
  return (
    <section className="settings-group" id={id}>
      <header className="settings-group-head">
        <h3 className="settings-group-title">{title}</h3>
        <ScopeBadge scope={scope} />
      </header>
      <div className="am-group">{children}</div>
    </section>
  );
}

/** 一块说明文字（分组开头的解释） */
export function GroupHint({ children }: { children: ReactNode }) {
  return <p className="settings-hint">{children}</p>;
}

/** 一行：左边名称、右边控件，下面可以有一行小字说明 */
export function Row({
  label,
  hint,
  htmlFor,
  children,
  title,
}: {
  label: string;
  hint?: ReactNode;
  htmlFor?: string;
  children?: ReactNode;
  title?: string;
}) {
  const Tag = htmlFor ? "label" : "span";
  return (
    <div className="am-row am-stack" title={title}>
      <div className="am-row-line">
        <Tag className="am-label" {...(htmlFor ? { htmlFor } : {})}>
          {label}
        </Tag>
        {children}
      </div>
      {hint && <div className="am-hint">{hint}</div>}
    </div>
  );
}

/** 开关一行（右边一个滑块） */
export function Toggle({
  label,
  hint,
  checked,
  onChange,
  disabled,
  title,
}: {
  label: string;
  hint?: ReactNode;
  checked: boolean;
  onChange: (on: boolean) => void;
  disabled?: boolean;
  title?: string;
}) {
  const id = useId();
  return (
    <div className="am-row am-stack" title={title}>
      <div className="am-row-line">
        <label className="am-label" htmlFor={id}>
          {label}
        </label>
        <input
          id={id}
          type="checkbox"
          className="switch"
          checked={checked}
          disabled={disabled}
          onChange={(e) => onChange(e.target.checked)}
        />
      </div>
      {hint && <div className="am-hint">{hint}</div>}
    </div>
  );
}

/** 快捷键说明里的一行：几个键 + 说明。键用 kbd 画成键帽 */
export function Keys({ keys, children }: { keys: string[]; children: ReactNode }) {
  return (
    <>
      <span className="keys">
        {keys.map((k) => (
          <kbd key={k}>{k}</kbd>
        ))}
      </span>
      <span>{children}</span>
    </>
  );
}

/** 长路径只在分隔符后面换行，不把文件名从中间断开 */
export function breakablePath(path: string): ReactNode[] {
  return path.split(/(?<=[\\/])/).map((part, i) => (
    <span key={i}>
      {part}
      <wbr />
    </span>
  ));
}

/** 复制一段文本（配置文件的路径）；复制不了就什么也不做，文本本身也可以选中复制 */
export function CopyButton({ text, label }: { text: string; label?: string }) {
  const t = useT();
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (!done) return;
    const timer = window.setTimeout(() => setDone(false), 1500);
    return () => clearTimeout(timer);
  }, [done]);
  return (
    <button
      className={`chip-btn ${done ? "done" : ""}`}
      onClick={() =>
        void navigator.clipboard?.writeText(text).then(
          () => setDone(true),
          () => {},
        )
      }
    >
      {done ? <IconCheck size={13} /> : <IconCopy size={13} />}
      <span>{label ?? t(done ? "menu.copied" : "menu.copy")}</span>
    </button>
  );
}
