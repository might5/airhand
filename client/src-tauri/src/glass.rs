//! 功能层的原生材质控件（macOS）。
//!
//! Apple HIG《Materials》：Liquid Glass 只给「控制和导览元素」那层功能层用，而且材质
//! 必须是系统给的，不能用网页手段仿制（模糊 + 高光 + 透镜边缘不是系统玻璃，和系统
//! 自己的玻璃叠在一起还会互相打架）。
//!
//! 网页是单层合成：原生玻璃盖在 webview 上面会连带盖住网页控件自己的文字，放在下面
//! 又采样不到 webview 的像素、模糊不到远程画面。所以功能层里需要真实材质的控件
//! 直接由原生视图承担——网页只负责算位置（吸附、边界、记住的坐标），原生负责画与交互。
//!
//! 目前接的是悬浮球（专注模式里唯一常驻的控件）：真正的 NSGlassEffectView
//! （macOS 26+，拿不到时退回 NSVisualEffectView），图标用 SF Symbol 画在玻璃里。

use tauri::AppHandle;

#[cfg(target_os = "macos")]
mod mac {
    use std::cell::Cell;
    use std::ffi::CStr;
    use std::sync::OnceLock;

    use objc2::rc::Retained;
    use objc2::runtime::{AnyClass, AnyObject};
    use objc2::{define_class, msg_send, MainThreadOnly};
    use objc2_app_kit::{NSEvent, NSView, NSWindow};
    use objc2_foundation::{MainThreadMarker, NSPoint, NSRect, NSSize, NSString};
    use tauri::{AppHandle, Manager};

    /// 原生球的类名：每次同步都在 contentView 里按「是我的类」找回来，窗口重建也不会拿着野指针。
    /// 不能用 NSView 的 tag 做标记——AppKit 里 `setTag:` 只挂在 NSControl / NSCell 上，
    /// NSView 只有只读的 `tag`，setTag: 会 unrecognized selector 直接 abort。
    const ORB_CLASS: &CStr = c"AirhandOrbView";

    /// 点击 / 拖动结束时回调网页用（AppHandle 是 Send+Sync，放在这里给 objc 方法取）
    static APP: OnceLock<AppHandle> = OnceLock::new();

    /// 临时调试用：球的位置 / 创建结果 / 点击都记一行（验证完删掉）
    pub fn log(msg: &str) {
        use std::io::Write;
        if let Ok(mut f) = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open("/tmp/airhand_orb.log")
        {
            let _ = writeln!(f, "{}", msg);
        }
    }

    pub fn set_app(app: AppHandle) {
        let _ = APP.set(app);
    }

    // 拖动状态：窗口里只有这一颗球，放在主线程线程本地就够，不进视图 ivars
    thread_local! {
        static DRAG_MOUSE: Cell<NSPoint> = const { Cell::new(NSPoint::new(0.0, 0.0)) };
        static DRAG_ORIGIN: Cell<NSPoint> = const { Cell::new(NSPoint::new(0.0, 0.0)) };
        static DRAG_MOVED: Cell<bool> = const { Cell::new(false) };
    }

    struct OrbIvars {}

