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
//! 切语言时**只改文字**（[`retitle`]），不重建整套菜单：`set_menu` 之后 AppKit 会把标题栏容器
//! 的布局复位，三个红绿灯先跳到系统默认位置、几十毫秒后才落定，中间那一帧藏也不是摆也不是
//! （藏了是"消失一下再回来"，不藏是"弹一下再弹回去"）。改文字不动 `set_menu`，红绿灯原地不动。
//!
//! Windows / Linux 不装菜单：窗口是无边框的，菜单栏会贴在窗口顶部把界面顶歪，那边用托盘菜单。

use std::sync::Mutex;

use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, Wry};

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

/// 装好的菜单项句柄。
///
/// 存下来是为了切语言时能就地改文字（[`retitle`]）：`MenuItem` / `Submenu` /
/// `PredefinedMenuItem` 内部是 `Arc`，clone 出来留着不挡菜单被系统持有。
struct Handles {
    app_menu: Submenu<Wry>,
    about: PredefinedMenuItem<Wry>,
    settings: MenuItem<Wry>,
    services: PredefinedMenuItem<Wry>,
    hide: PredefinedMenuItem<Wry>,
    hide_others: PredefinedMenuItem<Wry>,
    show_all: PredefinedMenuItem<Wry>,
    quit: PredefinedMenuItem<Wry>,
    file_menu: Submenu<Wry>,
    new_conn: MenuItem<Wry>,
    close_tab: MenuItem<Wry>,
    reopen_tab: MenuItem<Wry>,
    close_window: PredefinedMenuItem<Wry>,
    edit_menu: Submenu<Wry>,
    undo: PredefinedMenuItem<Wry>,
    redo: PredefinedMenuItem<Wry>,
    cut: PredefinedMenuItem<Wry>,
    copy: PredefinedMenuItem<Wry>,
    paste: PredefinedMenuItem<Wry>,
    select_all: PredefinedMenuItem<Wry>,
    view_menu: Submenu<Wry>,
    next_tab: MenuItem<Wry>,
    prev_tab: MenuItem<Wry>,
    overview: MenuItem<Wry>,
    toggle_bar: MenuItem<Wry>,
    toggle_immersive: MenuItem<Wry>,
    fullscreen: PredefinedMenuItem<Wry>,
    window_menu: Submenu<Wry>,
    minimize: PredefinedMenuItem<Wry>,
    zoom: MenuItem<Wry>,
    front: PredefinedMenuItem<Wry>,
    help_menu: Submenu<Wry>,
    home: MenuItem<Wry>,
}

/// 当前装上的那套菜单。只在主线程 / 首次 setup 时写，切语言时读。
static HANDLES: Mutex<Option<Handles>> = Mutex::new(None);

/// 装上菜单栏（只 macOS）：建一套新的并交给 App。启动时调一次，
/// 之后切语言走 [`retitle`]（不再重建，见文件头）。
pub fn install(app: &AppHandle) -> tauri::Result<()> {
    let handles = build(app)?;
    let menu = Menu::with_items(
        app,
        &[
            &handles.app_menu,
            &handles.file_menu,
            &handles.edit_menu,
            &handles.view_menu,
            &handles.window_menu,
            &handles.help_menu,
        ],
    )?;
    app.set_menu(menu)?;
    *HANDLES.lock().unwrap_or_else(|e| e.into_inner()) = Some(handles);
    Ok(())
}

