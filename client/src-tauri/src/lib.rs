//! Airhand 客户端：同一个二进制既是被控端也是控制端。
//!
//! * 启动后默认是**被控端**：只有托盘图标，没有任何窗口；
//! * 托盘菜单可切换为**控制端**：打开现代化控制台，可同时控制多台电脑。Windows 上打开控制台时被控端照常运行，
//!   打开控制台时被控端照常运行，本机一直能被控制（见 [`status::HOST_WITH_CONSOLE`]）；
//! * Windows 需要安装：为所有用户安装时被控端作为系统服务运行（见 `winsvc`），托盘只负责显示和操作；
//!   仅为当前用户安装时（见 `winsvc::user`）没有系统服务，和调试构建直接运行时一样，被控端在本进程里运行。
//!   macOS / Linux 的被控端一直在本进程里运行；
//! * macOS 的登录时自动启动是系统的登录项（见 [`login_item`]），第一次从"应用程序"文件夹运行时默认打开；
//! * 配置和数据只有一个 `config.toml`（见 [`config`]）：服务器设置、本机的控制码、控制台的"我的设备"
//!   （见 [`devices`]）。Windows 在安装目录，macOS 在 `~/Library/Application Support/app.airhand.client/`，
//!   Linux 在 `~/.config/airhand/`；被删掉了会自动重新生成。其余运行时产生的文件退出时删除（见 [`ephemeral`]）；
//! * 界面支持中文 / 英文，默认跟随系统语言，选过的记在 `config.toml` 里（见 [`i18n`]）；
//! * macOS 可以在远程控制时暂停 AWDL（隔空投送等用的 Wi-Fi 直连），走 Wi-Fi 时不再周期性地卡顿（见 `awdl`）；
//! * 自动检查更新（GitHub Releases，正式版 / 预发布版两个通道），托盘菜单、控制台里一键更新（见 [`update`]）。

