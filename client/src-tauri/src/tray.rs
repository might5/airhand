//! 系统托盘：图标 + 右键菜单。菜单只留几项——一行状态（被控端在不在跑、连上服务器没有、
//! 几台设备在控制本机、有没有新版本）、控制码（点一下复制）、缺权限时的提示、打开控制台、退出。
//! 其余开关都在控制台的设置面板里（见 `crate::config` 的 `settings_get` / `settings_set`）。

use std::sync::OnceLock;

use tauri::image::Image;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Wry};

use crate::status::{AppStatus, Mode};
use crate::update::{UpdateProblem, UpdateState};
use airhand_link::{Problem, ServerState};

const TRAY_ID: &str = "airhand";
static ICON_PNG: &[u8] = include_bytes!("../icons/tray.png");
/// macOS 的菜单栏用模板图（纯黑 + alpha）：系统按菜单栏明暗自动反色，和旁边的图标才是一个色系；
/// 彩色方块图标只留给 Windows / Linux 的托盘。
#[cfg(target_os = "macos")]
static ICON_MAC_PNG: &[u8] = include_bytes!("../icons/tray-mac.png");

#[cfg_attr(target_os = "macos", allow(dead_code))]
fn icon_online() -> Image<'static> {
    static IMG: OnceLock<Image<'static>> = OnceLock::new();
    IMG.get_or_init(|| Image::from_bytes(ICON_PNG).expect("tray icon").to_owned())
        .clone()
}

/// 未连接时使用灰色图标（运行时由彩色图标去色生成，不需要额外资源文件）。
#[cfg_attr(target_os = "macos", allow(dead_code))]
fn icon_offline() -> Image<'static> {
    static IMG: OnceLock<Image<'static>> = OnceLock::new();
    IMG.get_or_init(|| {
        let src = icon_online();
        let mut rgba = src.rgba().to_vec();
        for px in rgba.as_chunks_mut::<4>().0 {
            let l = (px[0] as u32 * 30 + px[1] as u32 * 59 + px[2] as u32 * 11) / 100;
            let l = (l * 3 / 4 + 40).min(255) as u8;
            px[0] = l;
            px[1] = l;
            px[2] = l;
            px[3] = (px[3] as u32 * 85 / 100) as u8;
        }
        Image::new_owned(rgba, src.width(), src.height())
    })
    .clone()
}

/// macOS 菜单栏图标：模板图本身只有 alpha，未连接时把 alpha 压下去（半透明）来区分状态。
#[cfg(target_os = "macos")]
fn icon_mac(dim: bool) -> Image<'static> {
    static ONLINE: OnceLock<Image<'static>> = OnceLock::new();
    static DIMMED: OnceLock<Image<'static>> = OnceLock::new();
    let make = || {
        let src = Image::from_bytes(ICON_MAC_PNG).expect("tray icon");
        let mut rgba = src.rgba().to_vec();
        if dim {
            for px in rgba.as_chunks_mut::<4>().0 {
                px[3] = (px[3] as u32 * 45 / 100) as u8;
            }
        }
        Image::new_owned(rgba, src.width(), src.height())
    };
    if dim {
        DIMMED.get_or_init(make)
    } else {
        ONLINE.get_or_init(make)
    }
    .clone()
}

/// 按当前连接状态挑图标（macOS 走模板图，其它平台走彩色/灰度图）。
fn icon_for(online: bool) -> Image<'static> {
    #[cfg(target_os = "macos")]
    {
        icon_mac(!online)
    }
    #[cfg(not(target_os = "macos"))]
    {
        if online {
            icon_online()
        } else {
            icon_offline()
        }
    }
}

/// 能否显示托盘图标。
///
/// Linux 的托盘图标依赖 AppIndicator 库（运行时动态加载），没有安装时 tray-icon 会直接 panic
/// （发布版 panic 即退出），所以先检查一下：没有的话不显示托盘，被控端照常工作，控制码写在日志里。
pub fn available() -> bool {
    #[cfg(target_os = "linux")]
    {
        let names = [
            c"libayatana-appindicator3.so.1",
            c"libappindicator3.so.1",
            c"libayatana-appindicator3.so",
            c"libappindicator3.so",
        ];
        let found = names.iter().any(|n| unsafe {
            let h = libc::dlopen(n.as_ptr(), libc::RTLD_LAZY | libc::RTLD_LOCAL);
            if !h.is_null() {
                libc::dlclose(h);
            }
            !h.is_null()
        });
        if !found {
            tracing::warn!(
                "AppIndicator library not found, can't show the tray icon (install libayatana-appindicator3-1); the control code is logged below"
            );
        }
        found
    }
    #[cfg(not(target_os = "linux"))]
    true
}

