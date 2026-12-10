//! macOS 屏幕顶部的菜单栏。
//!
//! 以前控制台只有托盘菜单，系统习惯的 Command 组合基本落空：Command+Q 不知道该退到哪、
//! Command+, 没有设置可开、Command+W 直接关掉窗口把会话全断了。这里按 macOS 的常规布局摊开：
//!
//! * **Airhand**：关于、设置…（Command+,）、服务、隐藏、退出（系统项，就地处理）；
//! * **文件**：新建连接（Command+T）、关闭标签（Command+W）、重新打开关闭的标签（Shift+Command+T）、
//!   关闭窗口（Shift+Command+W）；
//! * **编辑**：撤销 / 重做 / 剪切 / 复制 / 粘贴 / 全选 —— 全用系统项，输入框里才能按 macOS 的规矩工作；
//! * **显示**：多屏总览、显示 / 隐藏工具栏、专注模式、全屏；
//! * **窗口**：最小化（Command+M）、缩放、前置全部窗口；
//! * **帮助**：项目主页。
//!
//! 菜单项分两类：
//! * 和窗口、系统打交道的（退出、隐藏、最小化、缩放、全屏）在 [`crate::on_menu`] 里就地处理；
//! * 和界面状态打交道的（新建连接、关标签、多屏总览……）发 `menu` 事件给控制台，由 `src/App.tsx`
//!   的 `menuAction` 处理 —— 只有它知道现在有几个标签、选的是哪个、工具栏开着没有。
//!
//! Windows / Linux 不装菜单：窗口是无边框的，菜单栏会贴在窗口顶部把界面顶歪，那边用托盘菜单。

use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::AppHandle;

/// 菜单项 id：和界面状态打交道的这些由控制台处理（见 `src/App.tsx` 的 `menuAction`），
/// 加新项时两边一起加。
pub const UI_ITEMS: &[&str] = &[
    "settings",
    "new_connection",
    "close_tab",
    "reopen_tab",
    "overview",
    "next_tab",
    "prev_tab",
    "toggle_bar",
    "toggle_immersive",
];