// 最先声明：其它模块都要用到 `tr!`
#[macro_use]
mod i18n;
#[cfg(target_os = "macos")]
mod awdl;
// 本机命令行（`airhand status` 之类）：和界面读写同一份配置与凭据（见 cli.rs）
mod cli;
mod clipboard;
mod clipfiles;
mod config;
mod confirm;
mod console;
mod credentials;
// 运行中的界面给命令行开的一扇本机小门（`ctl.json` + 回环端口，见 ctl.rs）
mod ctl;
mod devices;
#[cfg(test)]
mod e2e;
mod ephemeral;
mod fullscreen;
// 原生玻璃后端：功能层的真实材质（悬浮球 + 工具栏浮条 / 弹层 / 沉浸工具条的矩形玻璃）。
// 材质与退路都在 glass.rs 里，启用点是下方 `glass::init`（只在 macOS 上建视图）。
mod glass;
pub mod host;
#[cfg(target_os = "macos")]
mod login_item;
#[cfg(target_os = "macos")]
mod menu;
mod popout;
mod prefs;
mod single_instance;
pub mod status;
mod sysinfo;
mod theme;
mod tray;
#[cfg(target_os = "macos")]
mod uninstall;
mod update;
#[cfg(windows)]
mod winsvc;

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use airhand_link::controller::ControllerService;
use airhand_link::secure::Identity;
use airhand_link::{Problem, ServerState};
use serde::Serialize;
use tauri::webview::{PermissionKind, PermissionResponse};
use tauri::{AppHandle, Emitter, Manager, RunEvent, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tracing::{debug, info, warn};

use host::{HostCmd, HostCode, HostService};
use i18n::Lang;
use status::{HostStatus, Mode, StatusHub};

const CONSOLE: &str = "main";

/// 控制台窗口的大小
const CONSOLE_W: f64 = 1360.0;
const CONSOLE_H: f64 = 860.0;
/// 托盘「设置…」单独开出来的小窗口：正好放得下一块设置面板（见 [`open_settings`]）
const SETTINGS_W: f64 = 1000.0;
const SETTINGS_H: f64 = 740.0;
/// 这只窗口从「只改设置」换回了整只控制台（见 [`open_console`]），界面据此收起设置面板
const SETTINGS_ONLY_CHANGED: &str = "settings-only-changed";

/// 正在退出（或卸载）：关掉控制台时不再切回被控端（见 [`on_console_destroyed`]）
static EXITING: AtomicBool = AtomicBool::new(false);

pub struct AppState {
    hub: StatusHub,
    services: Mutex<Services>,
    /// 本机的控制码：本进程里的被控端停下再启动（macOS / Linux 打开、关掉控制台）时接着用它
    host_code: HostCode,
    console_opening: AtomicBool,
    /// 托盘菜单点了「设置…」，而控制台是这一次才打开的：界面挂上之后自己来取（见 [`take_pending_settings`]）
    open_settings: AtomicBool,
    /// 这次建的窗口只是为了改设置（托盘「设置…」而当时没有控制台）：
    /// 窗口小一些，界面只画设置面板、不画标签栏和连接页，关掉面板就等于关掉这个窗口
    settings_only: AtomicBool,
    webview_dirs: Mutex<Vec<PathBuf>>,
    /// Windows 安装版：被控端在系统服务里运行（托盘只负责显示和操作），切换模式不影响它
    #[cfg_attr(not(windows), allow(dead_code))]
    service_mode: bool,
    /// 控制台连过来的 WebSocket 地址（第一次要的时候开始监听，见 [`console`]）
    console: tokio::sync::OnceCell<String>,
    /// 当前控制台的控制端服务（见 `airhand_link::console::Setup::publish`）：
    /// 解锁密码走 Tauri 命令直接交给它，不经过控制台的 JSON
    controller: Arc<Mutex<Option<Arc<ControllerService>>>>,
    /// 自动更新（启动时开始；这个构建没有更新源时没有，见 [`update`]）
    updater: std::sync::OnceLock<update::Updater>,
    /// 主窗口的外观（见 [`theme`]）
    theme: Mutex<theme::Theme>,
}

#[derive(Default)]
struct Services {
    host: Option<Hosting>,
    /// 控制端模式：控制台的身份（端到端加密）。控制端服务每个控制台连接一个，在 [`console`] 里
    controller: Option<Identity>,
}

/// 被控端在哪里运行
enum Hosting {
    /// 本进程里
    InProcess(HostService),
    /// Windows 安装版：系统服务里，托盘经命名管道和它通信
    #[cfg(windows)]
    Service(winsvc::ipc::AgentLink),
}

/// 托盘菜单里对配对的操作
#[derive(Debug, Clone, Copy)]
enum PairingCmd {
    /// 换一个配对码（暂停了的配对随之恢复）
    NewCode,
    /// 忘掉所有配对过的控制端
    Forget,
}

impl Hosting {
    fn send(&self, cmd: HostCmd) {
        match self {
            Hosting::InProcess(h) => h.send(cmd),
            #[cfg(windows)]
            Hosting::Service(link) => link.send(match cmd {
                HostCmd::KickAll => winsvc::ipc::ToAgent::KickAll,
                HostCmd::KickSession(session_id) => {
                    winsvc::ipc::ToAgent::KickSession { session_id }
                }
                HostCmd::NewCode => winsvc::ipc::ToAgent::NewCode,
            }),
        }
    }

    /// 托盘菜单里切换"结束远程后锁屏"（见 `host::ending`）。`hub`：本进程里的被控端用的状态（就是托盘的）
    fn set_lock_on_end(&self, hub: &StatusHub, on: bool) {
        match self {
            Hosting::InProcess(_) => {
                let hub = hub.clone();
                // 要写配置文件，不在主线程上做
                std::thread::spawn(move || host::set_lock_on_end(&hub, on));
            }
            #[cfg(windows)]
            Hosting::Service(link) => link.send(winsvc::ipc::ToAgent::SetLockOnEnd { on }),
        }
    }

    /// 托盘菜单里切换"允许远程解锁本机屏幕"（见 `host::unlock`）。`hub`：本进程里的被控端用的状态（就是托盘的）
    fn set_auto_unlock(&self, hub: &StatusHub, on: bool) {
        match self {
            Hosting::InProcess(_) => {
                let hub = hub.clone();
                // 要写配置文件，不在主线程上做
                std::thread::spawn(move || host::set_auto_unlock(&hub, on));
            }
            // 服务里的被控端：交给服务去写，服务在安装目录里有写权限
            #[cfg(windows)]
            Hosting::Service(link) => link.send(winsvc::ipc::ToAgent::SetAutoUnlock { on }),
        }
    }

    /// 菜单里切换"不自动睡眠"（macOS，见 `host::power`）。`hub`：本进程里的被控端用的状态（就是托盘的）
    fn set_prevent_sleep(&self, hub: &StatusHub, on: bool) {
        match self {
            Hosting::InProcess(_) => {
                let hub = hub.clone();
                // 要写配置文件，不在主线程上做
                std::thread::spawn(move || host::set_prevent_sleep(&hub, on));
            }
            // 服务里的被控端没有这一项（`HostStatus::prevent_sleep` 是 `None`，菜单里不显示）
            #[cfg(windows)]
            Hosting::Service(_) => {}
        }
    }

    fn pairing(&self, cmd: PairingCmd) {
        match self {
            Hosting::InProcess(h) => {
                let gate = h.gate().clone();
                // 要写配置文件，不在主线程上做
                std::thread::spawn(move || match cmd {
                    PairingCmd::NewCode => gate.new_pairing_code(),
                    PairingCmd::Forget => gate.forget_paired(),
                });
            }
            #[cfg(windows)]
            Hosting::Service(link) => link.send(match cmd {
                PairingCmd::NewCode => winsvc::ipc::ToAgent::NewPairingCode,
                PairingCmd::Forget => winsvc::ipc::ToAgent::ForgetPaired,
            }),
        }
    }
}

// ───────────────────────────── 模式切换 ─────────────────────────────

/// 切换后台服务（不涉及窗口）。被控端一直运行（系统服务里，或者本进程里，见
/// [`status::HOST_WITH_CONSOLE`]），只启停控制端。
fn switch_services(app: &AppHandle, mode: Mode) {
    let state = app.state::<AppState>();
    let current = state.hub.borrow().mode;
    if current != mode {
        info!(?mode, "switching mode");
        // 被控端不跟着模式启停：打开控制台时照常运行，本机一直能被控制
        let host_follows = !status::HOST_WITH_CONSOLE;
        let mut sv = state.services.lock().unwrap();
        // 先停止旧服务（Drop 即中止并断开连接），再启动新服务
        sv.controller = None;
        if host_follows {
            sv.host = None;
        }
        state.hub.send_modify(|s| {
            s.mode = mode;
            s.controller = ServerState::Connecting;
            if host_follows {
                s.host = HostStatus::default();
            }
        });
        match mode {
            Mode::Host if host_follows => {
                sv.host = Some(Hosting::InProcess(HostService::start(
                    state.hub.clone(),
                    state.host_code.clone(),
                )));
                #[cfg(target_os = "macos")]
                host::macos::request_permissions();
            }
            Mode::Host => {}
            Mode::Controller => {
                // 控制台的身份（端到端加密）：第一次用时生成，记进 config.toml。
                // 控制端服务在控制台连上来时启动（见 console）
                let (identity, new_key) = config::controller_identity();
                if let Some(key) = new_key {
                    save_controller_key(&sv, key);
                }
                sv.controller = Some(identity);
            }
        }
    }
}

/// 记下控制台新生成的身份。Windows 安装版：配置文件由服务里的被控端维护，经命名管道交给它写
#[cfg_attr(not(windows), allow(unused_variables))]
fn save_controller_key(sv: &Services, key: String) {
    #[cfg(windows)]
    if let Some(Hosting::Service(link)) = &sv.host {
        link.send(winsvc::ipc::ToAgent::SaveControllerKey { key });
        return;
    }
    std::thread::spawn(move || {
        if let Err(e) = config::save_controller_key(&key) {
            warn!("can't save the console's identity: {e:#}");
        }
    });
}

fn set_mode(app: &AppHandle, mode: Mode) {
    switch_services(app, mode);
    match mode {
        Mode::Controller => open_console(app),
        Mode::Host => {
            if let Some(w) = app.get_webview_window(CONSOLE) {
                let _ = w.destroy();
            }
        }
    }
}

/// macOS：是否在程序坞里显示图标（也决定能不能用 Command+Tab 切换到控制台）。
/// 只有托盘图标时是"辅助程序"，打开控制台时变成普通程序。
#[cfg(target_os = "macos")]
fn show_in_dock(app: &AppHandle, visible: bool) {
    let policy = if visible {
        tauri::ActivationPolicy::Regular
    } else {
        tauri::ActivationPolicy::Accessory
    };
    let _ = app.set_activation_policy(policy);
}

fn open_console(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    show_in_dock(app, true);
    if let Some(w) = app.get_webview_window(CONSOLE) {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
        return;
    }
    // 双击后的松键也会请求打开控制台；前一次还在异步建窗时不再创建。
    if app
        .state::<AppState>()
        .console_opening
        .swap(true, Ordering::AcqRel)
    {
        return;
    }
    let app = app.clone();
    // 托盘「设置…」开的小窗口（见 open_settings）：尺寸按设置面板来，min 也宽松一点
    let settings_only = app
        .state::<AppState>()
        .settings_only
        .load(Ordering::Acquire);
    let (size, min_size) = if settings_only {
        ((SETTINGS_W, SETTINGS_H), (720.0, 560.0))
    } else {
        ((CONSOLE_W, CONSOLE_H), (820.0, 560.0))
    };
    // Windows 上在主线程同步创建 WebView2 可能死锁，放到异步任务中创建
    tauri::async_runtime::spawn(async move {
        let handle = app.clone();
        let theme = *app.state::<AppState>().theme.lock().unwrap();
        let builder =
            WebviewWindowBuilder::new(&app, CONSOLE, WebviewUrl::App("index.html".into()))
                // 把对方的一个显示器放到单独的窗口里（见 popout）
                .on_new_window(move |url, features| popout::on_new_window(&handle, url, features));
        // WebView2 / WebKitGTK 需要一个数据目录（放在临时目录里，用完删除，见 ephemeral）；
        // macOS 的 WKWebView 没有这个概念，隐私模式下不保存网页数据（WebKit 自己在系统临时目录里建的目录见 ephemeral）
        #[cfg(not(target_os = "macos"))]
        let builder = {
            let dir = ephemeral::new_dir();
            app.state::<AppState>()
                .webview_dirs
                .lock()
                .unwrap()
                .push(dir.clone());
            builder.data_directory(dir)
        };
        let builder = builder
            .title(console_title())
            // 首屏就用当前语言（之后的切换通过 lang-changed 事件通知）
            // settings_only 也一并注入：界面靠它第一帧就知道自己是「只改设置」的那只窗口，
            // 直接摆出面板（见前端 lib/store.ts 的 BOOT_SETTINGS_ONLY）——若等 take_pending_settings
            // 那句异步 invoke 回来，窗口已经露出来一帧了，用户看到的就是「闪一下只剩红绿灯」
            // prefs 一并注入：控制台窗口是隐私模式（下面 `.incognito(true)`），localStorage 存不住东西，
            // 「连接默认」里的那些选择靠它才活得过下次启动（见 prefs.rs、前端 lib/prefs.ts）
            .initialization_script(format!(
                "window.__AIRHAND_LANG__ = {:?}; window.__AIRHAND_THEME__ = {:?}; window.__AIRHAND_SETTINGS_ONLY__ = {:?}; {}",
                i18n::current().code(),
                theme.code(),
                settings_only,
                prefs::boot_script()
            ))
            .inner_size(size.0, size.1)
            .min_inner_size(min_size.0, min_size.1)
            .center()
            // 「只改设置」的窗口建出来先藏着，等网页首帧（console_ready）再显示：它顶上那条空白
            // 和面板要是分两拍出现，看着就是「闪一下、只剩红绿灯」。控制台仍然一建好就显示
            .visible(!settings_only)
            .incognito(true)
            .disable_drag_drop_handler()
            .theme(theme.native())
            .theme(theme.native());
        // 窗口底色分端处理：
        // * Windows：整窗透明、标题栏让给系统材质（见下面的 transparent + set_effects），铺一层实色会把
        //   材质整片盖住，首帧防闪白改由界面自己的 --bg 兜底；
        // * macOS：同样开透明（功能层的矩形玻璃要挂在 webview 之下才看得见，见 glass.rs），窗口层不能铺
        //   任何实色——NSWindow 的 backgroundColor 只要是不透明色，就会把 webview 之下的玻璃挡死；
        // * Linux / 网页版：窗口本来就是实底，铺一层和 --bg 完全一样的实色防首帧闪白。
        #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
        let builder = builder.background_color(theme::background(theme.dark().unwrap_or(true)));
        // 无边框：标题栏就是控制台顶部的标签栏（拖动、双击最大化、窗口按钮都由界面处理）。
        // macOS 保留系统的红绿灯按钮，叠在标签栏左侧（垂直居中于 52px 高的标签栏）
        #[cfg(target_os = "macos")]
        let builder = builder
            .title_bar_style(tauri::TitleBarStyle::Overlay)
            .hidden_title(true)
            // 整窗透明（需要 tauri 的 macos-private-api，见 Cargo.toml 与 tauri.conf.json 的
            // app.macOSPrivateApi）。透明只为一件事：功能层的矩形玻璃挂在 webview **之下**
            // （glass.rs 的 attach_below_webview），窗口层只要画了底色，玻璃就永远露不出来。
            //
            // 叠放顺序（从下往上）：窗口（透明）→ 矩形玻璃（系统材质）→ WKWebView（网页画的文字/图标）
            // → 悬浮球（原生视图）。文字由网页画在玻璃之上，所以不会被材质糊掉；
            // 网页在内容区铺的是 --bg 实色（styles.css 的 html.os-mac 段），远程画面照旧压在最上面，
            // 玻璃不会盖到视频上，没有错层。
            //
            // 透明之后的两个副作用都已在界面侧兜住：
            //   · 网页首帧之前看到的不是白底而是桌面——所以窗口仍是一建好就显示（见下面的 visible），
            //     标签栏那一条由样式铺一档中性实色（styles.css 的 .app > .titlebar），不会露出桌面；
            //   · WKWebView 自己那层白色 under-page 由 glass::clear_webview_background 关掉。
            //
            // 【不在窗口层铺任何系统材质】：按 Apple HIG《材质》的原文，Liquid Glass 是给「控制和导览元素」
            // 的功能层用的，「不要在内容层中使用 Liquid Glass」；窗口背景属于内容层。玻璃只出现在功能层，
            // 由客户端自己控制，见 glass.rs（原生 NSGlassEffectView）/ 样式里的 --glass-* 。
            .transparent(true)
            // 对齐系统原生窗口（标尺是 macOS 27 上的 Safari，实测于 1920×1020@1x）：
            // 统一标题栏高 52pt、红绿灯直径 14pt、圆心距窗口左边 26pt、距窗口顶 26pt、圆心间距 23pt。
            // tao 的 y 不是按钮位置，它只把标题栏容器高度设成「按钮高 + y」
            // （tao-0.37.2 view.rs inset_traffic_lights），所以两个值都得靠截图量像素回归：
            //   x：量到的关闭按钮左边缘 = x（目标左边缘 19 → x = 19）；
            //   y：圆心 = y - 3（y = 18 → 圆心 15.5、y = 22.5 → 19.5、y = 27 → 24.5，三次截图同一个斜率），
            //      目标圆心 26 → y 取 29，正落在 52px 标签栏（--titlebar-h）的中线上。
            // 整组占宽 = 左边缘 19 + 3×14 + 2×9 = 79px（样式里的 ::after 遮罩按这个宽度对齐）。
            .traffic_light_position(tauri::LogicalPosition::new(
                traffic_light_inset(settings_only).0,
                traffic_light_inset(settings_only).1,
            ));
        #[cfg(target_os = "windows")]
        let builder = builder
            .decorations(false)
            // 系统材质是窗口层的东西，tauri 的 set_effects 文档写死了一句 "Requires the window to be
            // transparent"：窗口不透明，DWM 画出来的 Mica 一点都看不见。所以这里必须开透明，
            // 由界面把内容区铺回 --bg 实色（styles.css 的 html.os-win 段），只让标题栏那一条透出去。
            .transparent(true);
        #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
        let builder = builder.decorations(false);
        let built = builder.build();
        match built {
            Ok(w) => {
                // Linux 问不到系统用深色还是浅色：窗口建好之后按窗口的外观定底色。
                // macOS 跳过：窗口是透明的，set_background_color 会把不透明底色刷回去，
                // webview 之下的功能层玻璃就被这层底色挡死了（Windows 同理）。
                #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
                if theme.dark().is_none()
                    && let Ok(t) = w.theme()
                {
                    let _ =
                        w.set_background_color(Some(theme::background(t == tauri::Theme::Dark)));
                }
                // macOS：让 WKWebView 自己不画背景。窗口透明只能去掉 NSWindow 那层白，
                // webview 内部还有一层白色 under-page，它会盖住挂在 webview 之下的矩形玻璃
                // （见 glass.rs 的 attach_below_webview）。第一次在下面那段主线程任务里设；
                // 网页加载过程中 wry 可能又把 drawsBackground 打开，所以过 400ms 补一次。
                #[cfg(target_os = "macos")]
                {
                    let again = w.clone();
                    std::thread::spawn(move || {
                        std::thread::sleep(std::time::Duration::from_millis(400));
                        let run = again.clone();
                        let _ = again.run_on_main_thread(move || {
                            glass::clear_webview_background(run.app_handle(), CONSOLE);
                        });
                    });
                }
                // Windows 的系统背景材质：由 DWM 画（tauri 的 set_effects 在 Windows 上就是
                // DwmSetWindowAttribute + DWMWA_SYSTEMBACKDROP_TYPE），不在网页层做 backdrop-filter。
                // Win11 22H2 起是 Mica，Win10 或用户关掉「透明效果」时系统直接不返回材质、退回纯色，
                // 界面侧另有纯色兜底（styles.css 的 prefers-reduced-transparency / forced-colors 段）。
                #[cfg(target_os = "windows")]
                {
                    use tauri::window::{Effect, EffectsBuilder};
                    // 「只改设置」的那只窗口不挂系统材质：Mica 是画在窗口矩形上的，
                    // 而这只窗口里设置页铺满整窗（见 styles.css 的 .settings-layer.in-window），
                    // 材质只会从面板四角的直角处漏出一点，看着就是一圈多余的边。
                    // 材质留给控制台——它顶上那条标题栏正需要透出桌面的材质。
                    if !settings_only
                        && let Err(e) =
                            w.set_effects(EffectsBuilder::new().effect(Effect::Mica).build())
                    {
                        warn!("can't apply the system backdrop: {e}");
                    }
                }
                // 窗口一建好就显示（不透明、实底）：网页还没画的时候看到的是 --bg 深色，
                // 不再有「白底闪一下」这一段。
                //
                // macOS：建窗是在异步任务里做的（Windows 上主线程同步建 WebView2 会死锁，见上面），
                // 而 `-layoutIfNeeded` 和摆红绿灯都要碰主线程的视图树，所以把「先排完标题栏 → 摆好
                // 三个按钮 → 显示 → 聚焦 → 连帧重放」整段回主线程一次做完：既保证在主线程碰视图，
                // 又保证顺序上红绿灯在窗口露出来之前就已经在设计位置（不会先看到系统默认位置再回位）。
                #[cfg(target_os = "macos")]
                {
                    let target = w.clone();
                    let handle = w.clone();
                    // 「只改设置」的窗口先藏着：它顶上要留一条空给红绿灯（.settings-grip），
                    // 面板还没画出来就先露一块空底、再让面板浮上来，就是用户说的「闪一下只剩红绿灯」。
                    // 等网页首帧（console_ready）再显示，露出来就是最终画面。
                    // 控制台照旧一建好就显示：它是整窗实底，网页没画好也不难看，早显示反而少一次等待。
                    let reveal = !settings_only;
                    let _ = handle.run_on_main_thread(move || {
                        layout_title_bar(&target);
                        traffic_lights_now(&target);
                        // 先关掉网页层自己的白底，否则它会把 webview 之下的功能层玻璃盖住
                        glass::clear_webview_background(target.app_handle(), CONSOLE);
                        if reveal {
                            let _ = target.show();
                            let _ = target.set_focus();
                        }
                        settle_traffic_lights(&target);
                    });
                    if !reveal {
                        let fallback = w.clone();
                        std::thread::spawn(move || {
                            std::thread::sleep(std::time::Duration::from_millis(1500));
                            // 网页没能上报首帧（脚本出错之类）时不能把窗口永远藏着
                            if !matches!(fallback.is_visible(), Ok(true)) {
                                let _ = fallback.show();
                                let _ = fallback.set_focus();
                            }
                        });
                    }
                }
                #[cfg(not(target_os = "macos"))]
                {
                    // 同 macOS：设置窗口等网页首帧（console_ready）再露出来，别先给一块空底
                    if !settings_only {
                        let _ = w.show();
                        let _ = w.set_focus();
                    } else {
                        let fallback = w.clone();
                        std::thread::spawn(move || {
                            std::thread::sleep(std::time::Duration::from_millis(1500));
                            if !matches!(fallback.is_visible(), Ok(true)) {
                                let _ = fallback.show();
                                let _ = fallback.set_focus();
                            }
                        });
                    }
                }
            }
            Err(e) => warn!("can't open the console: {e}"),
        }
        app.state::<AppState>()
            .console_opening
            .store(false, Ordering::Release);
    });
}

/// 托盘菜单「设置…」：只是想改设置，不要顺带把控制台摆到用户面前。
///
/// * 控制台已经开着：把它叫到前面并直接展开设置面板（和原生菜单的 Cmd+, 是同一个面板）；
/// * 没有控制台：单独建一个「只改设置」的窗口（见 [`AppState::settings_only`]）——只画设置面板、
///   不画标签栏和连接页，关掉面板就把这个窗口关掉，不会退回到一个空控制台。
///
/// 后者界面还没挂上监听，事件这会儿发过去会丢，所以先把「要打开设置」记下来，
/// 界面挂好之后自己来取（见 [`take_pending_settings`]）。
fn open_settings(app: &AppHandle) {
    if let Some(w) = app.get_webview_window(CONSOLE) {
        open_console(app);
        // 和原生菜单的「设置…」走同一条路（见前端 App.tsx 的 menuAction）
        let _ = w.emit("menu", "settings");
        return;
    }
    let state = app.state::<AppState>();
    state.open_settings.store(true, Ordering::Release);
    state.settings_only.store(true, Ordering::Release);
    set_mode(app, Mode::Controller);
}

/// 眼下这只是托盘「设置…」开的小窗口（见 [`open_settings`]）：用户点的却是「打开控制台」，
/// 把界面换回完整控制台，窗口也放回控制台的尺寸
fn promote_settings_window(app: &AppHandle) {
    if !app
        .state::<AppState>()
        .settings_only
        .swap(false, Ordering::AcqRel)
    {
        return;
    }
    if let Some(w) = app.get_webview_window(CONSOLE) {
        let _ = w.set_size(tauri::LogicalSize::new(CONSOLE_W, CONSOLE_H));
        let _ = w.center();
        // 换回整只控制台：红绿灯要从「设置窗口」的隐藏状态亮回来并摆回标签栏的位置
        #[cfg(target_os = "macos")]
        settle_traffic_lights(&w);
        let _ = w.emit(SETTINGS_ONLY_CHANGED, false);
    }
}

/// 托盘菜单点了「设置…」、而控制台是这一次才打开的：把这件事交给刚挂上来的界面。
/// 取一次就清掉 `open_settings`（React 严格模式下界面会调用两次，第二次拿到 None，不会重复打开）。
///
/// 返回 `"settings-only"` 表示这一次的窗口只是为了改设置（见 [`open_settings`]），
/// `"console"` 是以前的行为：打开一整只控制台并展开设置面板。
///
/// 注意这里**不动** `settings_only`：它描述的是「这只窗口现在是不是设置窗口」，
/// 要一直留到窗口关掉（见 [`on_console_destroyed`]）或换成整只控制台（见 [`promote_settings_window`]）。
/// 以前在这里把它 swap 成 false，结果界面已经按设置窗口渲染、后端却记成普通窗口，
/// 托盘里再点「打开控制台」就不换尺寸了。
#[tauri::command]
fn take_pending_settings(state: tauri::State<AppState>) -> Option<&'static str> {
    if !state.open_settings.swap(false, Ordering::AcqRel) {
        return None;
    }
    Some(if state.settings_only.load(Ordering::Acquire) {
        "settings-only"
    } else {
        "console"
    })
}

