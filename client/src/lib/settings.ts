// 设置面板里的那些开关。
//
// 它们不归控制台管：真正的值在 config.toml 里（Rust 的 config::SettingsSnapshot），托盘菜单、
// 原生菜单改的也是同一份。所以这里不维护第二份状态——改一项就交给 Rust 写盘、应用，
// Rust 写完把整份设置发回来（"settings-changed"，见 src-tauri/src/lib.rs 的 settings_set），
// 界面跟着它走：在托盘菜单里改一下，打开着的面板也会跟着变。
//
// 值写失败时（例如配置文件是只读的）先把界面上的开关拨回去，把原因记在 store 的 settingsProblem 里。
import { useEffect } from "react";
import { api, toProblem, type SettingName, type SettingsSnapshot } from "./api";
import { store, useStore } from "./store";

/** 这台电脑现在的设置；还没读到时是 null（面板里显示"正在读取"） */
export const useSettings = (): SettingsSnapshot | null => useStore((s) => s.settings);

/** 从配置文件读一遍（打开面板时也读一次，别拿很久以前的） */
export async function refreshSettings(): Promise<void> {
  const s = api.settings;
  if (!s) return;
  try {
    store.setSettings(await s.get());
  } catch (e) {
    store.setSettingsProblem(toProblem(e));
  }
}

/** 改一项。先在界面上拨过去（不然按下去没反应），写失败再拨回来 */
export async function changeSetting<K extends SettingName>(name: K, value: SettingsSnapshot[K]): Promise<void> {
  const s = api.settings;
  const cur = store.get().settings;
  if (!s || !cur || cur[name] === value) return;
  store.setSettings({ ...cur, [name]: value } as SettingsSnapshot);
  try {
    store.setSettings(await s.set(name, value));
  } catch (e) {
    store.setSettingsProblem(toProblem(e));
    void refreshSettings();
  }
}

/**
 * 常驻挂载（见 SettingsHost）：读一次，之后跟着 Rust 的事件走。
 * 不只在面板打开时同步：齿轮上的小点、下次打开时要显示的值都得是最新的
 */
export function useSettingsSync(): void {
  useEffect(() => {
    void refreshSettings();
    const s = api.settings;
    return s?.onChanged((next) => store.setSettings(next));
  }, []);
}
