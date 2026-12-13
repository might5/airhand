import { useEffect, useId, useLayoutEffect, useRef, type ReactNode } from "react";
import { DismissLevel, useDismiss } from "../lib/dismiss";
import { fitPopover } from "../lib/popoverFit";

/**
 * 弹出层（工具栏菜单、画质面板、主菜单）：点击外面或按 Esc 时关闭。
 *
 * 放在 `.menu-anchor` 里，和打开它的按钮在一起：点那个按钮不算"点击外面"，
 * 由按钮自己切换开 / 关（否则这里先关掉，按钮的 click 又把它打开）。
 *
 * 弹出层下面还剩多高写在 CSS 变量 `--pop-max-h` 里（窗口变大变小时更新）：内容多的弹出层（画质面板）
 * 用它做 max-height、放不下就滚动，窗口很矮时也不会有一截跑到窗口外面。
 * 横向同理：放不下时会整体推回窗口内（见 lib/popoverFit.ts）。
 */
export function Popover({ className, onClose, children }: { className: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const uid = useId();
  // 弹层不再挂原生玻璃（0.4.13）：以前走 lib/nativeGlass.ts，玻璃挂在 webview 之下、只采得到桌面
  // 壁纸，正文得靠一层 90% 的 --scrim 兜底，看着既不透也不实。用户的诉求是「没必要做玻璃，做成和
  // 系统关于里一样的质感」，所以这里回到纯网页画的实底面板（底色 / 描边 / 投影见 styles.css 的
  // `html.os-mac .popover`）。nativeGlass 的入口现在只剩标签栏（TitleBar.tsx）。
  // Esc / 返回键：交给统一栈（见 lib/dismiss.ts），一层一层关，不会连带关掉下面的面板
  useDismiss(`popover-${uid}`, true, DismissLevel.popover, onClose);
  useEffect(() => {
    const close = (e: PointerEvent) => {
      const anchor = ref.current?.parentElement;
      if (anchor && !anchor.contains(e.target as Node)) onClose();
    };
    // 推迟到下一轮再开始监听：打开弹出层的那次点击不算"点击外面"
    const timer = window.setTimeout(() => window.addEventListener("pointerdown", close), 0);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("pointerdown", close);
    };
  }, [onClose]);
  useLayoutEffect(() => {
    const el = ref.current;
    const anchor = el?.parentElement;
    if (!el || !anchor) return;
    const fit = () => fitPopover(el, anchor);
    fit();
    window.addEventListener("resize", fit);
    // 面板内容变了（画质面板切换预设、语言切换、底部编码器信息出现）宽度可能变，重新收一次
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(fit);
    ro?.observe(el);
    return () => {
      window.removeEventListener("resize", fit);
      ro?.disconnect();
    };
  }, []);
  return (
    // 标签栏整个是窗口的拖动区域：弹出层里的空白处不能拖动窗口
    // 不再有 `.native`（原生玻璃让位类）：这一版起弹层是网页自己画的实底面板
    <div className={`popover ${className}`} ref={ref} data-tauri-drag-region="false">
      {children}
    </div>
  );
}