fn console_title() -> String {
    tr!("Airhand 控制台", "Airhand Console")
}

/// 前端画好首帧了。窗口现在是不透明实底、建好即显示（见 open_console），
/// 这里只做一次兜底的显示 + 聚焦，保证点托盘打开时窗口一定在最前面。
#[tauri::command]
fn console_ready(window: tauri::WebviewWindow) {
    if window.label() != CONSOLE {
        return;
    }
    let _ = window.show();
    let _ = window.set_focus();
    // 网页挂上之后标题栏还会再布局一次（WKWebView 加进视图树、首帧提交都会触发），
    // 这里再摆一次 + 连帧重放，把开窗这一段的重排全部覆盖掉
    #[cfg(target_os = "macos")]
    settle_traffic_lights(&window);
}

/// 控制台红绿灯整组的位置（macOS）：x = 关闭按钮左边缘，y = 标题栏容器高度 - 按钮高度
/// （tao 的 y 不是按钮坐标，见建窗处 `traffic_light_position` 的注释）。建窗和重放都用它。
#[cfg(target_os = "macos")]
const TRAFFIC_LIGHT_INSET: (f64, f64) = (19.0, 29.0);

/// 托盘「设置…」开的那只小窗口里红绿灯的位置（macOS）。
///
/// 那只窗口没有标签栏，顶上只是一条留给拖动的空白（样式里的 `.settings-grip`，56px），
/// 面板从 56px 处开始。红绿灯要和面板拉开距离、并且正好居中在这条空白里：
/// 圆心落在 28px（y = 圆心 + 3 ≈ 31，见 TRAFFIC_LIGHT_INSET 上关于斜率的说明）。
/// 以前和控制台共用 29，圆心只到 26 不到，按钮几乎贴着面板上边，看着憋。
#[cfg(target_os = "macos")]
const TRAFFIC_LIGHT_INSET_SETTINGS: (f64, f64) = (19.0, 31.0);

/// 这一次建窗 / 重放该用哪组红绿灯位置：设置窗口走上面那组，控制台照旧。
#[cfg(target_os = "macos")]
fn traffic_light_inset(settings_only: bool) -> (f64, f64) {
    if settings_only {
        TRAFFIC_LIGHT_INSET_SETTINGS
    } else {
        TRAFFIC_LIGHT_INSET
    }
}

/// 系统默认的圆心间距（关闭 → 最小化）。只在按钮当前间距量不出来时兜底用。
#[cfg(target_os = "macos")]
const TRAFFIC_LIGHT_GAP: f64 = 23.0;

/// 已经有一条 [`settle_traffic_lights`] 的重放线程在跑：同一批事件（拖窗口时的连串 resize）
/// 只跑一条线程，免得几十条线程一起往主线程塞同样的重放。
#[cfg(target_os = "macos")]
static TRAFFIC_LIGHT_SETTLING: AtomicBool = AtomicBool::new(false);

/// 上一次告诉网页的全屏状态：进出全屏时窗口会连发好几次 `Resized`，只在值变了才发事件。
#[cfg(target_os = "macos")]
static FULLSCREEN_REPORTED: AtomicBool = AtomicBool::new(false);

/// 进 / 出全屏时告诉网页（事件名 `window-fullscreen`，参数是"现在是不是全屏"）。
///
/// 界面只有收到这条消息才知道该把自绘的标题栏收起来 / 放回来（全屏里系统把窗口标题栏收走了，
/// 再画一条就是重复的一条）。三种进入方式都走这里：界面自己的全屏按钮（自己做的全屏，见
/// `fullscreen::set` 里直接调本函数）、点窗口的绿色按钮、菜单里的「进入全屏幕」（后两种是系统
/// 全屏空间，由窗口尺寸变化触发）。只在值变了才发，所以进出两个方向只用这一条通道。
///
/// 判断"现在全屏吗"要看两处：自己做的全屏（`fullscreen::immersive`）不动窗口样式，而系统全屏
/// 的样式里有 `FullScreen`。不读 tao 的 `is_fullscreen`：它要回主循环问（发消息、等回答），
/// 而这里正在窗口事件的回调里，不能反过来等主循环。
#[cfg(target_os = "macos")]
fn report_fullscreen(window: &tauri::WebviewWindow) {
    use objc2_app_kit::{NSWindow, NSWindowStyleMask};

    let Ok(ptr) = window.ns_window() else {
        return;
    };
    // SAFETY: 主线程（窗口事件回调、fullscreen::set 的主线程闭包）上读这只窗口的样式
    let Some(ns) = (unsafe { ptr.cast::<NSWindow>().as_ref() }) else {
        return;
    };
    let on = fullscreen::immersive() || ns.styleMask().contains(NSWindowStyleMask::FullScreen);
    if FULLSCREEN_REPORTED.swap(on, Ordering::AcqRel) == on {
        return;
    }
    // 先告诉网页刘海那一条有多高，再推状态：界面收到消息就换成全屏的样子、立刻按这个高度留边
    fullscreen::sync_notch(window, on);
    let _ = window.emit("window-fullscreen", on);
}

/// 让 AppKit 现在就把标题栏布局一遍，不等下一帧（macOS）。
///
/// 刚建好的窗口里三个按钮还停在系统默认位置，标题栏容器的首次布局是异步的；不先逼它布局一次就摆 x，
/// 随后的首次布局会把 x 又盖回 9pt。`-layoutIfNeeded` 是 AppKit 的公开时机，等价于"现在就排完"。
#[cfg(target_os = "macos")]
fn layout_title_bar(window: &tauri::WebviewWindow) {
    use objc2_app_kit::NSWindow;
    let Ok(ptr) = window.ns_window() else {
        return;
    };
    let Some(ns) = (unsafe { ptr.cast::<NSWindow>().as_ref() }) else {
        return;
    };
    ns.layoutIfNeeded();
}

/// 把红绿灯放回 [`TRAFFIC_LIGHT_INSET`]（macOS）。
///
/// 建窗时传的 `traffic_light_position` 走的是 wry：值囤在 wry 的 parent view 里，只在它的
/// `drawRect:` 里重放（wry-0.57.1 `wkwebview/class/wry_web_view_parent.rs`）；tao 自己 view 上
/// 那份 inset 也只在 tao 的 `drawRect:`、`setTitle:`、退出全屏等少数地方重放
/// （tao-0.37.2 `platform_impl/macos/view.rs`），而 wry 的窗口里 contentView 是 wry 的 parent view，
/// tao 那条路径基本跑不到。于是 AppKit 任何一次"只重新布局、不重绘"的标题栏重排（窗口 order front、
/// 改标题、改尺寸、退出全屏）都会把三个按钮留在系统默认位置（实测关闭按钮左边缘 9pt、圆心 16pt），
/// 没有人再摆回来。
///
/// 这里照 tao 的 `inset_traffic_lights` 直接重放一遍：拿不到 tao 的私有 view，用项目已有的 objc2 绑定。
#[cfg(target_os = "macos")]
fn reapply_traffic_lights(window: &tauri::WebviewWindow) {
    let w = window.clone();
    let _ = window.run_on_main_thread(move || traffic_lights_now(&w));
}

/// 摆一次之后连着重放几帧（macOS）：窗口刚建好、刚显示、刚改过尺寸、刚切换过语言时用。
///
/// 建窗时传的 `traffic_light_position` 只在 wry 的 parent view `drawRect:` 里生效（wry-0.57
/// `wkwebview/class/wry_web_view_parent.rs`），而 AppKit 还有几条路径会把三个按钮顶回系统默认位置
/// （实测关闭按钮左边缘 9pt、圆心 16pt）：窗口 order front 时的标题栏首次布局、`setTitle:`、
/// 退出全屏、窗口尺寸变化后标题栏容器按新高度重新对齐。这几次都是"只重新布局、不重绘 parent view"，
/// wry 囤的那次重放跑不到，所以必须在布局落定之后自己再摆一遍。
///
/// 这些重排都是异步的（窗口显示之后几十毫秒才落定），落在哪一帧不确定，所以显示之前先摆一次，
/// 显示之后再按 8/8/16/32/56/80/120/160/240ms 连着重放（约 720ms，覆盖全屏切换约 350ms 的动画）：每帧都是幂等的
/// "只在真的偏了才 setFrame"，AppKit 一异步重排，下一帧就跟着纠正回去。
#[cfg(target_os = "macos")]
fn settle_traffic_lights(window: &tauri::WebviewWindow) {
    // 本帧先摆一次：窗口还没显示的话，显示出来第一帧就是设计位置
    reapply_traffic_lights(window);
    if TRAFFIC_LIGHT_SETTLING.swap(true, Ordering::AcqRel) {
        return;
    }
    let w = window.clone();
    std::thread::spawn(move || {
        for delay in [8u64, 8, 16, 32, 56, 80, 120, 160, 240] {
            std::thread::sleep(Duration::from_millis(delay));
            let handle = w.clone();
            let target = w.clone();
            if handle
                .run_on_main_thread(move || traffic_lights_now(&target))
                .is_err()
            {
                break;
            }
        }
        TRAFFIC_LIGHT_SETTLING.store(false, Ordering::Release);
    });
}

