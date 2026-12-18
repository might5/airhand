//! 控制台窗口全屏。
//!
//! 全屏时标签栏藏起来，工具栏悬浮在顶端，鼠标碰到屏幕顶端时出现（见界面的 SessionView），
//! 所以全屏期间网页必须能收到屏幕最顶端的鼠标移动。Windows / Linux 的控制台是无边框窗口，
//! Tauri 为了能拖动窗口边缘改大小，会拦下窗口边缘一圈的鼠标事件，全屏时也照拦不误：
//!
//! * Windows：窗口上盖了一层透明子窗口（`TAURI_DRAG_RESIZE_WINDOW`），挡住顶端的几个像素。
//!   窗口变为"不可调整大小"时 Tauri 会拿掉它，所以全屏期间关掉可调整大小；
//! * Linux：webview 的 `motion-notify-event` 上接了处理函数，鼠标在边缘 5px（乘以缩放）以内时
//!   换成改大小的光标并吞掉事件。全屏期间暂停这个信号上接的处理函数（WebKit 自己处理鼠标
//!   用的是类的默认处理，不受影响）。不能用关掉可调整大小的办法：GTK 会把不可调整大小的窗口
//!   固定成最小尺寸，全屏窗口可能缩小；
//! * macOS：用系统的全屏（窗口挪进单独的全屏空间），窗口的菜单栏、标题栏、程序坞都由 AppKit
//!   收拾，见 [`mac`]。
//!
//! 顺序：先全屏再停用边缘，先恢复边缘再退出全屏。Windows 退出全屏时如果窗口回到最大化，
//! 要靠退出全屏引起的 WM_SIZE 让 Tauri 收起拖动区，所以要先恢复。

use tauri::WebviewWindow;

#[cfg(target_os = "macos")]
pub use mac::{set, sync_notch};

/// 窗口是不是全屏
pub fn is_on(window: &WebviewWindow) -> tauri::Result<bool> {
    window.is_fullscreen()
}

#[cfg(not(target_os = "macos"))]
pub fn set(window: &WebviewWindow, on: bool) -> tauri::Result<()> {
    if on {
        window.set_fullscreen(true)?;
        pause_edge_resize(window, true)
    } else {
        pause_edge_resize(window, false)?;
        window.set_fullscreen(false)
    }
}

#[cfg(windows)]
fn pause_edge_resize(window: &WebviewWindow, paused: bool) -> tauri::Result<()> {
    window.set_resizable(!paused)
}

#[cfg(target_os = "linux")]
fn pause_edge_resize(window: &WebviewWindow, paused: bool) -> tauri::Result<()> {
    use glib::gobject_ffi;
    use glib::prelude::*;
    use glib::translate::IntoGlib;

    // 记在 webview 上：屏蔽和解除要配对（重复全屏、控制台关掉重开都不会弄乱）
    const PAUSED: &str = "airhand-edge-resize-paused";

    window.with_webview(move |wv| {
        let view = wv.inner();
        let obj = view.upcast_ref::<glib::Object>();
        // SAFETY: 只在主线程上读写自己的 key，类型始终是 bool
        let was = unsafe { obj.data::<bool>(PAUSED).is_some_and(|p| *p.as_ref()) };
        if was == paused {
            return;
        }
        unsafe {
            obj.set_data(PAUSED, paused);
            let signal = gobject_ffi::g_signal_lookup(
                c"motion-notify-event".as_ptr(),
                obj.type_().into_glib(),
            );
            if signal == 0 {
                return;
            }
            let block_or_unblock = if paused {
                gobject_ffi::g_signal_handlers_block_matched
            } else {
                gobject_ffi::g_signal_handlers_unblock_matched
            };
            use std::ptr::null_mut;
            block_or_unblock(
                obj.as_ptr().cast(),
                gobject_ffi::G_SIGNAL_MATCH_ID,
                signal,
                0,
                null_mut(),
                null_mut(),
                null_mut(),
            );
        }
    })
}