/// 装上菜单栏（只 macOS）。语言切换后要重新装一次（菜单文字跟着变，见 [`crate::set_lang`]）。
pub fn install(app: &AppHandle) -> tauri::Result<()> {
    // ── Airhand ──
    let about = PredefinedMenuItem::about(app, Some(&tr!("关于 Airhand", "About Airhand")), None)?;
    let settings = MenuItem::with_id(
        app,
        "settings",
        tr!("设置…", "Settings…"),
        true,
        Some("CmdOrCtrl+,"),
    )?;
    let services = PredefinedMenuItem::services(app, Some(&tr!("服务", "Services")))?;
    let hide = PredefinedMenuItem::hide(app, Some(&tr!("隐藏 Airhand", "Hide Airhand")))?;
    let hide_others = PredefinedMenuItem::hide_others(app, Some(&tr!("隐藏其他", "Hide Others")))?;
    let show_all = PredefinedMenuItem::show_all(app, Some(&tr!("显示全部", "Show All")))?;
    let quit = PredefinedMenuItem::quit(app, Some(&tr!("退出 Airhand", "Quit Airhand")))?;
    let app_menu = Submenu::with_items(
        app,
        "Airhand",
        true,
        &[
            &about,
            &PredefinedMenuItem::separator(app)?,
            &settings,
            &PredefinedMenuItem::separator(app)?,
            &services,
            &PredefinedMenuItem::separator(app)?,
            &hide,
            &hide_others,
            &show_all,
            &PredefinedMenuItem::separator(app)?,
            &quit,
        ],
    )?;

    // ── 文件 ──
    let new_conn = MenuItem::with_id(
        app,
        "new_connection",
        tr!("新建连接", "New Connection"),
        true,
        Some("CmdOrCtrl+T"),
    )?;
    let close_tab = MenuItem::with_id(
        app,
        "close_tab",
        tr!("关闭标签", "Close Tab"),
        true,
        Some("CmdOrCtrl+W"),
    )?;
    let reopen_tab = MenuItem::with_id(
        app,
        "reopen_tab",
        tr!("重新打开关闭的标签", "Reopen Closed Tab"),
        true,
        Some("Shift+CmdOrCtrl+T"),
    )?;
    // 真的关窗口另给一个键：Command+W 归标签（和浏览器一样），要关窗口用 Shift+Command+W
    let close_window = PredefinedMenuItem::close_window(app, Some(&tr!("关闭窗口", "Close Window")))?;
    let file_menu = Submenu::with_items(
        app,
        tr!("文件", "File"),
        true,
        &[
            &new_conn,
            &close_tab,
            &reopen_tab,
            &PredefinedMenuItem::separator(app)?,
            &close_window,
        ],
    )?;

    // ── 编辑：全用系统项，输入框（控制码、密码、服务器地址）里才有撤销 / 中文输入法的候选条 ──
    let edit_menu = Submenu::with_items(
        app,
        tr!("编辑", "Edit"),
        true,
        &[
            &PredefinedMenuItem::undo(app, Some(&tr!("撤销", "Undo")))?,
            &PredefinedMenuItem::redo(app, Some(&tr!("重做", "Redo")))?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::cut(app, Some(&tr!("剪切", "Cut")))?,
            &PredefinedMenuItem::copy(app, Some(&tr!("复制", "Copy")))?,
            &PredefinedMenuItem::paste(app, Some(&tr!("粘贴", "Paste")))?,
            &PredefinedMenuItem::select_all(app, Some(&tr!("全选", "Select All")))?,
        ],
    )?;

    // ── 显示 ──
    let next_tab = MenuItem::with_id(
        app,
        "next_tab",
        tr!("下一个标签", "Next Tab"),
        true,
        Some("Ctrl+Tab"),
    )?;
    let prev_tab = MenuItem::with_id(
        app,
        "prev_tab",
        tr!("上一个标签", "Previous Tab"),
        true,
        Some("Ctrl+Shift+Tab"),
    )?;
    let overview = MenuItem::with_id(
        app,
        "overview",
        tr!("多屏总览", "All Displays"),
        true,
        Some("Shift+CmdOrCtrl+O"),
    )?;
    let toggle_bar = MenuItem::with_id(
        app,
        "toggle_bar",
        tr!("显示工具栏", "Show Toolbar"),
        true,
        Some("Shift+CmdOrCtrl+B"),
    )?;
    let toggle_immersive = MenuItem::with_id(
        app,
        "toggle_immersive",
        tr!("专注模式", "Focus Mode"),
        true,
        Some("Shift+CmdOrCtrl+F"),
    )?;
    // 系统的全屏（绿灯）——它管的是窗口，和我们的专注模式（藏起两条栏 + 全屏）是两件事，
    // 所以分开放：菜单里的「进入全屏幕」是系统行为，「专注模式」是界面行为
    let view_menu = Submenu::with_items(
        app,
        tr!("显示", "View"),
        true,
        &[
            &next_tab,
            &prev_tab,
            &PredefinedMenuItem::separator(app)?,
            &overview,
            &toggle_bar,
            &toggle_immersive,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::fullscreen(app, Some(&tr!("进入全屏幕", "Enter Full Screen")))?,
        ],
    )?;

    // ── 窗口 ──
    let minimize = PredefinedMenuItem::minimize(app, Some(&tr!("最小化", "Minimize")))?;
    let zoom = MenuItem::with_id(app, "zoom_window", tr!("缩放", "Zoom"), true, None::<&str>)?;
    let front = PredefinedMenuItem::bring_all_to_front(app, Some(&tr!("前置全部窗口", "Bring All to Front")))?;
    let window_menu = Submenu::with_items(
        app,
        tr!("窗口", "Window"),
        true,
        &[
            &minimize,
            &zoom,
            &PredefinedMenuItem::separator(app)?,
            &front,
        ],
    )?;

    // ── 帮助 ──
    let home = MenuItem::with_id(app, "open_home", tr!("项目主页", "Project Home"), true, None::<&str>)?;
    let help_menu = Submenu::with_items(app, tr!("帮助", "Help"), true, &[&home])?;

    let menu = Menu::with_items(
        app,
        &[&app_menu, &file_menu, &edit_menu, &view_menu, &window_menu, &help_menu],
    )?;
    app.set_menu(menu)?;
    Ok(())
}