/// [`reapply_traffic_lights`] 的本体，必须在主线程上调（读的是 NSWindow 的视图树）。
#[cfg(target_os = "macos")]
fn traffic_lights_now(window: &tauri::WebviewWindow) {
    use objc2_app_kit::{NSWindow, NSWindowButton, NSWindowStyleMask};

    let Ok(ptr) = window.ns_window() else {
        return;
    };
    // SAFETY: 主线程上，Tauri 给的就是这个窗口的 NSWindow
    let Some(ns) = (unsafe { ptr.cast::<NSWindow>().as_ref() }) else {
        return;
    };
    // 全屏里一概不管三个按钮，两道闸都要：
    // * 自己做的全屏（`fullscreen::immersive`）里窗口样式没变、AppKit 不会替我们收按钮，是我们自己
    //   藏起来的；这里要是接着按平时的坐标摆回去（还会 setHidden(false)），按钮就顶在屏幕顶上被裁掉
    //   一条——窗口比屏幕四周各大出一圈 OVERSCAN，按钮圆心距窗口顶 26pt 正好落在屏幕顶附近；
    // * 系统全屏空间里窗口已经交给 AppKit（全屏时它自己把标题栏和按钮收起来，退出时自己摆回去），
    //   这里再改标题栏容器高度、改 x 只会跟它打架。
    // 这些重放是尺寸变化和窗口聚焦触发的，进出全屏那一刻必然跑一遍，所以这道闸必须有。
    if fullscreen::immersive() || ns.styleMask().contains(NSWindowStyleMask::FullScreen) {
        return;
    }
    // 这只窗口是控制台还是「只改设置」的那只：两组的红绿灯高度不一样（见 TRAFFIC_LIGHT_INSET_SETTINGS）
    let settings_only = window
        .app_handle()
        .state::<AppState>()
        .settings_only
        .load(Ordering::Acquire);
    let (x, y) = traffic_light_inset(settings_only);
    let (Some(close), Some(miniaturize), Some(zoom)) = (
        ns.standardWindowButton(NSWindowButton::CloseButton),
        ns.standardWindowButton(NSWindowButton::MiniaturizeButton),
        ns.standardWindowButton(NSWindowButton::ZoomButton),
    ) else {
        return;
    };
    // 托盘「设置…」开的那只窗口不要红绿灯：面板铺满整窗（见 styles.css 的 .settings-panel），
    // 左上是「设置」标题，三个系统按钮没有标题栏可落，浮在那儿就是没擦干净的残留。
    // 关掉面板有面板自己的 ×，⌘W 也照旧可用；换回控制台时（promote_settings_window）再亮回来。
    for button in [close.clone(), miniaturize.clone(), zoom.clone()] {
        if button.isHidden() != settings_only {
            button.setHidden(settings_only);
        }
    }
    if settings_only {
        return;
    }
    let close_rect = close.frame();
    let window_height = ns.frame().size.height;
    // 标题栏容器：关闭按钮 → 按钮组 → 容器（和 tao 一样往上两层）。
    // SAFETY: 主线程上读窗口自己的视图树，`superview` 只在视图被释放后才是野指针，
    // 窗口还在、按钮从窗口里取出来，视图树此刻有效
    let container = unsafe { close.superview().and_then(|b| b.superview()) };
    // 纵坐标只能靠容器：tao 的 y 不是按钮坐标，而是"容器高度 - 按钮高度"，容器的顶部贴在窗口顶边上。
    // 容器真取不到（系统改了标题栏结构）就只摆横向——横向是直接写按钮的 frame，不依赖容器，
    // 绝不能因为容器取不到就整段放弃，那等于把三个按钮留在系统默认的 9pt 上。
    if let Some(container) = &container {
        let title_bar_height = close_rect.size.height + y;
        let title_bar_origin_y = window_height - title_bar_height;
        let mut title_bar = container.frame();
        // 只在真的偏了才 setFrame：每次布局都会走到这里，无谓的 setFrame 会让标题栏反复重排
        if (title_bar.size.height - title_bar_height).abs() > 0.01
            || (title_bar.origin.y - title_bar_origin_y).abs() > 0.01
        {
            title_bar.size.height = title_bar_height;
            title_bar.origin.y = title_bar_origin_y;
            container.setFrame(title_bar);
        }
    }
    // 间距按系统当前的样子算（不同系统版本的红绿灯间距不一样，不写死）
    let space = {
        let space = miniaturize.frame().origin.x - close_rect.origin.x;
        if space > 0.0 {
            space
        } else {
            TRAFFIC_LIGHT_GAP
        }
    };
    // 三个一起摆：只摆一个的话另外两个还在默认位置，看得出是"断开的"。
    // 先摆容器再摆 x：改容器高度会让 AppKit 顺手重排一遍按钮，顺序反过来 x 会被它盖掉。
    let mut was = [f64::NAN; 3];
    let mut now = [(f64::NAN, f64::NAN); 3];
    for (i, button) in [close, miniaturize, zoom].into_iter().enumerate() {
        let mut rect = button.frame();
        let target = x + i as f64 * space;
        if (rect.origin.x - target).abs() > 0.01 {
            was[i] = rect.origin.x;
            rect.origin.x = target;
            button.setFrameOrigin(rect.origin);
        }
        now[i] = (rect.origin.x, rect.origin.y);
    }
    // 只在真的被顶回去了才打日志：AIRHAND_LOG=debug 时能看到"谁在什么时候把灯顶回去"
    if was.iter().any(|v| !v.is_nan()) {
        debug!(
            "traffic lights put back: x {:?} -> {now:?} (gap {space}), title bar height {}",
            was,
            container
                .as_ref()
                .map(|c| c.frame().size.height)
                .unwrap_or(f64::NAN)
        );
    }
}

/// 切换界面语言（托盘菜单或控制台），记进配置文件：选过一次之后不再跟随系统语言。
fn set_lang(app: &AppHandle, lang: Lang) {
    let state = app.state::<AppState>();
    if i18n::set(lang) {
        info!(?lang, "switching UI language");
    }
    // 选的和现在的一样也记下：可能只是碰巧和系统语言一样，用户选的是它
    save_language(&state, lang);
    // 总是通知状态循环刷新托盘菜单：勾选项被点击时系统会自动翻转勾选状态，需要重建菜单恢复
    state.hub.send_modify(|_| {});
    // 菜单栏的文字也按语言来（macOS）
    #[cfg(target_os = "macos")]
    {
        // 以前这里是重建整套菜单（`menu::install`），代价是 `set_menu` 之后 AppKit 会把标题栏
        // 容器的布局复位：三个红绿灯先跳到系统默认位置（左上角）、几十毫秒后才落定。藏起来等复位
        // 就是"消失一下再回来"，不藏就是"弹一下再弹回去"，两种都不好看。
        // 现在只改菜单项的文字（`menu::retitle`），完全不碰 `set_menu`，标题栏不重排，红绿灯原地不动。
        if let Err(e) = menu::retitle(app) {
            // 改文字失败（理论上不会：句柄还在就一定能改）就退回重建，至少文字是对的
            warn!("can't retitle the menu bar: {e:#}");
            if let Err(e) = menu::install(app) {
                warn!("can't rebuild the menu bar: {e:#}");
            }
            if let Some(w) = app.get_webview_window(CONSOLE) {
                reapply_traffic_lights(&w);
            }
        }
    }
}

/// 把选的界面语言记进 config.toml。Windows 安装版：配置文件由服务里的被控端维护，经命名管道交给它写
/// （它也换成这个语言：它写进配置文件的说明按这个语言写）
fn save_language(state: &AppState, lang: Lang) {
    #[cfg(windows)]
    if state.service_mode {
        if let Some(Hosting::Service(link)) = &state.services.lock().unwrap().host {
            link.send(winsvc::ipc::ToAgent::SetLanguage { lang });
        }
        return;
    }
    #[cfg(not(windows))]
    let _ = state;
    std::thread::spawn(move || {
        if let Err(e) = config::save_language(lang) {
            warn!("can't save the UI language: {e:#}");
        }
    });
}

/// 把主窗口选的外观记进 config.toml。Windows 安装版：配置文件由服务里的被控端维护，经命名管道交给它写；
/// 服务还没连上时照旧自己写（这一下写不进去就只有这一次记不住，下次切回来就好）
fn save_theme_pref(state: &AppState, theme: theme::Theme) {
    #[cfg(windows)]
    if state.service_mode {
        if let Some(Hosting::Service(link)) = &state.services.lock().unwrap().host {
            link.send(winsvc::ipc::ToAgent::SetTheme { theme });
            return;
        }
    }
    #[cfg(not(windows))]
    let _ = state;
    std::thread::spawn(move || {
        if let Err(e) = config::save_theme(theme) {
            warn!("can't save the theme: {e:#}");
        }
    });
}

/// 换更新通道 / 打开、关掉自动检查更新（托盘菜单、控制台），马上生效，记进 config.toml
fn set_update_prefs(app: &AppHandle, channel: Option<update::Channel>, auto_check: Option<bool>) {
    let state = app.state::<AppState>();
    if let Some(u) = state.updater.get() {
        if let Some(c) = channel {
            u.set_channel(c);
        }
        if let Some(on) = auto_check {
            u.set_auto_check(on);
        }
        let (channel, check) = {
            let st = state.hub.borrow();
            (st.update.channel, st.update.auto_check)
        };
        save_update_prefs(&state, channel, check);
    }
    // 勾选项被点击时系统会自动翻转勾选状态：按现在的设置重建菜单
    state.hub.send_modify(|_| {});
}

/// 把更新的设置记进 config.toml。Windows 安装版：配置文件由服务里的被控端维护，经命名管道交给它写
fn save_update_prefs(state: &AppState, channel: update::Channel, check: bool) {
    #[cfg(windows)]
    if state.service_mode {
        if let Some(Hosting::Service(link)) = &state.services.lock().unwrap().host {
            link.send(winsvc::ipc::ToAgent::SetUpdate { channel, check });
        }
        return;
    }
    #[cfg(not(windows))]
    let _ = state;
    std::thread::spawn(move || {
        if let Err(e) = config::save_update(channel, check) {
            warn!("can't save the update settings: {e:#}");
        }
    });
}

fn on_console_destroyed(app: &AppHandle) {
    // 关闭控制台 = 回到默认的被控端模式。退出、卸载时关掉的不算：不要再启动被控端
    //（卸载时它连上服务器会把控制码写回配置文件）
    if !EXITING.load(Ordering::Acquire) {
        switch_services(app, Mode::Host);
    }
    // 托盘「设置…」开的小窗口关掉了：下一次打开控制台又是完整的那只（见 open_settings）
    app.state::<AppState>()
        .settings_only
        .store(false, Ordering::Release);
    // 弹出窗口里的画面是控制台画的，控制台没了它们也就没用了
    popout::close_all(app);
    #[cfg(target_os = "macos")]
    {
        // 全屏中被关掉时菜单栏和程序坞还藏着（自己做的全屏不会随窗口一起被系统收走）
        fullscreen::reset(app);
        // 窗口没了，「上报过的全屏状态」也清零，免得下次打开控制台第一帧就按旧状态发一条
        // 「已经退出全屏」
        FULLSCREEN_REPORTED.store(false, Ordering::Release);
        show_in_dock(app, false);
    }
    let dirs: Vec<PathBuf> =
        std::mem::take(&mut *app.state::<AppState>().webview_dirs.lock().unwrap());
    for d in dirs {
        ephemeral::remove_in_background(d);
    }
}

thread_local! {
    // 单实例（见 release_instance）：本进程占着，重启时提前放开
    static INSTANCE: std::cell::RefCell<Option<single_instance::Guard>> =
        const { std::cell::RefCell::new(None) };
}

/// 提前放开单实例：重启是先起新进程、再退出自己，占着的名字（Windows 的互斥量、macOS 的 Mach 端口名）得先放开，
/// 新的那份才能立刻起来——否则它会撞在这份还没退出的身上，重试几次就放弃了（见 `single_instance::acquire`）
fn release_instance() {
    INSTANCE.with(|i| {
        if let Some(guard) = i.borrow_mut().take() {
            #[cfg(windows)]
            guard.release();
            #[cfg(not(windows))]
            drop(guard);
        }
    });
}

/// 退出、重启之前先把手上的东西收干净：放掉两条服务句柄。`stop_service` 时（退出，不是重启）Windows 安装版
/// 连被控端服务一起停掉。
fn shutdown(app: &AppHandle, stop_service: bool) {
    #[cfg(not(windows))]
    let _ = stop_service;
    let state = app.state::<AppState>();
    // Windows 安装版：退出 = 被控端也停止（和直接运行时一样，退出后本机不能再被控制）。
    // 重启**不能**停服务：托盘起来的这一份只连服务、不会把它拉起来（启动服务的只有 `--install` 和菜单里的
    // 「启动服务」），停了就再也没人起——用户看到的正是"点了重启，Airhand 全没了"
    #[cfg(windows)]
    if stop_service
        && state.service_mode
        && let Err(e) = winsvc::stop()
    {
        warn!("can't stop the Airhand service: {e:#}");
    }
    let mut sv = state.services.lock().unwrap();
    sv.host = None;
    sv.controller = None;
}

/// 菜单栏「帮助 → 项目主页」：交给系统默认浏览器，别在控制台里跳走（跳走就回不来了）
#[cfg(target_os = "macos")]
fn open_home() {
    let repo = update::REPO.unwrap_or("sqlpxc/airhand");
    update::open_url(&format!("https://github.com/{repo}"));
}

