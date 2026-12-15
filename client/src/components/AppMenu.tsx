// 标签栏右侧那颗齿轮：现在只是一个「开关按钮」——设置内容搬到了画面中央的浮层里
// （见 components/SettingsPanel.tsx、SettingsHost.tsx）。
//
// 为什么不再把这堆设置塞在齿轮下面：设置项有 8 组、每组还有说明小字和开关，
// 挤在 320px 的弹出层里要滚很长，也放不下「本机 / 远程 · 共用」这种分组说明；
// 现在面板常驻在 App 顶层，全屏、专注模式下按 Cmd+, 也能打开。
//
// 服务器详情（ServerIndicator / ServerPanel）与语言切换（LangSwitch）从这里挪到了各自的文件，
// 这里再导出一次，免得改一圈 import。
import { useT } from "../lib/i18n";
import { SETTINGS_MENU, useMenu } from "../lib/menu";
import { useStore } from "../lib/store";
import { IconSettings } from "./Icons";

export { LangSwitch } from "./settings/LangSwitch";
export { ServerIndicator, ServerPanel } from "./ServerPanel";

/** 齿轮：点开 / 收起设置面板（再点一下是收起，和微信那颗齿轮一样） */
export function SettingsButton() {
  const t = useT();
  const { open, close, toggle } = useMenu(SETTINGS_MENU);
  // 找到了新版本：齿轮上一个小点，提示里写着版本号
  const update = useStore((s) => (s.update?.enabled && s.update.state === "available" ? s.update.release.version : null));
  const title = update ? `${t("menu.title")} · ${t("update.badge", { version: update })}` : t("menu.title");
  return (
    <div className="menu-anchor">
      <button
        className={`title-btn ${open ? "on" : ""}`}
        data-native-btn="settings"
        title={title}
        aria-label={title}
        aria-expanded={open}
        onClick={() => (open ? close() : toggle())}
      >
        <IconSettings size={17} />
        {update && <span className="title-dot" />}
      </button>
    </div>
  );
}