/// 切语言：把装好的每一项换成另一种语言的文字。
///
/// 不碰 `app.set_menu`，所以 AppKit 不会复位标题栏容器，红绿灯不用藏也不用补摆。
/// 还没装过（理论上不会）就退回 [`install`]。
pub fn retitle(app: &AppHandle) -> tauri::Result<()> {
    let guard = HANDLES.lock().unwrap_or_else(|e| e.into_inner());
    let Some(h) = guard.as_ref() else {
        drop(guard);
        return install(app);
    };
    // 每一项都要换：子菜单的标题、普通项、系统项（服务 / 隐藏 / 退出这些的文字是我们给的）
    for result in [
        h.app_menu.set_text("Airhand"),
        h.about.set_text(tr!("关于 Airhand", "About Airhand")),
        h.settings.set_text(tr!("设置…", "Settings…")),
        h.services.set_text(tr!("服务", "Services")),
        h.hide.set_text(tr!("隐藏 Airhand", "Hide Airhand")),
        h.hide_others.set_text(tr!("隐藏其他", "Hide Others")),
        h.show_all.set_text(tr!("显示全部", "Show All")),
        h.quit.set_text(tr!("退出 Airhand", "Quit Airhand")),
        h.file_menu.set_text(tr!("文件", "File")),
        h.new_conn.set_text(tr!("新建连接", "New Connection")),
        h.close_tab.set_text(tr!("关闭标签", "Close Tab")),
        h.reopen_tab
            .set_text(tr!("重新打开关闭的标签", "Reopen Closed Tab")),
        h.close_window.set_text(tr!("关闭窗口", "Close Window")),
        h.edit_menu.set_text(tr!("编辑", "Edit")),
        h.undo.set_text(tr!("撤销", "Undo")),
        h.redo.set_text(tr!("重做", "Redo")),
        h.cut.set_text(tr!("剪切", "Cut")),
        h.copy.set_text(tr!("复制", "Copy")),
        h.paste.set_text(tr!("粘贴", "Paste")),
        h.select_all.set_text(tr!("全选", "Select All")),
        h.view_menu.set_text(tr!("显示", "View")),
        h.next_tab.set_text(tr!("下一个标签", "Next Tab")),
        h.prev_tab.set_text(tr!("上一个标签", "Previous Tab")),
        h.overview.set_text(tr!("多屏总览", "All Displays")),
        h.toggle_bar.set_text(tr!("显示工具栏", "Show Toolbar")),
        h.toggle_immersive.set_text(tr!("专注模式", "Focus Mode")),
        h.fullscreen
            .set_text(tr!("进入全屏幕", "Enter Full Screen")),
        h.window_menu.set_text(tr!("窗口", "Window")),
        h.minimize.set_text(tr!("最小化", "Minimize")),
        h.zoom.set_text(tr!("缩放", "Zoom")),
        h.front.set_text(tr!("前置全部窗口", "Bring All to Front")),
        h.help_menu.set_text(tr!("帮助", "Help")),
        h.home.set_text(tr!("项目主页", "Project Home")),
    ] {
        result?;
    }
    Ok(())
}

/// 按当前语言建一整套菜单项（不交给 App，由 [`install`] 决定）。
///
/// 这里的文字和 [`retitle`] 那一份必须一致：加项 / 改文案时两处一起改。
fn build(app: &AppHandle) -> tauri::Result<Handles> {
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
    let close_window =
        PredefinedMenuItem::close_window(app, Some(&tr!("关闭窗口", "Close Window")))?;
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
    let undo = PredefinedMenuItem::undo(app, Some(&tr!("撤销", "Undo")))?;
    let redo = PredefinedMenuItem::redo(app, Some(&tr!("重做", "Redo")))?;
    let cut = PredefinedMenuItem::cut(app, Some(&tr!("剪切", "Cut")))?;
    let copy = PredefinedMenuItem::copy(app, Some(&tr!("复制", "Copy")))?;
    let paste = PredefinedMenuItem::paste(app, Some(&tr!("粘贴", "Paste")))?;
    let select_all = PredefinedMenuItem::select_all(app, Some(&tr!("全选", "Select All")))?;
    let edit_menu = Submenu::with_items(
        app,
        tr!("编辑", "Edit"),
        true,
        &[
            &undo,
            &redo,
            &PredefinedMenuItem::separator(app)?,
            &cut,
            &copy,
            &paste,
            &select_all,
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
    // 系统的全屏（绿灯）：窗口挪进单独的全屏空间。界面的「专注模式」走的是自己做的全屏（见
    // src-tauri/src/fullscreen.rs），全屏期间菜单栏和程序坞不出现，区别只在于它还要顺手把工具栏
    // 换成悬浮的。两者分开放是因为它们归不同的地方管：「进入全屏幕」是系统行为（勾选状态、标题都由
    // AppKit 维护，挪进全屏空间也是它做的），「专注模式」是界面行为
    let fullscreen =
        PredefinedMenuItem::fullscreen(app, Some(&tr!("进入全屏幕", "Enter Full Screen")))?;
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
            &fullscreen,
        ],
    )?;

    // ── 窗口 ──
    let minimize = PredefinedMenuItem::minimize(app, Some(&tr!("最小化", "Minimize")))?;
    let zoom = MenuItem::with_id(app, "zoom_window", tr!("缩放", "Zoom"), true, None::<&str>)?;
    let front = PredefinedMenuItem::bring_all_to_front(
        app,
        Some(&tr!("前置全部窗口", "Bring All to Front")),
    )?;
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
    let home = MenuItem::with_id(
        app,
        "open_home",
        tr!("项目主页", "Project Home"),
        true,
        None::<&str>,
    )?;
    let help_menu = Submenu::with_items(app, tr!("帮助", "Help"), true, &[&home])?;

    Ok(Handles {
        app_menu,
        about,
        settings,
        services,
        hide,
        hide_others,
        show_all,
        quit,
        file_menu,
        new_conn,
        close_tab,
        reopen_tab,
        close_window,
        edit_menu,
        undo,
        redo,
        cut,
        copy,
        paste,
        select_all,
        view_menu,
        next_tab,
        prev_tab,
        overview,
        toggle_bar,
        toggle_immersive,
        fullscreen,
        window_menu,
        minimize,
        zoom,
        front,
        help_menu,
        home,
    })
}
