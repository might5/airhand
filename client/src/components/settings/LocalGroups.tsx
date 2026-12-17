// 「本机」那 6 组设置：控制与配对 / 被控行为 / 启动 / 外观与语言 / 更新 / 关于。
//
// 内容基本是从原来的设置菜单（AppMenu.tsx）搬过来的：以前它是一块 320px 宽的弹出层，
// 挂在齿轮按钮下面，全屏时标题栏不渲染就点不到（Command+, 也没反应）。现在这块内容住进画面中央的
// 设置面板（见 components/SettingsPanel.tsx），一次只渲染当前选中那一组，所以这里是 6 个组件。
//
// 开关的值都在 config.toml 里（Rust 的 config::SettingsSnapshot），改一项交给 lib/settings.ts 写盘；
// 托盘菜单里也能改同一份设置，改完两边同步。
import { useEffect, useId, useState } from "react";
import { api, type UpdateChannel, type UpdateStatus } from "../../lib/api";
import { digitsOf } from "../../lib/devices";
import { kickController, useHostControllers } from "../../lib/host-controllers";
import { newCode, newPairing, useHostCodes } from "../../lib/host-codes";
import { t, useT } from "../../lib/i18n";
import { updateProblemText } from "../../lib/messages";
import { keys } from "../../lib/keys";
import { OS } from "../../lib/platform";
import { changeSetting, useSettings } from "../../lib/settings";
import { useStore } from "../../lib/store";
import { THEMES, setThemePref, useResolvedTheme, useThemePref, type ThemePref } from "../../lib/theme";
import { IconDown, IconRefresh } from "../Icons";
import { Logo } from "../Logo";
import { Group, GroupHint, Keys, Row, Toggle, breakablePath, CopyButton } from "./Section";
import { LangSwitch } from "./LangSwitch";

// ───────────────────── 控制与配对 ─────────────────────

/** 控制与配对：本机叫什么、这台电脑的控制码和配对码、控制台自己的键盘快捷键 */
export function ControlGroup() {
  const t = useT();
  const app = useStore((s) => s.app);
  const web = api.kind === "web";
  return (
    <Group title={t("settings.section.control")} scope="local">
      <Row label={t("menu.name")} hint={web ? t("menu.nameHintWeb") : undefined}>
        <span className="am-value" title={web ? t("menu.nameHintWeb") : (app?.hostname ?? undefined)}>
          {app?.hostname || t("common.thisComputer")}
        </span>
      </Row>
      {/* 这几个码是"这台电脑被别人连"时用的：网页版控制台所在的那台电脑没有本机被控端，没有可显示的东西 */}
      {!web && <HostCodeRows />}
      <div className="am-row am-stack">
        <div className="am-row-line">
          <span className="am-label">{t("menu.shortcuts")}</span>
          <span className="muted small">{t("menu.shortcutsHint")}</span>
        </div>
      </div>
      <div className="am-keys">
        <Keys keys={[keys("mod", "t")]}>{t("shortcut.newTab")}</Keys>
        <Keys keys={[keys("mod", "w")]}>{t("shortcut.closeTab")}</Keys>
        <Keys keys={[keys("mod", "tab")]}>{t("shortcut.nextTab")}</Keys>
        <Keys keys={[keys("mod", "1~9")]}>{t("shortcut.nthTab")}</Keys>
        <Keys keys={[keys("mod", "shift", "t")]}>{t("shortcut.reopen")}</Keys>
      </div>
    </Group>
  );
}

/**
 * 控制码、配对码这两行。
 *
 * 值都由 Rust 给出（见 lib/host-codes.ts）：控制码要连上中转服务器才有，配对码要等被控端启动——
 * 所以两种"还没有"各说各的，别留空行让人以为坏了
 */