pub fn create(app: &AppHandle) -> tauri::Result<TrayIcon> {
    let st = AppStatus::default();
    let builder = TrayIconBuilder::with_id(TRAY_ID);
    // Linux 的 AppIndicator 只接受图标文件：放到单独的临时目录里，退出时整个删掉
    #[cfg(target_os = "linux")]
    let builder = builder.temp_dir_path(crate::ephemeral::process_dir().join("tray"));
    let builder = builder.icon(icon_for(false));
    // 模板图：系统自动按菜单栏的明暗反色，不用为浅色/深色各准备一套
    #[cfg(target_os = "macos")]
    let builder = builder.icon_as_template(true);
    builder
        .tooltip("Airhand")
        .menu(&build_menu(app, &st)?)
        // macOS 保留左键菜单；Windows 用左键双击打开控制台。
        .show_menu_on_left_click(cfg!(target_os = "macos"))
        .on_menu_event(|app, event| crate::on_menu(app, event.id().as_ref()))
        .on_tray_icon_event(|tray, event| {
            // macOS 上左键弹出的是菜单（菜单里有"打开控制台"），不再另外打开控制台
            if cfg!(target_os = "macos") {
                return;
            }
            match event {
                #[cfg(windows)]
                TrayIconEvent::DoubleClick {
                    button: MouseButton::Left,
                    ..
                } => crate::set_mode(tray.app_handle(), Mode::Controller),
                TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                } => crate::on_tray_left_click(tray.app_handle()),
                _ => {}
            }
        })
        .build(app)
}

/// 拿掉托盘图标（在主线程上调用）：
/// * macOS 卸载时：AppKit 移除图标时会改写 App 自己的偏好设置（清掉图标的位置等），要在删偏好设置之前做，
///   删完之后再移除会留下一个空的偏好设置文件（见 `uninstall::remove_preferences`）；
/// * Windows 仅为当前用户安装的那一份让开时：被控端已经停了，菜单里的控制码、连接状态都不对了
#[cfg(any(target_os = "macos", windows))]
pub fn remove(app: &AppHandle) {
    drop(app.remove_tray_by_id(TRAY_ID));
}

/// 菜单栏程序没有前台窗口，把选目录面板、提示和卸载确认带到用户面前。
#[cfg(target_os = "macos")]
pub fn front_panel(mtm: objc2::MainThreadMarker, window: &objc2_app_kit::NSWindow) {
    #[allow(deprecated)]
    objc2_app_kit::NSApplication::sharedApplication(mtm).activateIgnoringOtherApps(true);
    window.setLevel(objc2_app_kit::NSModalPanelWindowLevel);
}

fn label(app: &AppHandle, text: impl AsRef<str>) -> tauri::Result<MenuItem<Wry>> {
    MenuItem::new(app, text, false, None::<&str>)
}

fn server_line(server: &ServerState) -> String {
    match server {
        ServerState::Connecting => tr!("服务器：连接中…", "Server: connecting…"),
        ServerState::Connected => tr!("服务器：已连接 ●", "Server: connected ●"),
        // 只显示原因的种类；详细的技术信息在日志里
        ServerState::Disconnected { reason } => server_problem(reason),
    }
}

fn build_menu(app: &AppHandle, st: &AppStatus) -> tauri::Result<Menu<Wry>> {
    let menu = Menu::new(app)?;
    // 托盘菜单只留一眼要看的、天天要点的几项：开关和别的杂事都在控制台的设置面板里
    let (line, clickable) = status_line(st);
    if clickable {
        // 有新版本能自己装：点这一行就顺手装上（和以前"⬆ 有新版本"那一项一样）
        menu.append(&item(app, "update_install", line)?)?;
    } else {
        menu.append(&label(app, line)?)?;
    }
    menu.append(&PredefinedMenuItem::separator(app)?)?;
    // 控制码：点一下就复制（还没连上服务器、不知道码时只说一句）
    match st.host.code {
        Some(code) if st.host.server == ServerState::Connected => {
            let code = airhand_proto::format_code(code);
            menu.append(&item(
                app,
                "copy_code",
                tr!(
                    "控制码 {code}（点击复制）",
                    "Control code {code} (click to copy)"
                ),
            )?)?;
        }
        _ => menu.append(&label(
            app,
            tr!(
                "控制码：连上服务器后显示",
                "Control code: shown once connected to the server"
            ),
        )?)?,
    }
    // 配对码：点一下也复制（被控端还没启动、算不出码时只说一句）。和控制码一样按 3+3 断开；
    // 复制出去的是纯数字（`copy_pairing` 那边直接发运行状态里的那份）
    let pairing = st
        .host
        .pairing
        .as_deref()
        .map(airhand_proto::format_pairing);
    match &pairing {
        Some(pairing) => menu.append(&item(
            app,
            "copy_pairing",
            tr!(
                "配对码 {pairing}（点击复制）",
                "Pairing code {pairing} (click to copy)"
            ),
        )?)?,
        None => menu.append(&label(
            app,
            tr!(
                "配对码：被控端启动后显示",
                "Pairing code: shown once the host starts"
            ),
        )?)?,
    }
    // 权限没给全时才有：点了打开系统设置里对应的页面
    #[cfg(target_os = "macos")]
    permission_items(app, &menu)?;
    menu.append(&PredefinedMenuItem::separator(app)?)?;
    // 设置：和原生菜单的「设置…」（Cmd+,）是同一个面板，点这一项直接打开发那个浮层，
    // 不用先进控制台再找齿轮
    menu.append(&item(app, "open_settings", tr!("设置…", "Settings…"))?)?;
    menu.append(&item(app, "console", tr!("打开控制台", "Open console"))?)?;
    menu.append(&item(app, "quit", tr!("退出", "Quit"))?)?;
    Ok(menu)
}

