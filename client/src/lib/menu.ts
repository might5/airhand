// 弹出层 / 面板的开关。
//
// 开关状态存在 store 的 openMenu 里（全应用一份），不各存各的：标题栏的服务器详情、设置面板，
// 和会话工具栏上那一排菜单必须互斥——点另一个按钮时，先前展开的那个先收回，
// 不会几块面板同时浮在画面上（见 store 的 setOpenMenu）。
//
// 以前这段写在 components/AppMenu.tsx 里，设置面板挪到画面中央常驻之后（见 SettingsHost），
// 面板和齿轮按钮不在同一棵子树里，两边都要用，所以搬到这里。
import { useCallback } from "react";
import { focusActive } from "./actions";
import { store, useStore } from "./store";

/** 设置面板在 openMenu 里的 key：齿轮按钮、原生菜单、Cmd+, 都归它管 */
export const SETTINGS_MENU = "app:settings";

/** 设置面板是不是展开着（展开时画面不接按键和鼠标，见 SessionView 的 CanvasHost） */
export const settingsOpen = (st: { openMenu: string | null }) => st.openMenu === SETTINGS_MENU;

export function useMenu(key: string) {
  const open = useStore((s) => s.openMenu === key);
  const close = useCallback(() => {
    if (store.get().openMenu === key) store.setOpenMenu(null);
    focusActive();
  }, [key]);
  const toggle = useCallback(() => {
    store.setOpenMenu(store.get().openMenu === key ? null : key);
  }, [key]);
  const setOpen = useCallback(
    (v: boolean) => {
      const cur = store.get().openMenu;
      store.setOpenMenu(v ? key : cur === key ? null : cur);
    },
    [key],
  );
  return { open, close, toggle, setOpen };
}