/// macOS：全屏就是系统的全屏空间，窗口本身交回给 AppKit 管。
///
/// 不再自己摆窗口：早先的做法是把窗口四周各铺出屏幕（`OVERSCAN`），垫一层黑底挡住圆角，再用
/// `NSApplicationPresentationOptions` 藏起菜单栏和程序坞、手动藏红绿灯。那一套的代价越来越大——圆角、
/// 刘海、标题栏容器、红绿灯位置、多显示器、调度中心里的窗口列表都要一样一样跟系统对齐，
/// 而窗口一变大就会把界面的「窗口全屏了吗」翻错。现在只做一件系统做不到的事：
///
/// * 带刘海的屏幕：全屏窗口铺满整块屏幕，网页顶端会钻进刘海底下。告诉网页刘海那一条有多高
///   （`--fullscreen-top`，见 styles.css 的 `.app.immersive`），内容放到它下面、留一条黑边，
///   和系统全屏里的 Safari 一样。
///
/// 取舍：系统全屏里鼠标碰到屏幕顶端，菜单栏连同窗口标题栏会滑下来盖住悬浮工具栏；碰到底端，
/// 程序坞会弹出来挡住远程画面底部。在全屏空间里能藏起菜单栏，但程序坞不听（macOS 27 上窗口代理
/// 回答 HideDock、再直接设置 App 的显示选项、再加 DisableProcessSwitching，碰到底端照样弹出）。
/// 接受这两点，换回窗口行为全部由系统负责。
///
/// 顺带：退出全屏由 AppKit 把窗口放回原来的空间和位置大小（控制台在全屏里被切到别的页面时，
/// 界面会让窗口退出全屏，于是窗口回到进全屏之前的样子）；控制台在全屏中被关掉时也由系统收拾。
#[cfg(target_os = "macos")]
mod mac {
    use objc2::MainThreadMarker;
    use objc2::sel;
    use objc2_app_kit::NSWindow;
    use objc2_foundation::NSObjectProtocol;
    use tauri::WebviewWindow;

    pub fn set(window: &WebviewWindow, on: bool) -> tauri::Result<()> {
        let w = window.clone();
        window.run_on_main_thread(move || {
            if MainThreadMarker::new().is_none() {
                return;
            }
            sync_notch(&w, on);
            // 系统全屏：动画、挪进单独的全屏空间、收起菜单栏和标题栏都归 AppKit，
            // 退出时窗口回到原来的位置大小。转场中的重复调用由 tao 自己挡（排队，状态相同直接返回）
            let _ = w.set_fullscreen(on);
        })
    }

    /// 告诉网页刘海那一条有多高（`--fullscreen-top`，见 styles.css 的 `.app.immersive`）。
    ///
    /// 界面自己发起时由 [`set`] 调，点绿色按钮、用菜单进出全屏时由窗口事件那边调
    /// （见 `crate::report_fullscreen`）——两条路都要走，否则界面上留的白边和刘海对不上。
    /// 退出时清零，免得下次进全屏之前先按上一次的高度留边。
    pub fn sync_notch(window: &WebviewWindow, on: bool) {
        let top = if on { notch_height(window) } else { 0.0 };
        let _ = window.eval(format!(
            "document.documentElement.style.setProperty('--fullscreen-top', '{top}px')"
        ));
    }

    /// 窗口所在屏幕顶端被刘海占掉的高度（没有刘海是 0）
    fn notch_height(window: &WebviewWindow) -> f64 {
        let Ok(ptr) = window.ns_window() else {
            return 0.0;
        };
        // SAFETY: 在主线程上，Tauri 给的是这个窗口的 NSWindow
        let Some(ns) = (unsafe { ptr.cast::<NSWindow>().as_ref() }) else {
            return 0.0;
        };
        let Some(screen) = ns.screen() else {
            return 0.0;
        };
        // macOS 12 起才有
        if screen.respondsToSelector(sel!(safeAreaInsets)) {
            screen.safeAreaInsets().top
        } else {
            0.0
        }
    }
}