/// 状态行（菜单第一项）：被控端在不在跑、连上服务器没有、现在几台设备在控制本机、有没有新版本，
/// 合成一行。返回（这一行的字，点了是不是去更新）
fn status_line(st: &AppStatus) -> (String, bool) {
    let mut parts: Vec<String> = Vec::new();
    // Windows 安装版：被控端在系统服务里，服务有没有在跑、在不在当前这个用户这里
    if let Some(svc) = st.service {
        if !svc.running {
            parts.push(tr!("被控端服务未运行", "Host service not running"));
        } else if svc.elsewhere {
            parts.push(tr!(
                "被控端在另一个用户那里运行",
                "Host runs for the other user at the screen"
            ));
        }
    }
    if st.shows_host() {
        parts.push(server_line(&st.host.server));
        let n = st.host.controllers.len();
        if n > 0 {
            parts.push(controlled_by(n));
        }
    } else {
        // 控制端模式：说的是控制台和服务器连上没有
        parts.push(server_line(&st.controller));
    }
    // 自动更新：有新版本、正在下载 / 安装、没更新成功时接着说一句
    let mut clickable = false;
    if st.update.enabled {
        match &st.update.state {
            UpdateState::Available { release } => {
                let v = &release.version;
                if st.update.can_install {
                    // 点这一行就在菜单里直接装上
                    clickable = true;
                    parts.push(tr!(
                        "有新版本 v{v}（点击更新）",
                        "v{v} is available (click to update)"
                    ));
                } else {
                    parts.push(tr!("有新版本 v{v}", "v{v} is available"));
                }
            }
            UpdateState::Downloading {
                release,
                received,
                total,
            } => {
                let pct = (received * 100).checked_div(*total).unwrap_or(0).min(100);
                parts.push(tr!(
                    "正在下载 v{v}… {pct}%",
                    "Downloading v{v}… {pct}%",
                    v = &release.version
                ));
            }
            UpdateState::Installing { release } => parts.push(tr!(
                "正在安装 v{v}…",
                "Installing v{v}…",
                v = &release.version
            )),
            UpdateState::Failed {
                problem,
                release: Some(release),
            } => {
                let why = update_problem(problem);
                parts.push(tr!(
                    "没能更新到 v{v}：{why}",
                    "Couldn't update to v{v}: {why}",
                    v = &release.version
                ));
            }
            UpdateState::Failed {
                problem,
                release: None,
            } => {
                let why = update_problem(problem);
                parts.push(tr!(
                    "没能检查更新：{why}",
                    "Couldn't check for updates: {why}"
                ));
            }
            _ => {}
        }
    }
    (parts.join(" · "), clickable)
}

/// macOS：没给的权限各占一行，点了打开系统设置里对应的页面。权限都给了就什么也不显示
#[cfg(target_os = "macos")]
fn permission_items(app: &AppHandle, menu: &Menu<Wry>) -> tauri::Result<()> {
    let p = crate::host::macos::permissions();
    if !p.screen {
        menu.append(&item(
            app,
            "perm_screen",
            tr!(
                "⚠ 需要“屏幕与系统录音”权限（点击打开设置）",
                "⚠ Needs Screen & System Audio Recording permission (click to open Settings)"
            ),
        )?)?;
    }
    if !p.input {
        menu.append(&item(
            app,
            "perm_input",
            tr!(
                "⚠ 需要“辅助功能”权限才能操作本机（点击打开设置）",
                "⚠ Needs Accessibility permission to be controlled (click to open Settings)"
            ),
        )?)?;
    }
    Ok(())
}

fn item(app: &AppHandle, id: &str, text: String) -> tauri::Result<MenuItem<Wry>> {
    MenuItem::with_id(app, id, text, true, None::<&str>)
}