pub(crate) fn on_menu(app: &AppHandle, id: &str) {
    // 和界面状态打交道的项（见 menu.rs 的 UI_ITEMS）：只有控制台知道现在有几个标签、选的是哪个，
    // 这里只负责把它转给界面；窗口自己不在的话（还没切到控制端）就当没点
    #[cfg(target_os = "macos")]
    if menu::UI_ITEMS.contains(&id) {
        if let Some(w) = app.get_webview_window(CONSOLE) {
            let _ = w.emit("menu", id);
        }
        return;
    }
    match id {
        // 菜单栏「窗口 → 缩放」：绿灯的双击效果（最大化 / 还原）
        #[cfg(target_os = "macos")]
        "zoom_window" => {
            if let Some(w) = app.get_webview_window(CONSOLE) {
                if let Ok(max) = w.is_maximized() {
                    let _ = if max { w.unmaximize() } else { w.maximize() };
                }
            }
        }
        // 菜单栏「帮助 → 项目主页」：用系统默认浏览器打开，不在控制台里跳走
        #[cfg(target_os = "macos")]
        "open_home" => open_home(),

        // Windows 安装版从被控端模式打开控制台时，也要启动控制端服务，不能只创建窗口。
        // 眼下如果这只是托盘「设置…」开的小窗口，先把它换回整只控制台（见 open_settings）
        "to_controller" | "console" => {
            promote_settings_window(app);
            set_mode(app, Mode::Controller);
        }
        // 托盘菜单「设置…」：和原生菜单的「设置…」（Cmd+,）打开的是同一个面板
        "open_settings" => open_settings(app),
        "to_host" => set_mode(app, Mode::Host),
        "lang_zh" => set_lang(app, Lang::Zh),
        "lang_en" => set_lang(app, Lang::En),
        "update_install" | "update_check" | "update_page" => {
            if let Some(u) = app.state::<AppState>().updater.get() {
                match id {
                    "update_install" => u.install(),
                    "update_check" => u.check(),
                    _ => u.open_page(),
                }
            }
        }
        "update_stable" => set_update_prefs(app, Some(update::Channel::Stable), None),
        "update_prerelease" => set_update_prefs(app, Some(update::Channel::Prerelease), None),
        "update_auto" => {
            let on = !app.state::<AppState>().hub.borrow().update.auto_check;
            set_update_prefs(app, None, Some(on));
        }
        "kick_all" | "new_code" => {
            let cmd = if id == "kick_all" {
                HostCmd::KickAll
            } else {
                HostCmd::NewCode
            };
            if let Some(h) = &app.state::<AppState>().services.lock().unwrap().host {
                h.send(cmd);
            }
        }
        "lock_on_end" => {
            let state = app.state::<AppState>();
            let current = state.hub.borrow().host.lock_on_end;
            if let (Some(current), Some(h)) = (current, &state.services.lock().unwrap().host) {
                h.set_lock_on_end(&state.hub, !current);
            }
            // 勾选项被点击时系统会自动翻转勾选状态：先按原来的设置重建菜单，改好了（被控端确认后）再刷新
            state.hub.send_modify(|_| {});
        }
        "auto_unlock" => {
            let state = app.state::<AppState>();
            let current = state.hub.borrow().host.auto_unlock;
            if let (Some(current), Some(h)) = (current, &state.services.lock().unwrap().host) {
                h.set_auto_unlock(&state.hub, !current);
            }
            // 同上：先按原来的设置重建菜单，改好了再刷新
            state.hub.send_modify(|_| {});
        }
        "prevent_sleep" => {
            let state = app.state::<AppState>();
            let current = state.hub.borrow().host.prevent_sleep;
            if let (Some(current), Some(h)) = (current, &state.services.lock().unwrap().host) {
                h.set_prevent_sleep(&state.hub, !current);
            }
            // 同上：先按原来的设置重建菜单，改好了再刷新
            state.hub.send_modify(|_| {});
        }
        "new_pairing" | "forget_paired" => {
            let cmd = if id == "new_pairing" {
                PairingCmd::NewCode
            } else {
                PairingCmd::Forget
            };
            if let Some(h) = &app.state::<AppState>().services.lock().unwrap().host {
                h.pairing(cmd);
            }
        }
        #[cfg(windows)]
        "autostart" => {
            let state = app.state::<AppState>();
            let on = {
                let st = state.hub.borrow();
                // 仅为当前用户安装时是本用户的那一项，安装成服务时是服务里被控端的那一项
                !st.user_autostart
                    .or(st.service.map(|s| s.autostart))
                    .unwrap_or(false)
            };
            apply_autostart(app, on);
            // 勾选项被点击时系统会自动翻转勾选状态：先按原来的设置重建菜单，改好了（被控端确认后）再刷新
            state.hub.send_modify(|_| {});
        }
        #[cfg(windows)]
        "start_service" => {
            std::thread::spawn(|| {
                if let Err(e) = winsvc::start() {
                    warn!("can't start the Airhand service: {e:#}");
                }
            });
        }
        #[cfg(target_os = "macos")]
        "autostart" => {
            // 等用户允许的也算"打开"：再点一下是去系统设置里允许（菜单里就是这么写的）
            let on = app.state::<AppState>().hub.borrow().login_item != Some(login_item::State::On);
            apply_autostart(app, on);
            // 勾选项被点击时系统会自动翻转勾选状态：先按原来的状态重建菜单，切换完了再刷新
            app.state::<AppState>().hub.send_modify(|_| {});
        }
        #[cfg(target_os = "macos")]
        "mute_local" => {
            let state = app.state::<AppState>();
            let current = state.hub.borrow().host.mute_local;
            if let Some(current) = current {
                let hub = state.hub.clone();
                std::thread::spawn(move || host::set_mute_local(&hub, !current));
            }
            // 勾选项被点击时系统会自动翻转勾选状态：先按原来的设置重建菜单，改好了再刷新
            app.state::<AppState>().hub.send_modify(|_| {});
        }
        #[cfg(target_os = "macos")]
        "pause_awdl" => {
            awdl::toggle(app);
            // 勾选项被点击时系统会自动翻转勾选状态：先按原来的设置重建菜单，改好了再刷新
            app.state::<AppState>().hub.send_modify(|_| {});
        }
        #[cfg(target_os = "macos")]
        "repair_awdl" => awdl::repair(app),
        #[cfg(target_os = "macos")]
        "receive_files" => {
            let handle = app.clone();
            let _ = app.run_on_main_thread(move || clipfiles::macos::choose(&handle));
        }
        #[cfg(target_os = "macos")]
        "cancel_receive" => clipfiles::macos::cancel(),
        #[cfg(target_os = "macos")]
        "uninstall" => {
            // 对话框是模态的：等这次菜单事件处理完，再在主线程上弹出来
            let handle = app.clone();
            let _ = app.run_on_main_thread(move || uninstall_app(&handle));
        }
        #[cfg(target_os = "macos")]
        "perm_screen" => {
            host::macos::open_privacy_settings(host::macos::PrivacyPane::ScreenRecording)
        }
        #[cfg(target_os = "macos")]
        "perm_input" => host::macos::open_privacy_settings(host::macos::PrivacyPane::Accessibility),
        "copy_code" => {
            if let Some(code) = app.state::<AppState>().hub.borrow().host.code {
                match clipboard::set_text(&format!("{code:06}")) {
                    Ok(()) => info!("control code copied"),
                    Err(e) => warn!("copying failed: {e}"),
                }
            }
        }
        "copy_pairing" => {
            let pairing = app.state::<AppState>().hub.borrow().host.pairing.clone();
            if let Some(p) = pairing {
                match clipboard::set_text(&p) {
                    Ok(()) => info!("pairing code copied"),
                    Err(e) => warn!("copying failed: {e}"),
                }
            }
        }
        // 重启：先按「退出」把手上的东西收干净，再让 Tauri 走一遍正常的退出流程把自己重新拉起来，
        // 用法上和「退出」之后再打开一次完全一样（改完配置文件不用手动操作；Windows 安装版的被控端服务由新进程重新连上）。
        // 会断开正在控制本机的连接，先确认一次：对话框是模态的，等这次菜单事件处理完再在主线程上弹出来
        "restart" => {
            let handle = app.clone();
            let _ = app.run_on_main_thread(move || {
                if !confirm::yes_no(
                    &tr!("重启 Airhand？", "Restart Airhand?"),
                    &tr!(
                        "正在控制本机的连接会断开，Airhand 退出后会重新打开。",
                        "Anyone controlling this computer will be disconnected. Airhand quits and opens again."
                    ),
                    &tr!("重启", "Restart"),
                    false,
                ) {
                    return;
                }
                // Windows 安装版：被控端跑在系统服务里，托盘退出不会让它重启，远程连接照样连着——
                // 用户点了"重启"却什么都没断，等于没重启。所以先让服务里的被控端自己停下来再起来
                // （见 `ToAgent::RestartHost`）：连接断开，控制端重连回来
                #[cfg(windows)]
                {
                    {
                        let state = handle.state::<AppState>();
                        let services = state.services.lock().unwrap();
                        if let Some(Hosting::Service(link)) = &services.host {
                            link.send(winsvc::ipc::ToAgent::RestartHost);
                        }
                    }
                    // 管道里的这条命令先进到发送队列，等它写出去再退出（不然后面 `shutdown` 会把它丢掉）
                    std::thread::sleep(std::time::Duration::from_millis(300));
                }
                // 占着的单实例先放开：新的那份要立刻起来，不能撞在这份还没退出的身上
                release_instance();
                // 只重启这个进程，被控端服务不动（见 `shutdown`）
                shutdown(&handle, false);
                handle.request_restart();
            });
        }
        "quit" => {
            let handle = app.clone();
            let _ = app.run_on_main_thread(move || {
                if !confirm::yes_no(
                    &tr!("退出 Airhand？", "Quit Airhand?"),
                    &tr!(
                        "退出后本机不能再被远程控制，需要手动重新打开 Airhand。\n\n正在控制本机的连接会断开。",
                        "This computer can't be controlled remotely until Airhand is opened again.\n\nAnyone controlling it will be disconnected."
                    ),
                    &tr!("退出", "Quit"),
                    false,
                ) {
                    return;
                }
                shutdown(&handle, true);
                handle.exit(0);
            });
        }
        _ => {}
    }
}

pub(crate) fn on_tray_left_click(app: &AppHandle) {
    if app.state::<AppState>().hub.borrow().mode == Mode::Controller {
        open_console(app);
    }
}

// ───────────────────────────── 前端命令 ─────────────────────────────

/// 控制台的 `appInfo`（经 WebSocket，见 [`console`]）
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AppInfo {
    version: &'static str,
    server: String,
    pinned: bool,
    hostname: String,
    lang: Lang,
    /// 配置文件（也保存着我的设备）的路径，控制台的菜单里显示
    config_path: Option<String>,
}

fn app_info() -> AppInfo {
    AppInfo {
        version: config::VERSION,
        server: config::link().server.clone(),
        pinned: config::pinned(),
        hostname: sysinfo::host_identity().0,
        lang: i18n::current(),
        config_path: config::path().map(|p| p.display().to_string()),
    }
}

/// 让对方的屏幕解锁（见 `host/unlock.rs` 的被控端一半）。
///
/// 密码走这里而不是控制台的 JSON（[`airhand_link::controller::Command`] 里没有解锁）：
/// 只在本机进程之间传递，不经过 WebSocket 的文本消息、不会被串口/日志留下。
/// `submit` 为 false 表示只校验密码对不对，不按回车：用户先在对话框里试一次，确认有效再保存。
#[tauri::command]
async fn unlock(
    state: tauri::State<'_, AppState>,
    sid: u32,
    password: String,
    submit: bool,
) -> Result<(), Problem> {
    let svc = state
        .controller
        .lock()
        .unwrap()
        .clone()
        .ok_or_else(|| Problem::failed("the console isn't connected"))?;
    svc.unlock(sid, &password, submit)
}

/// 我的设备（配置文件里本账户的）
#[tauri::command]
async fn devices_load() -> Vec<devices::Device> {
    tauri::async_runtime::spawn_blocking(devices::load)
        .await
        .unwrap_or_default()
}

/// 保存我的设备（控制台传来整个列表）
#[tauri::command]
#[cfg_attr(not(windows), allow(unused_variables))]
async fn devices_save(
    state: tauri::State<'_, AppState>,
    devices: Vec<devices::Device>,
) -> Result<(), Problem> {
    let list = tauri::async_runtime::spawn_blocking(move || devices::for_file(devices))
        .await
        .map_err(Problem::failed)?
        .map_err(|e| Problem::failed(format!("{e:#}")))?;
    // Windows 安装版：配置文件在安装目录里，由服务里的被控端维护（托盘没有写权限），经命名管道交给它写
    #[cfg(windows)]
    if state.service_mode {
        let connected = state.hub.borrow().service.is_some_and(|s| s.connected);
        let sv = state.services.lock().unwrap();
        return match &sv.host {
            Some(Hosting::Service(link)) if connected => {
                link.send(winsvc::ipc::ToAgent::SaveDevices { devices: list });
                Ok(())
            }
            _ => Err(Problem::failed(
                "the Airhand service isn't reachable from this session: \
                 check that the Airhand service is running, and sign in on the console \
                 (not over Remote Desktop) to save devices",
            )),
        };
    }
    tauri::async_runtime::spawn_blocking(move || config::save_devices(&list))
        .await
        .map_err(Problem::failed)?
        .map_err(|e| Problem::failed(format!("{e:#}")))
}

/// 中转服务器的设置（控制台的服务器详情里显示、修改）
#[tauri::command]
async fn server_config() -> Result<config::ServerConfig, Problem> {
    // 要读配置文件里记住的证书
    tauri::async_runtime::spawn_blocking(config::server_config)
        .await
        .map_err(Problem::failed)
}

/// 控制台里改了中转服务器的设置：写进 config.toml，本机的被控端和控制台马上用新的设置重新连接（见 [`config::set_server`]）。
/// 返回换好之后的设置。地址、指纹不对时返回错误（控制台先按同样的规则检查过，一般到不了这里）
#[tauri::command]
#[cfg_attr(not(windows), allow(unused_variables))]
async fn set_server_config(
    state: tauri::State<'_, AppState>,
    server: String,
    fingerprint: String,
) -> Result<config::ServerConfig, Problem> {
    let choice = config::ServerChoice::new(&server, &fingerprint)
        .map_err(|e| Problem::failed(format!("{e:#}")))?;
    // Windows 安装版：配置文件由服务里的被控端维护（托盘没有写权限），经命名管道交给它写、换服务器。
    // 它换好了在状态里告诉托盘，托盘这边（控制台）再换过去（见 winsvc::ipc 的 AgentStatus::server）
    #[cfg(windows)]
    if state.service_mode {
        let mut links = config::watch_link();
        {
            let connected = state.hub.borrow().service.is_some_and(|s| s.connected);
            let sv = state.services.lock().unwrap();
            match &sv.host {
                Some(Hosting::Service(link)) if connected => {
                    link.send(winsvc::ipc::ToAgent::SetServer {
                        server: choice.server.clone(),
                        fingerprint: choice.fingerprint.clone(),
                    })
                }
                _ => {
                    return Err(Problem::failed(
                        // RDP 登录时托盘和被控端不在一个会话里，管道走不到（见 `winsvc::ipc`）：告诉用户怎么办
                        "the Airhand service isn't reachable from this session: \
                         sign in on the console, or run \"airhand.exe --set-server <host:port>\" \
                         as administrator",
                    ));
                }
            }
        }
        let applied = links.wait_for(|l| config::ServerChoice::of(l) == choice);
        if !matches!(
            tokio::time::timeout(Duration::from_secs(5), applied).await,
            Ok(Ok(_))
        ) {
            return Err(Problem::failed(
                "the Airhand service didn't apply the new server settings (see its log)",
            ));
        }
        return server_config().await;
    }
    tauri::async_runtime::spawn_blocking(move || config::set_server(&choice))
        .await
        .map_err(Problem::failed)?
        .map_err(|e| Problem::failed(format!("{e:#}")))?;
    server_config().await
}