function HostCodeRows() {
  const t = useT();
  const codes = useHostCodes();
  if (!codes) {
    return (
      <Row label={t("settings.controlCode")}>
        <span className="muted small">{t("settings.loading")}</span>
      </Row>
    );
  }
  return (
    <>
      <CodeRow
        label={t("settings.controlCode")}
        code={codes.code}
        pending={t("settings.controlCodePending")}
        hint={t("settings.controlCodeHint")}
        pendingHint={t("settings.controlCodeOfflineHint")}
        // 还没有码时不给「更换」：控制码由中转服务器分配，没连上就没有可换的
        onChange={codes.code ? newCode : undefined}
      />
      <CodeRow
        label={t("settings.pair.title")}
        code={codes.pairing}
        pending={t("settings.pair.codePending")}
        hint={codes.pairingLocked ? t("settings.pair.codeLocked") : t("settings.pair.codeHint")}
        pendingHint={t("settings.pair.codeOfflineHint")}
        // 配对暂停（有人多次输错）时正是靠换一个码恢复，所以这时也要能换
        onChange={newPairing}
      />
    </>
  );
}

/**
 * 一个 6 位码：有值时放大显示、可复制、可更换；没有时说清楚为什么没有（pending），别留空。
 *
 * 显示的是 Rust 分好组的写法（`123 456`，见 airhand_proto::format_code / format_pairing），
 * 复制出去的是纯数字（`digitsOf`）：对方要输入的、后端认的都是纯数字。
 * `onChange` 不传就是不提供「更换」（控制码还不知道是几时）。换码失败时只在下面那行说一句，
 * 不弹窗——失败基本只有一个原因（被控端没在跑），说清楚比弹个框省事
 */
function CodeRow(props: {
  label: string;
  code: string | null;
  pending: string;
  hint: string;
  pendingHint: string;
  onChange?: () => Promise<void>;
}) {
  const t = useT();
  const { label, code, pending, hint, pendingHint, onChange } = props;
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const change = () => {
    if (!onChange || busy) return;
    setBusy(true);
    setFailed(false);
    void onChange()
      .catch(() => setFailed(true))
      .finally(() => setBusy(false));
  };
  return (
    <div className="am-row am-stack">
      <div className="am-row-line">
        <span className="am-label">{label}</span>
        {code && (
          <span className="am-code-actions">
            <CopyButton text={digitsOf(code)} />
            {onChange && (
              // 和左边的复制按钮同一档（chip-btn、同样带图标）：两件事挨着做，样式上不该分主次
              <button type="button" className="chip-btn" disabled={busy} onClick={change}>
                <IconRefresh size={13} />
                <span>{t(busy ? "settings.codeChanging" : "settings.codeChange")}</span>
              </button>
            )}
          </span>
        )}
      </div>
      <div className={code ? "am-code" : "am-code muted"}>{code ?? pending}</div>
      <div className={failed ? "am-hint warn" : "am-hint"}>
        {!code ? pendingHint : failed ? t("settings.codeChangeFailed") : hint}
      </div>
    </div>
  );
}

// ───────────────────── 被控行为 ─────────────────────

/**
 * 「谁在控制本机」：分组第一排。正在被控制时列出控制端的计算机名和安全码，并在行内断开
 * （一个也能断，多个可以逐个断、也可以一次全断）；没有人控制时只说一句空闲。
 *
 * 名单由 Rust 给出（见 lib/host-controllers.ts）：谁连进来了只有被控端知道。
 * 有人控制时整行换成强调色（.am-controlling.live），一眼能看出来
 */