    define_class!(
        #[unsafe(super(NSView))]
        #[name = "AirhandOrbView"]
        #[thread_kind = MainThreadOnly]
        #[ivars = OrbIvars]
        struct OrbView;

        impl OrbView {
            #[unsafe(method(mouseDown:))]
            fn mouse_down(&self, event: &NSEvent) {
                let this = self as *const Self as *mut NSView;
                DRAG_MOUSE.with(|c| c.set(event.locationInWindow()));
                let origin: NSRect = unsafe { msg_send![this, frame] };
                DRAG_ORIGIN.with(|c| c.set(origin.origin));
                DRAG_MOVED.with(|c| c.set(false));
            }

            #[unsafe(method(mouseDragged:))]
            fn mouse_dragged(&self, event: &NSEvent) {
                let this = self as *const Self as *mut NSView;
                let start = DRAG_MOUSE.with(|c| c.get());
                let from = DRAG_ORIGIN.with(|c| c.get());
                let now = event.locationInWindow();
                let dx = now.x - start.x;
                let dy = now.y - start.y;
                if !DRAG_MOVED.with(|c| c.get()) && dx.abs() < 3.0 && dy.abs() < 3.0 {
                    return;
                }
                DRAG_MOVED.with(|c| c.set(true));
                let mut p = NSPoint::new(from.x + dx, from.y + dy);
                unsafe {
                    let frame: NSRect = msg_send![this, frame];
                    let parent: *mut NSView = msg_send![this, superview];
                    if !parent.is_null() {
                        let b: NSRect = msg_send![parent, bounds];
                        // 和网页一样的边距：球离窗口边缘至少留 EDGE（12），别贴死在边上
                        let edge = 12.0_f64;
                        let max_x = b.origin.x + b.size.width - frame.size.width - edge;
                        let max_y = b.origin.y + b.size.height - frame.size.height - edge;
                        p.x = p.x.clamp(
                            (b.origin.x + edge).min(max_x.max(b.origin.x)),
                            max_x.max(b.origin.x),
                        );
                        p.y = p.y.clamp(
                            (b.origin.y + edge).min(max_y.max(b.origin.y)),
                            max_y.max(b.origin.y),
                        );
                    }
                    let _: () = msg_send![this, setFrameOrigin: p];
                }
            }

            #[unsafe(method(mouseUp:))]
            fn mouse_up(&self, _event: &NSEvent) {
                let this = self as *const Self as *mut NSView;
                let moved = DRAG_MOVED.with(|c| c.get());
                log(if moved { "orb: drag end" } else { "orb: click" });
                let Some(app) = APP.get() else { return };
                unsafe {
                    let frame: NSRect = msg_send![this, frame];
                    let parent: *mut NSView = msg_send![this, superview];
                    let mut web_y = frame.origin.y;
                    if !parent.is_null() {
                        let b: NSRect = msg_send![parent, bounds];
                        web_y = b.size.height - frame.origin.y - frame.size.height;
                    }
                    if moved {
                        // 拖完了：把新位置告诉网页（网页负责存 localStorage 与"本次展开不吸附"）
                        let js = format!(
                            "window.__airhandOrbMoved && window.__airhandOrbMoved({}, {});",
                            frame.origin.x, web_y
                        );
                        eval(app, &js);
                    } else {
                        // 没拖就是点击：交给网页决定工具栏开合
                        eval(app, "window.__airhandOrbClick && window.__airhandOrbClick();");
                    }
                }
            }
        }
    );

    fn eval(app: &AppHandle, js: &str) {
        if let Some(w) = app.get_webview_window(crate::CONSOLE) {
            let _ = w.eval(js);
        }
    }

    /// SF Symbol → NSImage
    unsafe fn symbol_image(name: &str) -> *mut AnyObject {
        let Some(cls) = AnyClass::get(c"NSImage") else {
            return std::ptr::null_mut();
        };
        let ns_name = NSString::from_str(name);
        unsafe {
            msg_send![
                cls,
                imageWithSystemSymbolName: &*ns_name,
                accessibilityDescription: std::ptr::null::<NSString>()
            ]
        }
    }