/// 控制台切换界面语言
#[tauri::command]
fn set_language(app: AppHandle, lang: Lang) {
    set_lang(&app, lang);
}

/// 控制台和控制端服务之间的 WebSocket 地址：会话、画面、声音都走它，不走 Tauri 的 IPC（见 [`console`]）
#[tauri::command]
async fn console_url(app: AppHandle, state: tauri::State<'_, AppState>) -> Result<String, Problem> {
    state
        .console
        .get_or_try_init(|| console::listen(app.clone()))
        .await
        .cloned()
        .map_err(Problem::failed)
}

/// 读取本机剪贴板文本（用于"粘贴到远端"）
#[tauri::command]
fn clipboard_text() -> Result<String, Problem> {
    clipboard::get_text().map_err(|_| Problem::NoClipboardText)
}

/// 控制台窗口进入 / 退出全屏（各系统要额外处理的地方见 [`fullscreen`]）
#[tauri::command]
fn set_fullscreen(window: tauri::WebviewWindow, on: bool) -> Result<(), Problem> {
    fullscreen::set(&window, on).map_err(Problem::failed)
}

/// 控制台窗口是不是全屏（各系统要额外处理的地方见 [`fullscreen`]）
#[tauri::command]
fn window_fullscreen(window: tauri::WebviewWindow) -> Result<bool, Problem> {
    fullscreen::is_on(&window).map_err(Problem::failed)
}

/// 弹出窗口进入 / 退出全屏（控制台调用，按 label 找窗口，见 [`popout`]）
#[tauri::command]
fn popout_set_fullscreen(app: AppHandle, label: String, on: bool) -> Result<(), Problem> {
    match popout::window(&app, &label) {
        Some(w) => w.set_fullscreen(on).map_err(Problem::failed),
        None => Ok(()),
    }
}

/// 弹出窗口是不是全屏（已经关掉了的算不是）
#[tauri::command]
fn popout_fullscreen(app: AppHandle, label: String) -> Result<bool, Problem> {
    match popout::window(&app, &label) {
        Some(w) => w.is_fullscreen().map_err(Problem::failed),
        None => Ok(false),
    }
}

/// 把弹出窗口拿到前面（最小化了的先还原）
#[tauri::command]
fn popout_focus(app: AppHandle, label: String) -> Result<(), Problem> {
    if let Some(w) = popout::window(&app, &label) {
        let _ = w.unminimize();
        w.set_focus().map_err(Problem::failed)?;
    }
    Ok(())
}

/// 关掉弹出窗口（先藏起来再销毁，见 `popout::close`：直接销毁会撞上网页还在提交的图层）
#[tauri::command]
fn popout_close(app: AppHandle, label: String) -> Result<(), Problem> {
    popout::close(&app, &label);
    Ok(())
}

/// 自动更新的状态（控制台的设置里显示；之后的变化是 `update-changed` 事件）
#[tauri::command]
fn update_status(state: tauri::State<'_, AppState>) -> update::UpdateStatus {
    state.hub.borrow().update.clone()
}

/// 马上检查更新
#[tauri::command]
fn update_check(state: tauri::State<'_, AppState>) {
    if let Some(u) = state.updater.get() {
        u.check();
    }
}

/// 下载、安装找到的新版本（这一份不能自己装时打开发布页面）
#[tauri::command]
fn update_install(state: tauri::State<'_, AppState>) {
    if let Some(u) = state.updater.get() {
        u.install();
    }
}

/// 在浏览器里打开发布页面（新版本的更新说明）
#[tauri::command]
fn update_open_page(state: tauri::State<'_, AppState>) {
    if let Some(u) = state.updater.get() {
        u.open_page();
    }
}

#[tauri::command]
fn update_set_channel(app: AppHandle, channel: update::Channel) {
    set_update_prefs(&app, Some(channel), None);
}

/// 设置里换了外观：窗口马上跟着换，记进 config.toml
#[tauri::command]
fn set_theme(app: AppHandle, theme: theme::Theme) {
    apply_theme(&app, theme);
}

/// 界面里已经换过了（`client/src/lib/theme.ts`），这里让窗口本身（系统画的标题栏、窗口底色）跟着换
fn apply_theme(app: &AppHandle, theme: theme::Theme) {
    let state = app.state::<AppState>();
    *state.theme.lock().unwrap() = theme;
    if let Some(w) = app.get_webview_window(CONSOLE) {
        let _ = w.set_theme(theme.native());
        // 窗口底色跟着外观换。macOS 的窗口是透明的，底层铺的是系统材质，不能铺底色；
        // Windows 同理（整窗透明、底层是 DWM 的 Mica），换主题只切 set_theme，不碰底色
        #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
        {
            let dark = theme
                .dark()
                .or_else(|| w.theme().ok().map(|t| t == tauri::Theme::Dark));
            let _ = w.set_background_color(dark.map(|d| theme::background(d)));
        }
    }
    save_theme_pref(&state, theme);
}

#[tauri::command]
fn update_set_auto_check(app: AppHandle, on: bool) {
    set_update_prefs(&app, None, Some(on));
}

// ───────────────────────────── 设置面板 ─────────────────────────────

/// 设置改了之后发给主窗口的事件：面板里的开关、托盘菜单都跟着变
/// （见 `client/src/lib/backend/tauri.ts`）
const SETTINGS_CHANGED: &str = "settings-changed";

/// 设置面板打开时读一次：全部设置（见 `config::SettingsSnapshot`）
#[tauri::command]
fn settings_get() -> config::SettingsSnapshot {
    config::snapshot()
}

/// 设置面板里改了一项：写进 `config.toml`，马上生效（和托盘菜单里点一下走同一套），再让主窗口跟着变。
///
/// `key` 就是 `config.toml` 里的键（`lock_on_end`、`update_channel`……），`value` 是它的新值。
/// 返回改完之后的全部设置：面板不用再连一次 [`settings_get`]
#[tauri::command]
async fn settings_set(
    app: AppHandle,
    key: String,
    value: serde_json::Value,
) -> Result<config::SettingsSnapshot, Problem> {
    // 和现在一样的值不算改（面板拖一下、点一下就调过来）：不写文件、不广播
    match config::save_one(&key, &value) {
        Ok(true) => apply_setting(&app, &key, &value),
        Ok(false) => {}
        Err(e) => return Err(Problem::failed(format!("{e:#}"))),
    }
    let all = config::snapshot();
    let _ = app.emit(SETTINGS_CHANGED, &all);
    Ok(all)
}

// ─────────────────────── 「控制与配对」里的那几个码 ───────────────────────

/// 控制码、安全码变了之后发给主窗口的事件：设置面板开着「控制与配对」时跟着变
/// （见 `client/src/lib/backend/tauri.ts`）
const HOST_CODES_CHANGED: &str = "host-codes-changed";

/// 「控制与配对」打开时读一次：控制码、配对码
/// （之后的变化是 [`HOST_CODES_CHANGED`]，见 `status::HostCodes`）。
///
/// 这两个码一直在变（连上中转服务器才有控制码、被控端启动了才有配对码），面板不能自己算，
/// 只能问运行状态
#[tauri::command]
fn host_codes(state: tauri::State<'_, AppState>) -> status::HostCodes {
    status::HostCodes::of(&state.hub.borrow().host)
}

// ─────────────────── 设置面板「被控行为」第一排：谁在控制本机 ───────────────────

/// 正在控制本机的控制端变了之后发给主窗口的事件：设置面板开着时就跟着变
/// （见 `client/src/lib/backend/tauri.ts`）
const HOST_CONTROLS_CHANGED: &str = "host-controls-changed";

/// 「被控行为」打开时读一次：现在都有谁在控制本机
/// （之后的变化是 [`HOST_CONTROLS_CHANGED`]，见 `status::Controlling`）。
///
/// 谁什么时候连进来只有被控端知道（见 `host::gate` 的 `admitted`），面板不能自己算
#[tauri::command]
fn host_controls(state: tauri::State<'_, AppState>) -> Vec<status::Controlling> {
    status::Controlling::of(&state.hub.borrow().host)
}

/// 面板里点「断开」：`session_id` 有值时只断开这一个，没有时断开所有控制端
/// （和托盘菜单里那项一样：服务器会换密钥，被断开的人不能拿着旧凭证连回来）。
///
/// 只断开一个时不动密钥，别的控制端不受影响、也不用重连
#[tauri::command]
fn host_kick(app: AppHandle, session_id: Option<u64>) {
    let cmd = match session_id {
        Some(id) => HostCmd::KickSession(id),
        None => HostCmd::KickAll,
    };
    // 被控端没在跑（控制端模式、控制台窗口打开着）时没有可断开的会话，什么也不用做
    if let Some(h) = &app.state::<AppState>().services.lock().unwrap().host {
        h.send(cmd);
    }
}

/// 面板里点「更换」：换一个控制码再换一个配对码（配对过的控制端全部忘掉，见
/// `host::gate` 的换码那一段）。
///
/// 和托盘菜单里那项走同一条路（[`HostCmd::NewCode`]）：新码由中转服务器分配，拿到之后写进
/// config.toml 的 `code`，再经 [`HOST_CODES_CHANGED`] 回到面板上。所以没连上中转服务器时
/// 换不了码——按钮那边也是没码时按不动
#[tauri::command]
fn host_new_code(app: AppHandle) -> Result<(), Problem> {
    let state = app.state::<AppState>();
    let services = state.services.lock().unwrap();
    // 被控端没在跑（控制端模式、控制台窗口打开着）时没人会去拿新码
    match &services.host {
        Some(h) => {
            h.send(HostCmd::NewCode);
            Ok(())
        }
        None => Err(Problem::failed("the host isn't running")),
    }
}

/// 面板里点「更换」：换一个配对码（暂停了的配对随之恢复，见 [`PairingCmd::NewCode`]）。
///
/// 配对过的控制端不受影响（那是 [`PairingCmd::Forget`]）：新码写进 config.toml 的 `pairing`，
/// 再经 [`HOST_CODES_CHANGED`] 回到面板上
#[tauri::command]
fn host_new_pairing(app: AppHandle) -> Result<(), Problem> {
    let state = app.state::<AppState>();
    let services = state.services.lock().unwrap();
    match &services.host {
        Some(h) => {
            h.pairing(PairingCmd::NewCode);
            Ok(())
        }
        None => Err(Problem::failed("the host isn't running")),
    }
}

/// 面板里改了之后让它马上生效：和托盘菜单里点一下走同一套（写文件、改运行中的状态都在里边，
/// 见 [`Hosting::set_lock_on_end`] 这些）。
///
/// 被控端没在跑（控制端模式、控制台窗口打开着）时只有文件改了，下次作为被控端启动时用上
fn apply_setting(app: &AppHandle, key: &str, value: &serde_json::Value) {
    let state = app.state::<AppState>();
    let on = value.as_bool().unwrap_or_default();
    match key {
        "lock_on_end" | "auto_unlock" | "prevent_sleep" => {
            if let Some(h) = &state.services.lock().unwrap().host {
                match key {
                    "lock_on_end" => h.set_lock_on_end(&state.hub, on),
                    "auto_unlock" => h.set_auto_unlock(&state.hub, on),
                    _ => h.set_prevent_sleep(&state.hub, on),
                }
            }
        }
        "mute_local_audio" => {
            let hub = state.hub.clone();
            // 要写配置文件，还要重开正在采集的声音：不在主线程上做
            std::thread::spawn(move || host::set_mute_local(&hub, on));
        }
        #[cfg(target_os = "macos")]
        "pause_awdl" => awdl::set(app, on),
        // 防窥模式在启动被控端时读一遍：这里只要文件改了，下次启动生效
        "privacy_mode" => {}
        "autostart" => apply_autostart(app, on),
        "update_channel" => match value.as_str().and_then(update::Channel::from_code) {
            Some(channel) => set_update_prefs(app, Some(channel), None),
            None => warn!("unknown update channel {value}"),
        },
        "check_updates" => set_update_prefs(app, None, Some(on)),
        other => debug!(other, "no need to apply this setting"),
    }
}

