// 选路：连接偏好（设置里选）/ 会话里的连接诊断（悬浮条上的按钮 + 弹出层）。
//
// 诊断只显示"为什么画面走了这条路"，不带候选地址、端口和指纹：那属于对方网络的信息，
// 界面只需要说明两条路径各自多快、中转看到的是哪个地址族（见 airhand_proto::handshake::RoutePolicy）。
import { useCallback, useId, useState } from "react";
import type { RoutePolicy, RouteStats } from "../lib/api";
import { useT } from "../lib/i18n";
import { store } from "../lib/store";
import { IconBolt, IconChevron, IconServer, IconSettings } from "./Icons";
import { Popover } from "./Popover";

const POLICIES: RoutePolicy[] = ["auto", "preferDirect", "relayOnly"];

/**
 * 连接偏好这一行在设置面板里的 id。设置面板按分类切换、切换时回到顶部，
 * 所以光切到「连接默认」还不够，得有个落点：诊断里那颗「连接偏好」按钮带着它过去，
 * 面板滚到这里并闪一下（见 SettingsPanel 的 settingsTarget）。设置里只有这一处画它
 */
export const ROUTE_PREF_ANCHOR = "settings-route-preference";

/** 三档选路偏好：改一项就存一项（和「连接默认」那几行一致，没有保存按钮） */
export function RoutePreference({
  value,
  onChange,
  id: anchor = ROUTE_PREF_ANCHOR,
}: {
  value: RoutePolicy;
  onChange: (v: RoutePolicy) => void;
  /** 这行的元素 id，默认就是设置面板里那个落点 */
  id?: string;
}) {
  const t = useT();
  const id = useId();
  return (
    <fieldset className="route-options" id={anchor}>
      <legend>{t("route.preference")}</legend>
      {POLICIES.map((policy) => (
        <label className="route-option" key={policy} htmlFor={`${id}-${policy}`}>
          <input
            type="radio"
            id={`${id}-${policy}`}
            name={id}
            value={policy}
            checked={policy === value}
            onChange={() => onChange(policy)}
            aria-labelledby={`${id}-${policy}-name`}
            aria-describedby={`${id}-${policy}-desc`}
          />
          <span className="route-mark" aria-hidden="true" />
          <span>
            <span className="am-label" id={`${id}-${policy}-name`}>
              {t(`route.${policy}`)}
            </span>
            <span className="am-hint" id={`${id}-${policy}-desc`}>
              {t(`route.${policy}Hint`)}
            </span>
          </span>
        </label>
      ))}
    </fieldset>
  );
}

/** 中转观测到的地址族位图：1 = IPv4，2 = IPv6，3 = 两种都有 */
function families(mask: number | null) {
  return mask === 3 ? "IPv4 · IPv6" : mask === 2 ? "IPv6" : mask === 1 ? "IPv4" : "—";
}

function latency(ms: number | null) {
  return ms === null ? "—" : `${ms < 10 ? ms.toFixed(1) : Math.round(ms)} ms`;
}

/** 当前媒体路径 + 诊断。单独窗口里只读，不把用户切回主窗口。 */
export function RouteIndicator({ route, direct, popout = false }: { route?: RouteStats; direct: boolean; popout?: boolean }) {
  const t = useT();
  const id = useId();
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const Icon = direct ? IconBolt : IconServer;
  const label = t(direct ? "session.direct" : "session.relayed");
  return (
    <div className="menu-anchor route-anchor">
      <button
        type="button"
        className={`route-button ${direct ? "direct" : ""}`}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-label={`${label} · ${t("route.title")}`}
        title={t("route.title")}
        onClick={() => setOpen(!open)}
      >
        <Icon size={14} />
        <span>{label}</span>
        <IconChevron size={12} />
      </button>
      {open && (
        <Popover className="route-pop" onClose={close}>
          <section id={id} aria-labelledby={`${id}-title`}>
            <div className="route-head">
              <h2 className="pop-title" id={`${id}-title`}>
                {t("route.title")}
              </h2>
              {route && <span>{t(`route.${route.policy}`)}</span>}
            </div>
            <p role="status">{route ? t(`route.state.${route.state}`) : label}</p>
            {route && route.policy !== "relayOnly" && (
              <>
                <dl className="route-times">
                  {([true, false] as const).map((peer) => (
                    <div key={String(peer)} className={direct === peer ? "selected" : ""}>
                      <dt>
                        {t(peer ? "session.direct" : "session.relayed")}
                        {direct === peer && <span>{t("route.active")}</span>}
                      </dt>
                      <dd>{latency(peer ? route.directMs : route.relayMs)}</dd>
                    </div>
                  ))}
                </dl>
                <dl className="route-info">
                  {route.round > 0 && (
                    <div>
                      <dt>{t("route.round")}</dt>
                      <dd>{route.round}</dd>
                    </div>
                  )}
                  {route.family && (
                    <div>
                      <dt>{t("route.family")}</dt>
                      <dd>IPv{route.family}</dd>
                    </div>
                  )}
                  <div>
                    <dt>{t("route.local")}</dt>
                    <dd>{families(route.localObserved)}</dd>
                  </div>
                  <div>
                    <dt>{t("route.peer")}</dt>
                    <dd>{families(route.peerObserved)}</dd>
                  </div>
                </dl>
                <p className="route-note">{t("session.pathTitle")}</p>
              </>
            )}
            {!popout && (
              <button
                type="button"
                className="route-settings"
                onClick={() => {
                  setOpen(false);
                  // 不只是打开设置：跳到「连接默认」里那一行（设置首页离它隔了一屏，两边都在
                  // 「远程 · 共用」下面，翻起来才知道在哪）。网页版和原生窗口的面板都吃这一套
                  store.askSettings({ category: "conn", anchor: ROUTE_PREF_ANCHOR });
                }}
              >
                <IconSettings size={15} />
                {t("route.preference")}
              </button>
            )}
          </section>
        </Popover>
      )}
    </div>
  );
}