    /// 建一颗玻璃球（返回 +1 引用，交给 superview 之后由调用方 release）：
    /// 优先 NSGlassEffectView（macOS 26+ 的真实 Liquid Glass），
    /// 系统没有这个类时退回 NSVisualEffectView（.hudWindow 材质，withinWindow 混合）。
    unsafe fn build(frame: NSRect, radius: f64, symbol: &str) -> Option<Retained<OrbView>> {
        let mtm = MainThreadMarker::new()?;
        let this = mtm.alloc::<OrbView>();
        let this = this.set_ivars(OrbIvars {});
        let obj: Retained<OrbView> = unsafe { msg_send![super(this), initWithFrame: frame] };
        let view = Retained::as_ptr(&obj) as *mut NSView;
        unsafe {
            let image = symbol_image(symbol);
            let mut icon: *mut NSView = std::ptr::null_mut();
            if !image.is_null()
                && let Some(cls) = AnyClass::get(c"NSImageView")
            {
                let iv: *mut NSView = msg_send![cls, alloc];
                let iv: *mut NSView = msg_send![iv, initWithFrame: frame];
                let _: () = msg_send![iv, setImage: image];
                let _: () = msg_send![iv, setImageScaling: 2isize]; // 缩放到球里，不拉伸
                icon = iv;
            }

            let has_glass = AnyClass::get(c"NSGlassEffectView").is_some();
            log(&format!("build: glass={has_glass}"));
            if let Some(cls) = AnyClass::get(c"NSGlassEffectView") {
                let g: *mut NSView = msg_send![cls, alloc];
                let g: *mut NSView = msg_send![g, initWithFrame: frame];
                let _: () = msg_send![g, setCornerRadius: radius];
                let _: () = msg_send![g, setStyle: 0isize]; // 0 = regular
                if !icon.is_null() {
                    let _: () = msg_send![g, setContentView: icon];
                }
                let _: () = msg_send![view, addSubview: g];
                let _: () = msg_send![g, release];
            } else if let Some(cls) = AnyClass::get(c"NSVisualEffectView") {
                let v: *mut NSView = msg_send![cls, alloc];
                let v: *mut NSView = msg_send![v, initWithFrame: frame];
                let _: () = msg_send![v, setMaterial: 13isize]; // hudWindow
                let _: () = msg_send![v, setBlendingMode: 1isize]; // withinWindow
                let _: () = msg_send![v, setState: 1isize]; // active
                let _: () = msg_send![v, setWantsLayer: true];
                // 圆角靠 layer 裁
                let layer: *mut AnyObject = msg_send![v, layer];
                if !layer.is_null() {
                    let _: () = msg_send![layer, setCornerRadius: radius];
                    let _: () = msg_send![layer, setMasksToBounds: true];
                }
                let _: () = msg_send![view, addSubview: v];
                let _: () = msg_send![v, release];
                if !icon.is_null() {
                    let _: () = msg_send![view, addSubview: icon];
                    let _: () = msg_send![icon, release];
                }
            } else {
                return None;
            }
        }
        Some(obj)
    }

    fn content_view(app: &AppHandle) -> (*mut NSWindow, *mut NSView, f64) {
        let Some(win) = app.get_webview_window(crate::CONSOLE) else {
            return (std::ptr::null_mut(), std::ptr::null_mut(), 0.0);
        };
        let Ok(ptr) = win.ns_window() else {
            return (std::ptr::null_mut(), std::ptr::null_mut(), 0.0);
        };
        let ns: *mut NSWindow = ptr.cast();
        if ns.is_null() {
            return (std::ptr::null_mut(), std::ptr::null_mut(), 0.0);
        }
        unsafe {
            let content: *mut NSView = msg_send![ns, contentView];
            if content.is_null() {
                return (ns, std::ptr::null_mut(), 0.0);
            }
            let b: NSRect = msg_send![content, bounds];
            (ns, content, b.size.height)
        }
    }

    unsafe fn find_orb(content: *mut NSView) -> *mut NSView {
        unsafe {
            let Some(orb_cls) = AnyClass::get(ORB_CLASS) else {
                return std::ptr::null_mut();
            };
            let cls_ptr: *const AnyClass = orb_cls;
            let subviews: *mut AnyObject = msg_send![content, subviews];
            if subviews.is_null() {
                return std::ptr::null_mut();
            }
            let count: usize = msg_send![subviews, count];
            for i in 0..count {
                let v: *mut NSView = msg_send![subviews, objectAtIndex: i];
                if v.is_null() {
                    continue;
                }
                let mine: bool = msg_send![v, isKindOfClass: cls_ptr];
                if mine {
                    return v;
                }
            }
        }
        std::ptr::null_mut()
    }