/// "开机自动启动"（macOS：登录时自动启动）：文件已经改过了，这里在系统那边也改过来
fn apply_autostart(app: &AppHandle, on: bool) {
    #[cfg(target_os = "macos")]
    {
        let hub = app.state::<AppState>().hub.clone();
        // 等用户允许的也算"打开"：再点一下是去系统设置里允许（托盘菜单里就是这么写的）
        std::thread::spawn(move || match login_item::set(on, true) {
            Ok(s) => {
                info!(state = ?s, "open at login changed");
                record_login_item(s);
                hub.send_modify(|st| st.login_item = Some(s));
            }
            Err(e) => {
                warn!("{e}");
                hub.send_modify(|_| {});
            }
        });
    }
    #[cfg(windows)]
    {
        let state = app.state::<AppState>();
        let (user, service) = {
            let st = state.hub.borrow();
            (st.user_autostart, st.service.map(|s| s.autostart))
        };
        if user.is_some() {
            // 仅为当前用户安装：登录时自动启动是本用户的启动项，托盘自己改（先写配置文件：它为准）
            let hub = state.hub.clone();
            std::thread::spawn(move || {
                match config::save_autostart(on).and_then(|()| winsvc::user::choose_autostart(on)) {
                    Ok(()) => {
                        info!(on, "autostart changed");
                        hub.send_modify(|s| s.user_autostart = Some(on));
                    }
                    Err(e) => warn!("can't change autostart: {e:#}"),
                }
            });
        } else if let (Some(_), Some(Hosting::Service(link))) =
            (service, &state.services.lock().unwrap().host)
        {
            // 服务里的被控端在安装目录里有写权限：交给它写
            link.send(winsvc::ipc::ToAgent::SetAutostart { on });
        }
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    let _ = (app, on);
}

#[tauri::command]
async fn switch_to_host(app: AppHandle) -> Result<(), Problem> {
    let a = app.clone();
    app.run_on_main_thread(move || set_mode(&a, Mode::Host))
        .map_err(Problem::failed)
}

// ───────────────────────────── 入口 ─────────────────────────────

pub fn run() {
    // Windows：安装程序给卸载程序的环境变量不往下传（见 winsvc::forget_installer_env）
    #[cfg(windows)]
    winsvc::forget_installer_env();
    // Windows：安装包和服务管理器用的命令行（--install、--service、--agent……）
    #[cfg(windows)]
    if let Some(code) = winsvc::cli() {
        std::process::exit(code);
    }
    // macOS：被控端起来看、换补屏的虚拟显示器的模式的子进程（见 host::virtual_display）
    #[cfg(target_os = "macos")]
    if let Some(code) = host::virtual_display::cli() {
        std::process::exit(code);
    }
    // 本机命令行（`airhand status`、`airhand settings set …`、`airhand unlock …`，见 cli.rs）：
    // 干完这一件事就退出，不起托盘、不连服务器
    if let Some(code) = cli::dispatch() {
        std::process::exit(code);
    }
    init_logging();
    // Windows：为所有用户安装的 Airhand 由系统服务运行被控端；仅为当前用户安装的（没有系统服务）和调试构建直接运行时
    // 一样，被控端在本进程里运行。发布版没有安装时不能运行，提示运行安装程序
    #[cfg(windows)]
    let service_mode = winsvc::installed_here();
    #[cfg(windows)]
    let user_install = !service_mode && winsvc::user::installed_here();
    #[cfg(all(windows, not(debug_assertions)))]
    if !service_mode && !user_install {
        winsvc::show_not_installed();
        return;
    }
    // 这台电脑（被别的用户）为所有用户安装了 Airhand：被控端在它的系统服务里运行，仅为当前用户安装的这一份让开
    // （否则两个被控端同时运行）。在占用单实例之前检查：登录时两份一起启动的话，不能挡住为所有用户安装的那份托盘
    #[cfg(windows)]
    if user_install && winsvc::service_present() {
        winsvc::user::step_aside();
        return;
    }
    // 被控端在本进程里运行：双显卡电脑上桌面复制要找对显卡，在用到 DXGI 之前（见 host::capture::ignore_gpu_preference）
    #[cfg(windows)]
    if !service_mode {
        host::capture::ignore_gpu_preference();
    }
    #[cfg(not(windows))]
    let service_mode = false;
    // 自动更新：这一份是怎么装的，决定能不能自己装新版本（见 update::Target）
    #[cfg(windows)]
    let update_target = update::Target::detect(service_mode, user_install);
    #[cfg(not(windows))]
    let update_target = update::Target::detect(service_mode, false);
    let Some(instance) = single_instance::acquire() else {
        // 已经有一个实例在运行（托盘里），直接退出。留意日志：重启时新的那份本该立刻拿到名字
        warn!("another Airhand is already running: exiting");
        return;
    };
    // 配置文件由本进程维护（Windows 安装版由服务里的被控端维护，见 winsvc::agent）：
    // 不存在时按默认配置生成，运行中被删掉了也会重新生成
    if !service_mode {
        if let Err(e) = config::ensure_file() {
            warn!("can't create the configuration file: {e:#}");
        }
        config::keep_file();
    }
    // 仅为当前用户安装：按 config.toml 设置登录时自动启动（手动改过配置文件的话以文件为准，也顺带更新程序的位置）
    #[cfg(windows)]
    let user_autostart = user_install.then(|| {
        let on = config::settings().autostart;
        if let Err(e) = winsvc::user::apply_autostart(on) {
            warn!("can't apply the autostart setting: {e:#}");
        }
        on
    });
    enable_dpi_awareness();
    // 先清理上次残留的目录，再创建本次的（同一个前缀）
    ephemeral::sweep_stale();
    #[cfg(target_os = "macos")]
    if let Err(e) = host::mic::cleanup_stale() {
        warn!("removing a stale virtual microphone: {e}");
    }
    #[cfg(target_os = "linux")]
    ephemeral::isolate_caches();
    // Linux：上次被强制结束时留下的剪贴板文件挂载点（FUSE）
    #[cfg(target_os = "linux")]
    clipfiles::linux::sweep_stale();

    let hub = status::new_hub();
    hub.send_modify(|s| s.update = update::initial(&update_target));
    #[cfg(windows)]
    hub.send_modify(|s| s.user_autostart = user_autostart);
    #[cfg(target_os = "macos")]
    clipfiles::macos::init(&hub);
    #[cfg(target_os = "macos")]
    awdl::init(&hub);
    let app = tauri::Builder::default()
        .manage(AppState {
            hub: hub.clone(),
            services: Mutex::default(),
            host_code: HostCode::default(),
            console_opening: AtomicBool::new(false),
            open_settings: AtomicBool::new(false),
            settings_only: AtomicBool::new(false),
            webview_dirs: Mutex::default(),
            service_mode,
            console: Default::default(),
            controller: Arc::default(),
            updater: Default::default(),
            theme: Mutex::new(config::settings().theme),
        })
        // 控制台的麦克风（把本机的麦克风发给对方，见 client/src/lib/mic.ts）：用户在连接里打开了才会用到，
        // 直接允许，不再弹 WebView 自己的询问（控制台的数据目录是临时的，不然每次打开控制台都要问一遍）
        .on_permission_request(|_, kind| match kind {
            PermissionKind::Microphone => PermissionResponse::Allow,
            _ => PermissionResponse::Default,
        })
        .invoke_handler(tauri::generate_handler![
            console_url,
            console_ready,
            take_pending_settings,
            prefs::prefs_set,
            glass::orb_sync,
            glass::glass_rect_sync,
            glass::glass_rect_hide,
            glass::glass_bar_sync,
            glass::glass_bar_content,
            glass::glass_bar_hide,
            glass::glass_title_buttons_sync,
            glass::glass_title_buttons_hide,
            set_language,
            clipboard_text,
            set_fullscreen,
            window_fullscreen,
            popout_set_fullscreen,
            popout_fullscreen,
            popout_focus,
            popout_close,
            switch_to_host,
            devices_load,
            devices_save,
            unlock,
            credentials::commands::unlock_store,
            credentials::commands::unlock_load,
            credentials::commands::unlock_has,
            credentials::commands::unlock_forget,
            server_config,
            set_server_config,
            update_status,
            update_check,
            update_install,
            update_open_page,
            update_set_channel,
            update_set_auto_check,
            set_theme,
            settings_get,
            settings_set,
            host_codes,
            host_controls,
            host_kick,
            host_new_code,
            host_new_pairing,
        ])
        .setup(move |app| {
            let handle = app.handle().clone();
            // 命令行问状态、改设置的那扇小门（见 ctl.rs）：只听回环，端口随机
            ctl::serve(handle.clone(), hub.clone());
            if tray::available() {
                tray::create(&handle)?;
            }
            // macOS 的菜单栏（Command+, / Command+W / Command+M 这些系统习惯由它接着，见 menu.rs）
            #[cfg(target_os = "macos")]
            if let Err(e) = menu::install(&handle) {
                warn!("can't install the menu bar: {e:#}");
            }
            #[cfg(target_os = "linux")]
            exit_on_signals(handle.clone());
            // Windows：安装包升级、卸载这一份 Airhand 时让托盘退出（见 winsvc::watch_quit）
            #[cfg(windows)]
            {
                let h = handle.clone();
                winsvc::watch_quit(move || h.exit(0));
            }
            // 默认以被控端启动
            let hosting = if service_mode {
                start_service_link(&handle, &hub)
            } else {
                let code = app.state::<AppState>().host_code.clone();
                Hosting::InProcess(HostService::start(hub.clone(), code))
            };
            app.state::<AppState>().services.lock().unwrap().host = Some(hosting);
            // 自动更新：macOS / Linux 换好了新版本之后退出（重新打开已经安排好了）；
            // Windows 由安装包停下这一份、装好后重新打开托盘
            let h = handle.clone();
            if let Some(u) = update::start(hub.clone(), update_target, move || h.exit(0)) {
                let _ = app.state::<AppState>().updater.set(u);
            }
            // 仅调试构建：方便开发时直接进入控制端
            let dev_controller =
                cfg!(debug_assertions) && std::env::var_os("AIRHAND_DEV_CONTROLLER").is_some();
            if dev_controller {
                set_mode(&handle, Mode::Controller);
            }
            // 功能层的原生材质控件（见 glass.rs）：悬浮球的玻璃球、工具栏浮条 / 弹层 / 沉浸工具条的矩形玻璃。
            // 球的点击与拖动要回调网页，得先把 AppHandle 交给原生视图；必须进 macos 块——玻璃视图是 AppKit
            // 的东西，别的平台上 glass::init 什么都不做，放在 cfg 外面只会变成一句空调用。
            #[cfg(target_os = "macos")]
            {
                glass::init(handle.clone());
                // 直接进入控制端时用不到被控端的权限，切回被控端时再请求
                if !dev_controller {
                    host::macos::request_permissions();
                }
                watch_permissions(hub.clone());
                login_item_startup(hub.clone());
            }

            // 状态（或界面语言）变化 → 刷新托盘 / 通知控制台
            let mut rx = hub.subscribe();
            tauri::async_runtime::spawn(async move {
                let mut lang = None;
                let mut update = None;
                let mut codes = None;
                let mut controlling = None;
                loop {
                    let st = rx.borrow_and_update().clone();
                    tray::refresh(&handle, &st);
                    let cur = i18n::current();
                    if lang.replace(cur) != Some(cur) {
                        if let Some(w) = handle.get_webview_window(CONSOLE) {
                            let _ = w.set_title(&console_title());
                            // `setTitle:` 会把红绿灯顶回系统默认位置（tao 只重放了它自己 view 上
                            // 囤的那份 inset，wry 的 parent view 不在那条路径上），标题改完立刻摆回来
                            #[cfg(target_os = "macos")]
                            settle_traffic_lights(&w);
                        }
                        let _ = handle.emit_to(CONSOLE, "lang-changed", cur);
                    }
                    if update.as_ref() != Some(&st.update) {
                        let _ = handle.emit_to(CONSOLE, "update-changed", &st.update);
                        update = Some(st.update);
                    }
                    // 控制码、配对码：连上中转服务器、被控端启动都会变，面板开着就跟着变
                    let now = status::HostCodes::of(&st.host);
                    if codes.as_ref() != Some(&now) {
                        let _ = handle.emit_to(CONSOLE, HOST_CODES_CHANGED, &now);
                        codes = Some(now);
                    }
                    // 谁在控制本机：控制端连进来、断开、被踢都变，设置面板「被控行为」跟着变
                    let now = status::Controlling::of(&st.host);
                    if controlling.as_ref() != Some(&now) {
                        let _ = handle.emit_to(CONSOLE, HOST_CONTROLS_CHANGED, &now);
                        controlling = Some(now);
                    }
                    if rx.changed().await.is_err() {
                        break;
                    }
                }
            });
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() != CONSOLE {
                return;
            }
            match event {
                WindowEvent::Destroyed => on_console_destroyed(window.app_handle()),
                // AppKit 有几条路径（重建菜单栏、改标题、order front、退出全屏等）会把红绿灯复位
                // 却不走 drawRect:，焦点变化和尺寸变化之后都顺手摆回去，见 [`settle_traffic_lights`]
                #[cfg(target_os = "macos")]
                WindowEvent::Focused(true) => {
                    if let Some(w) = window.app_handle().get_webview_window(CONSOLE) {
                        settle_traffic_lights(&w);
                    }
                }
                // 改尺寸、缩放比例变化、进出全屏：标题栏容器按新窗口高度重新对齐一遍，
                // 容器高度一改 AppKit 就顺手重排红绿灯，这里重建一次
                #[cfg(target_os = "macos")]
                WindowEvent::Resized(_) | WindowEvent::ScaleFactorChanged { .. } => {
                    if let Some(w) = window.app_handle().get_webview_window(CONSOLE) {
                        // 进出全屏也走这里：界面发起的那种（自己做的全屏）在 fullscreen::set 里已经
                        // 直接推过一次（值没变就不发），点绿灯、用菜单进出的系统全屏靠这次 Resized 补上
                        report_fullscreen(&w);
                        settle_traffic_lights(&w);
                    }
                }
                _ => {}
            }
        })
        .build(tauri::generate_context!())
        .expect("can't initialize Tauri");
    // 单实例一直占到进程退出。仅为当前用户安装时交给下面的检查：运行中别的用户为所有用户安装了 Airhand 的话，
    // 这一份让开，那时提前放开
    #[cfg(windows)]
    if user_install {
        watch_service_installed(app.handle().clone(), instance);
    } else {
        INSTANCE.with(|i| *i.borrow_mut() = Some(instance));
    }
    #[cfg(not(windows))]
    INSTANCE.with(|i| *i.borrow_mut() = Some(instance));
    // macOS：和其它平台一样启动后只有托盘（菜单栏）图标，程序坞里没有图标；打开控制台时才显示。
    // 打包的 .app 在 Info.plist 里声明了 LSUIElement，这里是给直接运行的可执行文件用的
    #[cfg(target_os = "macos")]
    let app = {
        let mut app = app;
        app.set_activation_policy(tauri::ActivationPolicy::Accessory);
        app
    };

    app.run(|app, event| match event {
        // 托盘程序：关闭所有窗口时不退出
        RunEvent::ExitRequested {
            code: None, api, ..
        } => api.prevent_exit(),
        // macOS：点了程序坞里的 Airhand 图标。控制台开着但被最小化、藏在别的桌面空间里、
        // 或者被别的窗口整片盖住时，系统走的就是这条（NSApplicationDelegate 的
        // applicationShouldHandleReopen）。以前没人接这一条：图标明明在程序坞里，点下去却什么
        // 也不发生，只能再回菜单栏点「打开控制台」。
        // 必须和托盘「打开控制台」走同一条路（`set_mode` → `switch_services` 启动控制端服务再来
        // `open_console`）：只 `open_console` 会建一个窗口，而控制端服务（连中转服务器那一半）
        // 还停着，界面就一直是「连不上」，这时候只有再回托盘点一次才好。
        #[cfg(target_os = "macos")]
        RunEvent::Reopen { .. } => set_mode(app, Mode::Controller),
        RunEvent::Exit => {
            EXITING.store(true, Ordering::Release);
            let state = app.state::<AppState>();
            {
                let mut sv = state.services.lock().unwrap();
                sv.host = None;
                sv.controller = None;
            }
            // 还有远程控制就当它结束了：先锁屏（见 host::ending），
            // 再让虚拟显示器恢复原样（被控端在本进程里运行时；没用过它就什么也不做）
            host::ending::shutdown();
            host::virtual_display::shutdown();
            popout::close_all(app);
            if let Some(w) = app.get_webview_window(CONSOLE) {
                let _ = w.destroy();
            }
            let dirs: Vec<PathBuf> = std::mem::take(&mut *state.webview_dirs.lock().unwrap());
            for d in dirs {
                ephemeral::remove_with_retry(&d, Duration::from_secs(3));
            }
            #[cfg(target_os = "macos")]
            if let Err(e) = clipfiles::macos::shutdown() {
                warn!("cleaning up received files: {e}");
            }
            #[cfg(any(target_os = "macos", target_os = "linux"))]
            if let Err(e) = host::mic::shutdown() {
                warn!("stopping the virtual microphone: {e}");
            }
            // Linux：对方复制的文件所在的 FUSE 文件系统。挂载在静态变量里，退出时不会自己卸
            #[cfg(target_os = "linux")]
            clipfiles::linux::shutdown();
            // Linux：托盘图标、GStreamer 缓存所在的目录（内存盘 XDG_RUNTIME_DIR 里），退出时删掉
            #[cfg(target_os = "linux")]
            ephemeral::remove_with_retry(&ephemeral::process_dir(), Duration::from_secs(1));
        }
        _ => {}
    });
}

/// Windows 安装版：被控端在系统服务里运行。打开 Airhand 时服务没有运行就启动它；服务停止后托盘也退出。
#[cfg(windows)]
fn start_service_link(app: &AppHandle, hub: &StatusHub) -> Hosting {
    hub.send_modify(|s| {
        s.service = Some(status::ServiceStatus {
            connected: false,
            running: false,
            elsewhere: false,
            autostart: config::settings().autostart,
        })
    });
    std::thread::spawn(|| {
        if let Err(e) = winsvc::start() {
            warn!("can't start the Airhand service: {e:#}");
        }
    });
    // 剪贴板里的文件：替服务里的被控端（SYSTEM）放进剪贴板、以登录的用户的身份读文件（见 winsvc::clip）
    // 任务一直跑到进程退出（不等它）
    drop(winsvc::clip::start_tray());
    let app = app.clone();
    Hosting::Service(winsvc::ipc::AgentLink::start(hub.clone(), move || {
        app.exit(0)
    }))
}

/// Windows 仅为当前用户安装：每隔一会儿看看这台电脑是不是（被别的用户）为所有用户安装了 Airhand。
/// 装了的话这一份让开（不能两个被控端同时运行），先把占着的、看得到的东西都放掉，再问用户要不要卸载这一份，然后退出：
/// * 停下本进程里的被控端和控制端，不再写配置文件；
/// * 关掉控制台、弹出窗口，拿掉托盘图标：被控端停了，菜单里的控制码、连接状态都不对了；
/// * 放开单实例（`instance`）：问的时候为所有用户安装的那份托盘就能打开了（例如那边安装程序的完成页上点"运行 Airhand"）
#[cfg(windows)]
fn watch_service_installed(app: AppHandle, instance: single_instance::Guard) {
    std::thread::spawn(move || {
        loop {
            std::thread::sleep(Duration::from_secs(15));
            if winsvc::service_present() {
                break;
            }
        }
        info!("Airhand got installed for all users, this copy steps aside");
        // 关掉控制台时不要切回被控端（见 on_console_destroyed）
        EXITING.store(true, Ordering::Release);
        {
            let state = app.state::<AppState>();
            let mut sv = state.services.lock().unwrap();
            sv.host = None;
            sv.controller = None;
        }
        config::freeze();
        // 窗口和托盘图标要在主线程上关，关完了再往下走（主线程卡住的话最多等几秒）
        let (closed, wait) = std::sync::mpsc::channel();
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || {
            popout::close_all(&handle);
            if let Some(w) = handle.get_webview_window(CONSOLE) {
                let _ = w.destroy();
            }
            tray::remove(&handle);
            let _ = closed.send(());
        });
        let _ = wait.recv_timeout(Duration::from_secs(5));
        instance.release();
        winsvc::user::step_aside();
        app.exit(0);
    });
}