function ControllersRow() {
  const t = useT();
  const list = useHostControllers();
  const [busy, setBusy] = useState<number | "all" | null>(null);
  // 网页版控制台所在的那台电脑没有本机被控端：这一行不显示
  if (!api.hostControllers) return null;
  const kick = (sessionId?: number) => {
    setBusy(sessionId ?? "all");
    void kickController(sessionId).finally(() => setBusy(null));
  };
  const n = list?.length ?? 0;
  return (
    <div className={`am-row am-stack am-controlling${n > 0 ? " live" : ""}`}>
      <div className="am-row-line">
        <span className="am-label">{t("settings.controlling")}</span>
        {list === null ? (
          <span className="muted small">{t("settings.loading")}</span>
        ) : n > 0 ? (
          // 一个：断开它自己；多个：这一下断开所有（逐个断在下面每一行里）
          <button
            type="button"
            className="chip-btn danger"
            disabled={busy !== null}
            onClick={() => kick(n > 1 ? undefined : list[0].sessionId)}
          >
            {n > 1 ? t("settings.kickAll") : t("settings.kick")}
          </button>
        ) : (
          // 没人控制：这一行留在原地报个平安，不用等到有人连进来才冒出来
          <span className="am-controlling-idle">{t("settings.controllingNone")}</span>
        )}
      </div>
      {n > 0 && (
        <>
          {/* 只有一个时名单里就那一行，不用再点一遍数量 */}
          {n > 1 && <div className="am-controlling-count">{t("settings.controllingCount", { n })}</div>}
          <ul className="am-controlling-list">
            {list?.map((c) => (
              <li key={c.sessionId}>
                {/* 控制端没报名字（老版本）时用 IP 顶上，总比空着好 */}
                <span className="am-controlling-name" title={c.ip}>
                  {c.name || c.ip}
                </span>
                {/* 对方的地址：不藏在提示里，直接写出来（和手机端「共享本机」页一致） */}
                {c.name && <span className="am-controlling-ip">{c.ip}</span>}
                {c.safety && (
                  <span className="am-controlling-safety" title={t("settings.controllingSafety")}>
                    {c.safety}
                  </span>
                )}
                {n > 1 && (
                  <button
                    type="button"
                    className="chip-btn danger"
                    disabled={busy !== null}
                    onClick={() => kick(c.sessionId)}
                  >
                    {t("settings.kick")}
                  </button>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

/** 被控行为：这台电脑被别人控制时怎么表现（都是本机的 config.toml） */
export function HostGroup() {
  const t = useT();
  const s = useSettings();
  return (
    <Group title={t("settings.section.host")} scope="local">
      <ControllersRow />
      <GroupHint>{t("settings.host.hint")}</GroupHint>
      <Toggle
        label={t("settings.lockOnEnd")}
        hint={t("settings.lockOnEndHint")}
        checked={s?.lock_on_end ?? false}
        disabled={!s}
        onChange={(on) => void changeSetting("lock_on_end", on)}
      />
      <Toggle
        label={t("settings.preventSleep")}
        hint={t("settings.preventSleepHint")}
        checked={s?.prevent_sleep ?? false}
        disabled={!s}
        onChange={(on) => void changeSetting("prevent_sleep", on)}
      />
      {/* 采集声音时本机静音、暂停隔空投送：都是 macOS 上的事（见 config.rs 的 mute_local_audio / pause_awdl） */}
      {OS === "mac" && (
        <Toggle
          label={t("settings.muteLocal")}
          hint={t("settings.muteLocalHint")}
          checked={s?.mute_local_audio ?? false}
          disabled={!s}
          onChange={(on) => void changeSetting("mute_local_audio", on)}
        />
      )}
      <Toggle
        label={t("settings.autoUnlock")}
        hint={t("settings.autoUnlockHint")}
        checked={s?.auto_unlock ?? false}
        disabled={!s}
        onChange={(on) => void changeSetting("auto_unlock", on)}
      />
      {OS === "mac" && (
        <Toggle
          label={t("settings.pauseAwdl")}
          hint={t("settings.pauseAwdlHint")}
          checked={s?.pause_awdl ?? false}
          disabled={!s}
          onChange={(on) => void changeSetting("pause_awdl", on)}
        />
      )}
      <Toggle
        label={t("settings.privacyMode")}
        hint={t("settings.privacyModeHint")}
        checked={s?.privacy_mode ?? false}
        disabled={!s}
        onChange={(on) => void changeSetting("privacy_mode", on)}
      />
      <DirectAcceptRow />
    </Group>
  );
}

/**
 * 允许按地址直连：别人不用经中转撮合，填上本机地址就能找过来（A 档直连，见 crates/airhand-link 的 direct）。
 * 开了以后本机就多一个入口，所以拨开之前先问一遍；开着的时候把本机能被连的地址列出来，让对方照着填。
 * 这一项不热生效（见 src-tauri/src/lib.rs 的 apply_setting），要重启被控端才听得到，界面上照实说。
 */
function DirectAcceptRow() {
  const t = useT();
  const s = useSettings();
  const codes = useHostCodes();
  /** 正等着用户确认要开（还没写进 config.toml） */
  const [asking, setAsking] = useState(false);
  const on = s?.direct_accept ?? false;
  const addrs = codes?.directAddrs ?? [];
  /** 端口输入框里正在用的值（还没保存的那份） */
  const port = s?.direct_port ?? 0;
  const [portText, setPortText] = useState(String(port));
  useEffect(() => {
    setPortText(String(port));
  }, [port]);
  const portNum = Number(portText.trim());
  const portBad = !Number.isInteger(portNum) || portNum < 1024 || portNum > 65535;
  return (
    <>
      <Toggle
        label={t("settings.direct")}
        hint={t("settings.directHint")}
        checked={on}
        disabled={!s}
        onChange={(next) => {
          // 开：先问一遍（关掉不用问，关掉是往安全那边走）
          if (next) setAsking(true);
          else {
            setAsking(false);
            void changeSetting("direct_accept", false);
          }
        }}
      />
      {asking && !on && (
        <div className="am-row am-stack">
          <div className="am-hint warn">{t("settings.directRisk")}</div>
          <div className="am-row-line">
            <span className="sp-tools">
              <button
                className="chip-btn danger"
                onClick={() => {
                  setAsking(false);
                  void changeSetting("direct_accept", true);
                }}
              >
                {t("settings.directEnable")}
              </button>
              <button className="chip-btn" onClick={() => setAsking(false)}>
                {t("confirm.cancel")}
              </button>
            </span>
          </div>
        </div>
      )}
      {on && (
        <div className="am-row am-stack">
          <div className="am-row-line">
            <span className="am-label">{t("settings.directAddrs")}</span>
          </div>
          {addrs.length === 0 ? (
            <div className="am-hint">{t("settings.directAddrsEmpty")}</div>
          ) : (
            addrs.map((a) => (
              <div className="am-row-line" key={a}>
                <span className="sp-addr mono">{a}</span>
                <CopyButton text={a} />
              </div>
            ))
          )}
          <div className="am-hint">{t("settings.directRestart")}</div>
        </div>
      )}
      <div className="am-row am-stack">
        <div className="am-row-line">
          <span className="am-label">{t("settings.directPort")}</span>
          <span className="am-code-actions">
            <input
              className={`sp-input mono${portBad ? " invalid" : ""}`}
              style={{ width: 92, textAlign: "center" }}
              inputMode="numeric"
              value={portText}
              disabled={!s}
              onChange={(e) => setPortText(e.target.value.replace(/[^0-9]/g, ""))}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !portBad && portNum !== port)
                  void changeSetting("direct_port", portNum);
              }}
            />
            <button
              className="chip-btn"
              disabled={!s || portBad || portNum === port}
              onClick={() => void changeSetting("direct_port", portNum)}
            >
              {t("settings.directPortSave")}
            </button>
          </span>
        </div>
        <div className="am-hint">{portBad ? t("settings.directPortBad") : t("settings.directPortHint")}</div>
      </div>
    </>
  );
}

// ───────────────────── 启动 ─────────────────────

/** 启动：开机登录时自动启动（macOS 改系统的登录项，Windows 改服务里的被控端） */
export function StartupGroup() {
  const t = useT();
  const s = useSettings();
  return (
    <Group title={t("settings.section.startup")} scope="local">
      <Toggle
        label={t("settings.autostart")}
        hint={t(OS === "mac" ? "settings.autostartHint.mac" : OS === "win" ? "settings.autostartHint.win" : "settings.autostartHint")}
        checked={s?.autostart ?? false}
        disabled={!s}
        onChange={(on) => void changeSetting("autostart", on)}
      />
    </Group>
  );
}

// ───────────────────── 外观与语言 ─────────────────────

/** 外观：跟随系统 / 浅色 / 深色（跟随系统时写出系统现在是什么）；语言：中文 / EN */
export function LookGroup() {
  const t = useT();
  const pref = useThemePref();
  const resolved = useResolvedTheme();
  const choose = (p: ThemePref) => {
    setThemePref(p);
    void api.setTheme(p);
  };
  return (
    <Group title={t("settings.section.look")} scope="local">
      <div className="am-row am-stack">
        <div className="am-row-line">
          <span className="am-label">{t("theme.title")}</span>
          <div className="segmented lang-switch" role="group" aria-label={t("theme.title")}>
            {THEMES.map((p) => (
              <button key={p} className={pref === p ? "active" : ""} aria-pressed={pref === p} onClick={() => choose(p)}>
                {t(`theme.${p}` as const)}
              </button>
            ))}
          </div>
        </div>
        <div className="am-hint">
          {pref === "system" ? t(`theme.systemNow.${resolved}` as const) : t(`theme.hint.${pref}` as const)}
        </div>
      </div>
      <div className="am-row am-stack">
        <div className="am-row-line">
          <span className="am-label">{t("menu.language")}</span>
          <LangSwitch />
        </div>
        <div className="am-hint">{t("settings.langHint")}</div>
      </div>
      {/* 画质、帧率这些是「连着的那一路」的参数，一项一份、会话关了就没意义，
          所以仍然在画面右上角的画质面板里调，这里只说明从哪进——不在设置里再抄一份 */}
      <div className="am-row am-stack">
        <div className="am-row-line">
          <span className="am-label">{t("settings.qualityEntry")}</span>
        </div>
        <div className="am-hint">{t("settings.qualityEntryHint")}</div>
      </div>
    </Group>
  );
}

// ───────────────────── 更新 ─────────────────────

const CHANNELS: UpdateChannel[] = ["stable", "prerelease"];

/**
 * 自动更新（桌面版，有更新源的构建才有）：现在怎么样、一个按钮（检查 / 更新 / 重试）、更新通道、自动检查。
 * 检查、下载、安装都在 Rust 里（托盘菜单里也有同样的选项），这里只显示和转达
 */
export function UpdateGroup() {
  const t = useT();
  const u = useStore((s) => s.update);
  const updates = api.updates;
  const autoId = useId();
  if (!u?.enabled || !updates) return <UpdateUnavailable />;
  const release = "release" in u ? u.release : null;
  const pct = u.state === "downloading" && u.total > 0 ? Math.min(100, Math.floor((u.received * 100) / u.total)) : 0;
  const showRestartHint = u.canInstall && (u.state === "available" || (u.state === "failed" && release));
  return (
    <Group title={t("settings.section.update")} scope="local">
      <div className="am-row am-stack">
        <div className="am-row-line">
          <span className="am-label">{t("update.title")}</span>
          <UpdateButton u={u} />
        </div>
        <div className={`am-update ${u.state}`} role={u.state === "failed" ? "alert" : undefined}>
          <span>{updateStateText(u)}</span>
          {release?.prerelease && <span className="badge warn">{t("update.prereleaseBadge")}</span>}
          {release && (
            <button className="am-link" onClick={() => void updates.openPage()}>
              {t("update.notes")}
            </button>
          )}
        </div>
        {u.state === "downloading" && (
          <div className="am-progress" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
            <div style={{ width: `${pct}%` }} />
          </div>
        )}
        {showRestartHint && <div className="am-hint">{t("update.restartHint")}</div>}
        {!u.canInstall && release && <div className="am-hint">{t("update.manualHint")}</div>}
      </div>
      <div className="am-row am-stack">
        <div className="am-row-line">
          <span className="am-label">{t("update.channel")}</span>
          <div className="segmented lang-switch" role="group" aria-label={t("update.channel")}>
            {CHANNELS.map((c) => (
              <button
                key={c}
                className={u.channel === c ? "active" : ""}
                aria-pressed={u.channel === c}
                onClick={() => void updates.setChannel(c)}
              >
                {t(`update.channel.${c}` as const)}
              </button>
            ))}
          </div>
        </div>
        <div className="am-hint">{t(`update.channelHint.${u.channel}` as const)}</div>
      </div>
      <div className="am-row" title={t("update.autoHint")}>
        <label className="am-label" htmlFor={autoId}>
          {t("update.auto")}
        </label>
        <input
          id={autoId}
          type="checkbox"
          className="switch"
          checked={u.autoCheck}
          onChange={(e) => void updates.setAutoCheck(e.target.checked)}
        />
      </div>
    </Group>
  );
}

/** 这个构建没有更新源（自己编译的、网页版）：说明一下，不显示一堆用不上的按钮 */
function UpdateUnavailable() {
  const t = useT();
  return (
    <Group title={t("settings.section.update")} scope="local">
      <Row label={t("update.title")}>
        <span className="muted small">{t("update.unavailable")}</span>
      </Row>
    </Group>
  );
}

/** 更新现在怎么样了 */
function updateStateText(u: UpdateStatus): string {
  switch (u.state) {
    case "idle":
      return t("update.idle");
    case "checking":
      return t("update.checking");
    case "upToDate":
      return t("update.upToDate");
    case "available":
      return t("update.available", { version: u.release.version });
    case "downloading": {
      const pct = u.total > 0 ? Math.min(100, Math.floor((u.received * 100) / u.total)) : 0;
      return t("update.downloading", { version: u.release.version, pct });
    }
    case "installing":
      return t("update.installing", { version: u.release.version });
    case "failed": {
      const reason = updateProblemText(u.problem);
      return u.release
        ? t("update.failedInstall", { version: u.release.version, reason })
        : t("update.failedCheck", { reason });
    }
  }
}

/** 更新那一行右边的按钮：找到了新版本是"更新"（不能自己装时是"去下载"），没能更新是"重试"，其它时候是"检查更新" */
function UpdateButton({ u }: { u: UpdateStatus }) {
  const t = useT();
  const updates = api.updates;
  if (!updates || u.state === "downloading" || u.state === "installing") return null;
  const release = "release" in u ? u.release : null;
  const manual = !u.canInstall || (u.state === "failed" && u.problem.kind === "noPermission");
  if (release) {
    const label = manual ? t("update.download") : t(u.state === "failed" ? "update.retry" : "update.install");
    // 图标和文字不能糊成一片：accent 按钮上文字是纯白，图标单独压一档不透明度（见 styles.css 的
    // `.chip-btn.accent > svg`），一眼能看出这是「下载并更新」的按钮
    return (
      <button className="chip-btn accent" onClick={() => void updates.install()}>
        <IconDown size={13} />
        <span>{label}</span>
      </button>
    );
  }
  return (
    <button className="chip-btn" disabled={u.state === "checking"} onClick={() => void updates.check()}>
      <IconRefresh size={13} className={u.state === "checking" ? "spin" : undefined} />
      <span>{t("update.check")}</span>
    </button>
  );
}

// ───────────────────── 关于 ─────────────────────

/** 关于：是什么、什么版本、配置文件和我的设备保存在哪（长路径可复制） */
export function AboutGroup() {
  const t = useT();
  const app = useStore((s) => s.app);
  const web = api.kind === "web";
  const [signedIn, setSignedIn] = useState(false);
  useEffect(() => {
    let alive = true;
    void api.needsLogin?.().then((on) => {
      if (alive) setSignedIn(on);
    });
    return () => {
      alive = false;
    };
  }, []);
  const version = t(web ? "menu.versionWeb" : "menu.version", { version: app?.version ?? "—" });
  return (
    <Group title={t("settings.section.about")} scope="local">
      <div className="settings-about">
        <Logo size={38} />
        <div className="am-head-text">
          <div className="am-name">Airhand</div>
          <div className="muted small">{version}</div>
        </div>
      </div>
      {/* 设置、本机的控制码、我的设备都在这个文件里 */}
      {app?.configPath && (
        <div className="am-row am-stack" title={t("menu.configHint")}>
          <div className="am-row-line">
            <span className="am-label">{t("menu.config")}</span>
            <CopyButton text={app.configPath} />
          </div>
          <div className="am-path">{breakablePath(app.configPath)}</div>
        </div>
      )}
      <div className="am-row am-stack">
        <div className="am-hint">{web ? t("settings.about.hintWeb") : t("settings.about.hint")}</div>
      </div>
      {/* 网页版的登录状态是一个长期 Cookie：公用电脑、或者想换个人用，得有个正经的退出口。
          服务端没设访问密码时没有"登录"可言，这一行就不出现 */}
      {web && signedIn && (
        <div className="am-row am-stack">
          <div className="am-row-line">
            <span className="am-label">{t("settings.logout")}</span>
            <button className="ghost-btn" onClick={() => void api.logout?.()}>
              {t("settings.logoutAction")}
            </button>
          </div>
          <div className="am-hint">{t("settings.logoutHint")}</div>
        </div>
      )}
    </Group>
  );
}