    /// 网页算好位置后同步过来：x/y 是窗口内左上角（CSS px = pt），open 换图标
    pub fn sync(x: f64, y: f64, size: f64, open: bool) {
        let Some(app) = APP.get() else {
            log("sync: no app handle");
            return;
        };
        let (_ns, content, height) = content_view(app);
        if content.is_null() {
            log("sync: no content view");
            return;
        }
        log(&format!("sync x={x} y={y} size={size} open={open} content_h={height}"));
        let radius = size / 2.0;
        let frame = NSRect::new(NSPoint::new(x, height - y - size), NSSize::new(size, size));
        let symbol = if open { "xmark" } else { "circle.grid.2x2.fill" };
        unsafe {
            let existing = find_orb(content);
            if existing.is_null() {
                if let Some(v) = build(frame, radius, symbol) {
                    let ptr = Retained::as_ptr(&v) as *mut NSView;
                    let _: () = msg_send![content, addSubview: ptr];
                    drop(v);
                    log("sync: built orb");
                } else {
                    log("sync: build failed");
                }
                return;
            }
            let _: () = msg_send![existing, setFrame: frame];
            let _: () = msg_send![existing, setHidden: false];
            update_symbol(existing, symbol);
        }
    }

    /// 球不再需要时藏起来（切出专注模式）
    pub fn hide() {
        let Some(app) = APP.get() else { return };
        let (_ns, content, _h) = content_view(app);
        if content.is_null() {
            return;
        }
        unsafe {
            let v = find_orb(content);
            if !v.is_null() {
                let _: () = msg_send![v, setHidden: true];
            }
        }
    }

    unsafe fn update_symbol(view: *mut NSView, symbol: &str) {
        unsafe {
            let image = symbol_image(symbol);
            if image.is_null() {
                return;
            }
            let iv_cls = AnyClass::get(c"NSImageView");
            let glass_cls = AnyClass::get(c"NSGlassEffectView");
            let subviews: *mut AnyObject = msg_send![view, subviews];
            if subviews.is_null() {
                return;
            }
            let count: usize = msg_send![subviews, count];
            for i in 0..count {
                let v: *mut AnyObject = msg_send![subviews, objectAtIndex: i];
                if v.is_null() {
                    continue;
                }
                // 直接问「你是不是 NSImageView / NSGlassEffectView」，别对别的类乱发 selector
                if let Some(cls) = iv_cls {
                    let cls_ptr: *const AnyClass = cls;
                    let is_iv: bool = msg_send![v, isKindOfClass: cls_ptr];
                    if is_iv {
                        let _: () = msg_send![v, setImage: image];
                        continue;
                    }
                }
                if let Some(cls) = glass_cls {
                    let cls_ptr: *const AnyClass = cls;
                    let is_glass: bool = msg_send![v, isKindOfClass: cls_ptr];
                    if is_glass {
                        let inner: *mut AnyObject = msg_send![v, contentView];
                        if !inner.is_null() {
                            let _: () = msg_send![inner, setImage: image];
                        }
                    }
                }
            }
        }
    }

}

/// 网页上报悬浮球的位置与状态（CSS px = pt，窗口内左上角坐标）
#[tauri::command]
pub fn orb_sync(
    app: AppHandle,
    x: f64,
    y: f64,
    size: f64,
    open: bool,
    visible: bool,
) -> Result<(), String> {
    let _ = (&app, x, y, size, open, visible);
    #[cfg(target_os = "macos")]
    {
        if visible {
            mac::sync(x, y, size, open);
        } else {
            mac::hide();
        }
    }
    Ok(())
}

/// 启动时把 AppHandle 交给原生视图回调（点击 / 拖动要回调网页）
pub fn init(app: AppHandle) {
    #[cfg(target_os = "macos")]
    mac::set_app(app);
    #[cfg(not(target_os = "macos"))]
    let _ = app;
}