#[cfg(not(windows))]
fn start_service_link(_app: &AppHandle, _hub: &StatusHub) -> Hosting {
    unreachable!("the host only runs as a service on Windows")
}

/// macOS：用户在系统设置里授予 / 收回权限、打开 / 关掉登录时自动启动时刷新托盘菜单
/// （菜单里有未授权的提示、登录时自动启动的勾选）。
#[cfg(target_os = "macos")]
fn watch_permissions(hub: StatusHub) {
    // 会话里的权限提示（`host::session`）也是 2 秒看一次，共用这一份快照，不必各自去问系统
    let first = host::macos::permissions();
    host::record_permissions((!first.screen, !first.input));

    let perms_hub = hub.clone();
    tauri::async_runtime::spawn(async move {
        let mut last = first;
        loop {
            tokio::time::sleep(Duration::from_secs(2)).await;
            let now = host::macos::permissions();
            host::record_permissions((!now.screen, !now.input));
            if now != last {
                info!(
                    screen = now.screen,
                    input = now.input,
                    "macOS permissions changed"
                );
                last = now;
                perms_hub.send_modify(|_| {});
            }
        }
    });

    // 登录项：用户在系统设置里改了要跟上，但没必要每 2 秒问一次——问一次要起一个阻塞线程过 XPC，
    // 合盖远程的时候这些唤醒白费电，而菜单里的勾选晚半分钟对上完全不影响用。
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(Duration::from_secs(30)).await;
            // 问系统要几毫秒到几十毫秒（XPC），不占用异步运行时的线程
            let Ok(item) = tokio::task::spawn_blocking(login_item::state).await else {
                continue;
            };
            let before = hub.borrow().login_item;
            // 还没查过（启动时由 login_item_startup 查）或者没变：不动
            if before.is_none() || item == before {
                continue;
            }
            info!(state = ?item, "open at login changed in System Settings");
            if let Some(s) = item {
                record_login_item(s);
            }
            hub.send_modify(|st| st.login_item = item);
        }
    });
}

/// macOS：启动时查一下登录时自动启动的状态。第一次从"应用程序"文件夹运行时（config.toml 里还没有 `autostart`）
/// 和 Windows 一样默认打开，只做这一次：之后用户在菜单或者系统设置里关掉了就一直关着（见 [`login_item`]）。
#[cfg(target_os = "macos")]
fn login_item_startup(hub: StatusHub) {
    use login_item::State;
    std::thread::spawn(move || {
        let mut state = login_item::state();
        if config::autostart_default_pending() {
            match state {
                Some(State::Off) => match login_item::set(true, false) {
                    Ok(s) => {
                        info!(state = ?s, "open at login: on by default (first run from the Applications folder)");
                        record_login_item(s);
                        state = Some(s);
                    }
                    // 没记下来：下次启动再试
                    Err(e) => warn!("{e}"),
                },
                // 已经登记过（例如删掉重装）：照现在的记下来，不改
                Some(s @ (State::On | State::NeedsApproval)) => record_login_item(s),
                // 不是 App、还不在"应用程序"文件夹里：放进去之后第一次运行时再做
                Some(State::NotInstalled) | None => {}
            }
        }
        hub.send_modify(|st| st.login_item = state);
    });
}

/// macOS：菜单里的"卸载 Airhand…"。确认之后停掉被控端和控制端、配置文件不再写入，再按顺序清理（见 [`uninstall`]），
/// 最后告诉用户结果并退出
#[cfg(target_os = "macos")]
fn uninstall_app(app: &AppHandle) {
    let Some(mtm) = objc2::MainThreadMarker::new() else {
        return;
    };
    if !uninstall::confirm(mtm) {
        return;
    }
    info!("uninstalling");
    EXITING.store(true, Ordering::Release);
    let state = app.state::<AppState>();
    {
        // 正在控制本机的连接断开，控制台的会话也断开
        let mut sv = state.services.lock().unwrap();
        sv.host = None;
        sv.controller = None;
    }
    if let Some(w) = app.get_webview_window(CONSOLE) {
        let _ = w.destroy();
    }
    // 还没完全停下的被控端不能再把配置文件写回去，删掉也不再重新生成
    config::freeze();
    // 菜单栏图标要在删偏好设置之前拿掉（见 tray::remove）
    tray::remove(app);
    let plan = uninstall::Plan {
        bundle: login_item::bundle(),
        bundle_id: config::BUNDLE_ID.into(),
        exe_name: std::env::current_exe()
            .ok()
            .and_then(|p| Some(p.file_name()?.to_string_lossy().into_owned()))
            .unwrap_or_else(|| "airhand".into()),
        config_dir: config::path().and_then(|p| Some(p.parent()?.to_path_buf())),
    };
    let problems = uninstall::run(&plan);
    uninstall::done(mtm, &problems);
    app.exit(0);
}

/// macOS：把登录时自动启动的状态记进 config.toml（只是记录，以系统设置为准）
#[cfg(target_os = "macos")]
fn record_login_item(s: login_item::State) {
    let on = match s {
        login_item::State::On => true,
        login_item::State::Off | login_item::State::NeedsApproval => false,
        login_item::State::NotInstalled => return,
    };
    if let Err(e) = config::save_autostart(on) {
        warn!("can't save the open at login setting: {e:#}");
    }
}

fn init_logging() {
    let filter = tracing_subscriber::EnvFilter::try_from_env("AIRHAND_LOG")
        .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info,quinn=warn,quinn_proto=warn"));
    // 只输出到 stderr，绝不写日志文件
    let _ = tracing_subscriber::fmt()
        .with_env_filter(filter)
        .with_writer(std::io::stderr)
        .try_init();
}

/// Linux：收到 SIGTERM（注销/关机）、SIGINT（终端里按 Ctrl+C）、SIGHUP 时正常退出，照样清理临时目录。
///
/// 信号处理函数里只做一件事：往管道里写一个字节（异步信号安全），由单独的线程读到后通知事件循环退出。
#[cfg(target_os = "linux")]
fn exit_on_signals(app: AppHandle) {
    use std::sync::atomic::{AtomicI32, Ordering};
    static PIPE: AtomicI32 = AtomicI32::new(-1);

    extern "C" fn on_signal(_: libc::c_int) {
        let fd = PIPE.load(Ordering::Relaxed);
        if fd >= 0 {
            unsafe { libc::write(fd, [1u8].as_ptr().cast(), 1) };
        }
    }

    let mut fds = [0; 2];
    if unsafe { libc::pipe2(fds.as_mut_ptr(), libc::O_CLOEXEC) } != 0 {
        return;
    }
    PIPE.store(fds[1], Ordering::Relaxed);
    unsafe {
        let mut sa: libc::sigaction = std::mem::zeroed();
        sa.sa_sigaction = on_signal as extern "C" fn(libc::c_int) as libc::sighandler_t;
        sa.sa_flags = libc::SA_RESTART;
        libc::sigemptyset(&mut sa.sa_mask);
        for sig in [libc::SIGTERM, libc::SIGINT, libc::SIGHUP] {
            libc::sigaction(sig, &sa, std::ptr::null_mut());
        }
    }
    std::thread::spawn(move || {
        let mut b = [0u8; 1];
        loop {
            match unsafe { libc::read(fds[0], b.as_mut_ptr().cast(), 1) } {
                1 => break,
                -1 if std::io::Error::last_os_error().kind() == std::io::ErrorKind::Interrupted => {
                    continue;
                }
                _ => return,
            }
        }
        info!("received an exit signal");
        app.exit(0);
    });
}

pub(crate) fn enable_dpi_awareness() {
    #[cfg(windows)]
    unsafe {
        use windows::Win32::UI::HiDpi::{
            DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2, SetProcessDpiAwarenessContext,
        };
        // 清单中已声明；这里再设置一次以防万一（已设置时会返回错误，忽略即可）
        let _ = SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    }
}