/// 为什么没能更新（详细的技术信息在日志里）
fn update_problem(p: &UpdateProblem) -> String {
    match p {
        UpdateProblem::Network { .. } => tr!("连不上 GitHub", "can't reach GitHub"),
        UpdateProblem::Corrupted => tr!("下载的文件校验不对", "the download failed verification"),
        UpdateProblem::Declined => tr!("没有得到允许", "permission wasn't granted"),
        UpdateProblem::NoPermission => tr!(
            "没有权限替换 Airhand，请用管理员账户更新或手动下载",
            "no permission to replace Airhand, update from an administrator account or download it manually"
        ),
        UpdateProblem::Install { .. } => tr!("安装失败", "installation failed"),
    }
}

fn server_problem(p: &Problem) -> String {
    match p {
        Problem::ServerUnreachable { .. } => tr!("服务器：无法连接", "Server: can't connect"),
        Problem::CertMismatch => tr!("服务器：证书指纹不匹配", "Server: certificate mismatch"),
        Problem::Incompatible { server, client } if server > client => {
            tr!(
                "服务器：版本不兼容，请更新 Airhand",
                "Server: incompatible, please update Airhand"
            )
        }
        Problem::Incompatible { .. } => tr!(
            "服务器：版本不兼容，请更新服务器",
            "Server: incompatible, please update the server"
        ),
        _ => tr!("服务器：连接已断开", "Server: disconnected"),
    }
}

fn controlled_by(n: usize) -> String {
    match n {
        1 => tr!("正在被 1 个控制端控制", "Being controlled by 1 controller"),
        _ => tr!(
            "正在被 {n} 个控制端控制",
            "Being controlled by {n} controllers"
        ),
    }
}

pub fn refresh(app: &AppHandle, st: &AppStatus) {
    let Some(tray) = app.tray_by_id(TRAY_ID) else {
        return;
    };
    if let Ok(menu) = build_menu(app, st) {
        let _ = tray.set_menu(Some(menu));
    }
    // Windows 安装版：没连上服务里的被控端时，被控端的状态没有意义
    let host_known = st.service.is_none_or(|s| s.connected);
    let online = if st.shows_host() {
        host_known && st.host.server == ServerState::Connected
    } else {
        st.controller == ServerState::Connected
    };
    // macOS 必须用 set_icon_with_as_template：单独 set_icon 会把 NSImage 的模板标记重置成
    // false（tray-icon 内部固定传 false），刷新一次之后图标就不再跟随菜单栏明暗反色，
    // 深色壁纸下黑图标直接看不见。这一步把图标和模板标记一起设置，顺便避免闪一下。
    let _ = tray.set_icon_with_as_template(Some(icon_for(online)), cfg!(target_os = "macos"));
    let code_line = |code: u32| {
        let code = airhand_proto::format_code(code);
        tr!("控制码 {code}", "Control code {code}")
    };
    let (shown, server, code) = if st.shows_host() {
        (Mode::Host, &st.host.server, st.host.code)
    } else {
        (Mode::Controller, &st.controller, None)
    };
    let controllers = st.host.controllers.len();
    let tip = match (shown, server, code) {
        (Mode::Host, _, _) if !host_known => match st.service {
            Some(s) if s.running => tr!("Airhand · 被控端", "Airhand · Host"),
            _ => tr!(
                "Airhand · 被控端服务未运行",
                "Airhand · Host service not running"
            ),
        },
        (Mode::Host, ServerState::Connected, Some(code)) if controllers > 0 => {
            format!(
                "Airhand · {}\n{}",
                controlled_by(controllers),
                code_line(code)
            )
        }
        (Mode::Host, ServerState::Connected, Some(code)) => {
            format!("Airhand · {}\n{}", tr!("被控端", "Host"), code_line(code))
        }
        (Mode::Host, ServerState::Connected, None) => tr!("Airhand · 被控端", "Airhand · Host"),
        (Mode::Controller, ServerState::Connected, _) => {
            tr!("Airhand · 控制端", "Airhand · Controller")
        }
        (_, ServerState::Connecting, _) => tr!(
            "Airhand · 正在连接服务器…",
            "Airhand · Connecting to server…"
        ),
        (_, ServerState::Disconnected { .. }, _) => tr!(
            "Airhand · 未连接服务器",
            "Airhand · Not connected to server"
        ),
    };
    // 找到了新版本：鼠标停在图标上就看得到
    let tip = match &st.update.state {
        UpdateState::Available { release } if st.update.enabled => {
            let v = &release.version;
            format!("{tip}\n{}", tr!("有新版本 v{v}", "Update available: v{v}"))
        }
        _ => tip,
    };
    let _ = tray.set_tooltip(Some(tip));
}
