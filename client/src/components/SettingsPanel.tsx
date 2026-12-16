// 设置面板：画面正中一块「浮层」，点右上角 × 或按 Esc 关掉（点旁边不关，只是吞掉点击）。
//
// 为什么是浮层而不是独立窗口：设置项都是这只控制台自己的配置（config.toml 里那几项 + 中转服务器），
// 没有需要一边看画面一边调的东西，做成一整块居中面板最省事，也和微信的设置一致。
// 左侧是分类，右边是该分类的内容；窗口窄到放不下左右两栏时（< 680px）分类变成顶上一排 chip。
//
// 内容分两块，徽标写着管的是谁（见 settings/Section.tsx）：
// * 本机：这台电脑被连接时的行为、外观语言、更新、关于；
// * 远程 · 共用：中转服务器（两边共用一份）、设备记忆（控制端这边记着连过谁）。
// 「连接默认」（声音 / 音画同步 / 画质 / 防窥）在「远程 · 共用」里：它定的是连上别人电脑时的起点，
// 连上之后在画面右上角悬浮条里改的只对那一次有效。
import { useEffect, useRef, useState, type ReactElement } from "react";
import { DismissLevel, useDismiss } from "../lib/dismiss";
import { useT, type MsgKey } from "../lib/i18n";
import { useStore } from "../lib/store";
import { useSettings } from "../lib/settings";
import { api } from "../lib/api";
import { IconClose } from "./Icons";
import {
  AboutGroup,
  ControlGroup,
  HostGroup,
  LookGroup,
  StartupGroup,
  UpdateGroup,
} from "./settings/LocalGroups";
import { DevicesGroup, ServerGroup } from "./settings/RemoteGroups";
import { ConnGroup } from "./settings/ConnGroup";

type SectionDef = { id: string; label: MsgKey; render: () => ReactElement };

/** 这台电脑自己的设置（6 组） */
const LOCAL: SectionDef[] = [
  { id: "control", label: "settings.section.control", render: () => <ControlGroup /> },
  { id: "host", label: "settings.section.host", render: () => <HostGroup /> },
  { id: "startup", label: "settings.section.startup", render: () => <StartupGroup /> },
  { id: "look", label: "settings.section.look", render: () => <LookGroup /> },
  { id: "update", label: "settings.section.update", render: () => <UpdateGroup /> },
  { id: "about", label: "settings.section.about", render: () => <AboutGroup /> },
];

/** 连别人电脑时用的设置（连接默认 + 中转服务器 + 我的设备，3 组） */
const SHARED: SectionDef[] = [
  { id: "conn", label: "settings.section.conn", render: () => <ConnGroup /> },
  { id: "server", label: "settings.section.server", render: () => <ServerGroup /> },
  { id: "devices", label: "settings.section.devices", render: () => <DevicesGroup /> },
];

/**
 * 网页版控制台里"本机"只剩两份有意义：外观语言（浏览器里真的会变）、关于（看版本）。
 * 控制与配对、被控行为、开机自启、自动更新说的都是桌面版这台电脑自己的事，
 * 网页版控制台跑在服务器上、没有本机被控端，这些开关点了也没有作用，干脆不列出来
 */
const LOCAL_WEB = LOCAL.filter((s) => s.id === "look" || s.id === "about");

export function SettingsPanel({
  closing,
  onClose,
  inWindow = false,
}: {
  closing: boolean;
  onClose: () => void;
  /**
   * 面板就是整只窗口（托盘「设置…」开的那只，见 src-tauri/src/lib.rs 的 open_settings）：
   * 不压遮罩、不居中浮出，直接铺满窗口，顶上留一条能拖动窗口的空白
   */
  inWindow?: boolean;
}) {
  const t = useT();
  const settings = useSettings();
  const web = api.kind === "web";
  const local = web ? LOCAL_WEB : LOCAL;
  const tabs = [...local, ...SHARED];
  const [active, setActive] = useState(tabs[0].id);
  const navRef = useRef<HTMLElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);

  // Esc：这一层是「面板」级，盖在上面还没有别的弹出层时先关它（见 lib/dismiss.ts）
  useDismiss("settings-panel", !closing, DismissLevel.panel, onClose);

  // 换分类时内容回到顶部，不然从「关于」切到「控制与配对」会停在下半截
  useEffect(() => {
    bodyRef.current?.scrollTo({ top: 0 });
  }, [active]);

  // 窄屏时分类是一排横向滚动的 chip：切到看不见的那一项时把它滚进来
  useEffect(() => {
    navRef.current?.querySelector<HTMLElement>(".settings-tab.active")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [active]);

  const cur = tabs.find((s) => s.id === active) ?? tabs[0];
  // 检测到新版本时在「更新」这一项上点一颗小圆点：不然得挨个分类翻才看得见
  const hasUpdate = useStore((s) => s.update?.state === "available");

  return (
    <div className={`settings-layer ${inWindow ? "in-window" : ""}`} role="presentation">
      {/* 遮罩：只把画面压暗、吞掉点击，不响应关闭（习惯性点外面的人有 Esc 和 × 这两条明路）。
          「只改设置」的窗口里没有别的东西要压暗，也不该让人误以为点外面能退出；
          那只窗口里面板自己铺满整窗，拖动区由面板头部承担（见下面 header 的 data-tauri-drag-region） */}
      {!inWindow && (
        <div className="settings-veil" aria-hidden onPointerDown={(e) => e.stopPropagation()} />
      )}
      <div
        className={`settings-panel ${closing ? "closing" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-label={t("settings.title")}
        onPointerDown={(e) => e.stopPropagation()}
      >
        <header className="settings-head" {...(inWindow ? { "data-tauri-drag-region": true } : {})}>
          <h2
            className="settings-title"
            {...(inWindow ? { "data-tauri-drag-region": true } : {})}
          >
            {t("settings.title")}
          </h2>
          <button className="settings-close" title={t("settings.close")} aria-label={t("settings.close")} onClick={onClose}>
            <IconClose size={16} />
          </button>
        </header>

        <nav className="settings-nav" ref={navRef} aria-label={t("settings.title")}>
          <div className="settings-nav-label">{t("settings.nav.local")}</div>
          {local.map((s) => (
            <button
              key={s.id}
              className={`settings-tab ${active === s.id ? "active" : ""}`}
              aria-current={active === s.id ? "page" : undefined}
              onClick={() => setActive(s.id)}
            >
              {t(s.label)}
              {s.id === "update" && hasUpdate && <span className="settings-tab-dot" aria-hidden />}
            </button>
          ))}
          <div className="settings-nav-sep" aria-hidden />
          <div className="settings-nav-label">{t("settings.nav.shared")}</div>
          {SHARED.map((s) => (
            <button
              key={s.id}
              className={`settings-tab ${active === s.id ? "active" : ""}`}
              aria-current={active === s.id ? "page" : undefined}
              onClick={() => setActive(s.id)}
            >
              {t(s.label)}
            </button>
          ))}
        </nav>

        <div className="settings-body" ref={bodyRef}>
          {cur.render()}
          {/* 还没读到配置（或者写不进去）：说明一句，开关仍然可以点，点了会重试。
              网页版没有本机设置这一份（见 api.settings），永远读不到，就别一直挂着这句 */}
          {api.settings && !settings && <div className="settings-warn">{t("settings.loading")}</div>}
        </div>
      </div>
    </div>
  );
}
