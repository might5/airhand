//! 功能层的原生材质控件（macOS）。
//!
//! Apple HIG《Materials》：Liquid Glass 只给「控制和导览元素」那层功能层用，而且材质
//! 必须是系统给的，不能用网页手段仿制（模糊 + 高光 + 透镜边缘不是系统玻璃，和系统
//! 自己的玻璃叠在一起还会互相打架）。
//!
//! 两种视图共用同一套材质与退路，但 **层级不一样**，改的时候不要混：
//!
//! 1. 悬浮球（专注模式里唯一常驻的控件，命令 `orb_sync`）：真正的 NSGlassEffectView
//!    （macOS 26+，拿不到时退回 NSVisualEffectView），图标用 SF Symbol 画在玻璃里——
//!    内容由原生画，所以玻璃盖在 webview 上没有遮挡问题。它挂在 **webview 之上**
//!    （`content.addSubview:` 即置顶），因为球要自己接点击、图标要原生绘制。
//! 2. 矩形玻璃（标签栏那一条，命令 `glass_rect_sync` / `glass_rect_hide`）：
//!    按网页报来的位置 / 尺寸 / 圆角摆好，同一窗口内可以有多块，靠 identifier 区分。
//!    它挂在 **webview 之下**（`addSubview:positioned:NSWindowBelow relativeTo:webview`），
//!    见 `attach_below_webview`。原因就是上面那条限制：盖在上面会把网页画在下面的像素一起
//!    糊掉。所以这一类只适合「文字仍由网页画、且网页在那处不铺不透明底」的位置（标签栏）。
//! 3. 原生工具条（主工具栏浮条、沉浸工具条、弹出窗口工具条，命令 `glass_bar_sync` /
//!    `glass_bar_content` / `glass_bar_hide`）：材质复用第 2 类的矩形玻璃视图，但**挂在
//!    webview 之上**（`addSubview:` 置顶，先材质后内容视图），内容（图标 SF Symbol、文字、
//!    悬浮 / 按下态）全部由 `BarView` 用 AppKit 画。样式数字不在这里写死，一律由前端从
//!    `getComputedStyle` 读出来随 `glass_bar_content` 报文送过来（见 client/src/lib/nativeBar.ts）。
//!    这是唯一能既看见系统材质、又不糊文字的做法：材质在上层才透得出来，而它的内容也必须是
//!    原生画的，网页那层则整块让位（`.native` → opacity 0 + pointer-events none），
//!    点击由 `BarView` 接住后 emit `airhand-native-bar` 回前端，触发同一颗按钮原来的 onClick。
//!    总开关：`mac::NATIVE_BARS`（与前端 `NATIVE_BARS` 成对，两边都 false 才是真回退）。
//!
//! 落到屏幕上，同一处位置的叠放顺序（从下往上），两种层级并排画出来：
//!
//! ```text
//! NSWindow 背景（transparent）
//!   → 矩形玻璃（系统材质，第 2 类，只在标签栏这类位置）
//!   → WKWebView（网页内容：列表 / 卡片 / 远程画面）
//!       → 工具条材质（第 3 类，盖在 webview 之上）
//!           → 工具条内容视图 BarView（原生画的图标与文字）
//!   → 悬浮球（第 1 类，原生视图，同样盖在 webview 之上）
//! ```
//!
//! 第 2 类的取舍：玻璃在下面、文字由网页画在上面，文字不会被糊掉；反过来，网页在该处只要画了
//! 不透明像素（远程画面、卡片、实色内容层），玻璃就被它挡住——所以这一类材质只会出现在网页
//! 让位（`.native` → 背景 transparent）的位置，内容区仍是实色，不存在「玻璃盖住视频」的错层。
//! 第 3 类则相反：材质盖在网页之上，靠「内容也原生画 + 网页整块让位」来同时满足材质与清晰度。
//!
//! 这条链路要求窗口与 webview 自身都透明（见 lib.rs 的 `transparent(true)` 与
//! `clear_webview_background`），否则 WKWebView 会画一层白色 under-page，把玻璃整个盖住。

use tauri::AppHandle;

#[cfg(target_os = "macos")]
mod mac {
    use std::cell::Cell;
    use std::ffi::CStr;
    use std::sync::OnceLock;

    use objc2::rc::Retained;
    use objc2::runtime::{AnyClass, AnyObject};
    use objc2::{MainThreadOnly, define_class, msg_send};
    use objc2_app_kit::{NSButton, NSEvent, NSView, NSWindow};
    use objc2_foundation::{MainThreadMarker, NSPoint, NSRect, NSSize, NSString};
    use tauri::{AppHandle, Manager};

    /// 原生球的类名：每次同步都在 contentView 里按「是我的类」找回来，窗口重建也不会拿着野指针。
    /// 不能用 NSView 的 tag 做标记——AppKit 里 `setTag:` 只挂在 NSControl / NSCell 上，
    /// NSView 只有只读的 `tag`，setTag: 会 unrecognized selector 直接 abort。
    const ORB_CLASS: &CStr = c"AirhandOrbView";

    /// 矩形玻璃的类名：工具栏浮条、弹层、沉浸工具条共用一套视图，靠 `identifier` 区分是哪一块。
    /// 同理不按 tag 记（NSView 只有只读的 tag），用的是 `identifier`（工具栏自己就用它做标识）。
    const RECT_CLASS: &CStr = c"AirhandGlassRect";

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

    struct RectIvars {}

    define_class!(
        #[unsafe(super(NSView))]
        #[name = "AirhandGlassRect"]
        #[thread_kind = MainThreadOnly]
        #[ivars = RectIvars]
        struct RectView;

        impl RectView {
            /// 玻璃只负责画材质，不接鼠标：它盖在 webview 之上，点击必须穿过去打到网页自己画在
            /// 这块玻璃下面的按钮上（网页层的底色 / 描边 / 投影已经让位，控件本身还在原处）。
            #[unsafe(method(hitTest:))]
            fn hit_test(&self, _point: NSPoint) -> *mut NSView {
                std::ptr::null_mut()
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
            // 球自己的坐标是 (0,0,size,size)：传进来的 frame 带的是**窗口**里的原点，
            // 子视图（玻璃、图标）一律按球内坐标摆。0.4.13 这里错用了窗口坐标，玻璃和图标
            // 都被摆到球外面去了（NSView 默认不裁子视图，画出来全在球之外、被画面盖住），
            // 球本体等于一个空白 view —— 用户看到的就是「悬浮球根本没有」。
            let inner = NSRect::new(NSPoint::new(0.0, 0.0), frame.size);
            // 球必须 layer-backed：WKWebView 是图层合成渲染，非 layer-backed 的兄弟视图会被它压在下面，
            // 位置对了也可能一个像素都看不到。
            let _: () = msg_send![view, setWantsLayer: true];
            let image = symbol_image(symbol);
            let mut icon: *mut NSView = std::ptr::null_mut();
            if !image.is_null()
                && let Some(cls) = AnyClass::get(c"NSImageView")
            {
                let iv: *mut NSView = msg_send![cls, alloc];
                let iv: *mut NSView = msg_send![iv, initWithFrame: inner];
                let _: () = msg_send![iv, setImage: image];
                let _: () = msg_send![iv, setImageScaling: 2isize]; // 缩放到球里，不拉伸
                icon = iv;
            }

            let has_glass = AnyClass::get(c"NSGlassEffectView").is_some();
            log(&format!("build: glass={has_glass}"));
            if let Some(cls) = AnyClass::get(c"NSGlassEffectView") {
                let g: *mut NSView = msg_send![cls, alloc];
                let g: *mut NSView = msg_send![g, initWithFrame: inner];
                let _: () = msg_send![g, setCornerRadius: radius];
                let _: () = msg_send![g, setStyle: 0isize]; // 0 = regular
                if !icon.is_null() {
                    let _: () = msg_send![g, setContentView: icon];
                }
                let _: () = msg_send![view, addSubview: g];
                let _: () = msg_send![g, release];
            } else if let Some(cls) = AnyClass::get(c"NSVisualEffectView") {
                let v: *mut NSView = msg_send![cls, alloc];
                let v: *mut NSView = msg_send![v, initWithFrame: inner];
                let _: () = msg_send![v, setMaterial: 11isize]; // hudWindow（球是深色 HUD，浅色系统下也保持深）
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
        content_view_of(app, crate::CONSOLE)
    }

    /// 取某个窗口的 contentView 与高度。矩形的坐标是「窗口内左上角」，换算成 AppKit 的左下角要窗口高度，
    /// 所以一并取出来。弹出窗口（popout）的界面也挂玻璃，必须按 label 找窗口，不能一律用控制台窗口。
    fn content_view_of(app: &AppHandle, label: &str) -> (*mut NSWindow, *mut NSView, f64) {
        let Some(win) = app.get_webview_window(label) else {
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

    /// 网页坐标（CSS 像素、左上角原点）→ contentView 坐标（左下角原点）用的基准。
    ///
    /// 基准必须是**网页层自己的 frame**，不能用 contentView 的高度：窗口全屏（隐藏式标题栏）
    /// 时 contentView 会比网页视口高出一个 titlebar（1662×1050 的窗口实测差 48pt），拿 contentView
    /// 高度当 `win_h - y - height` 里的 win_h，整条工具条会被往上顶同一段距离、上半截被窗口顶边
    /// 裁掉 —— 现象就是「全屏时工具条显示不全」。认不出网页层时退回 contentView 自身（与以前一致）。
    ///
    /// 返回 (x 偏移, 顶部 y)：网页左上角落在 contentView 里哪一点。
    fn web_base(content: *mut NSView, content_h: f64) -> (f64, f64) {
        unsafe {
            let web = webview_of(content);
            if web.is_null() {
                return (0.0, content_h);
            }
            let f: NSRect = msg_send![web, frame];
            if f.size.width < 1.0 || f.size.height < 1.0 {
                return (0.0, content_h);
            }
            (f.origin.x, f.origin.y + f.size.height)
        }
    }

    /// 视图的类名：用来在视图树里认出网页层，也用来跳过我们自己的视图。
    unsafe fn class_name_of(view: *mut NSView) -> String {
        unsafe {
            let obj: &AnyObject = &*(view as *const AnyObject);
            obj.class().name().to_string_lossy().into_owned()
        }
    }

    /// 找出窗口里的网页层（WKWebView）。不去拿 wry / tauri 的 Rust 封装——那要跟着上游 API 改，
    /// 这里只在 contentView 的视图树里按类名认：WKWebView 自身，以及 tauri 可能包在外面的容器。
    /// 认不出来返回 null，调用方走「和以前一样挂在上层」的退路，功能不至于整块消失。
    unsafe fn webview_of(content: *mut NSView) -> *mut NSView {
        unsafe {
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
                let name = class_name_of(v);
                if name.contains("WKWebView") || name.contains("WryWebView") {
                    return v;
                }
            }
        }
        std::ptr::null_mut()
    }

    /// 矩形玻璃专用的挂载方式：插到 webview **之下**（NSWindowBelow = -1）。
    ///
    /// 这是「玻璃有材质、文字还清晰」的那一步——材质在下面，网页画的按钮文字和图标画在上面。
    /// 悬浮球不走这里：球用 `addSubview:` 直接置顶，它要自己接点击、图标由原生画，不存在被糊的问题。
    /// 两类视图的层级是有意分开的，别为了省事合成一条。
    unsafe fn attach_below_webview(content: *mut NSView, view: *mut NSView) {
        unsafe {
            let web = webview_of(content);
            if web.is_null() {
                // 认不出网页层（上游改了视图结构）：退回置顶，功能可用，但玻璃会盖住网页文字
                let _: () = msg_send![content, addSubview: view];
            } else {
                let _: () = msg_send![
                    content,
                    addSubview: view,
                    positioned: -1isize,
                    relativeTo: web
                ];
            }
        }
    }

    /// 让 WKWebView 不画自己的背景（那层白色 under-page）。
    ///
    /// 窗口透明之后，这层白会把 webview 之下的玻璃整个盖住，功能层的材质一点都露不出来。
    /// `drawsBackground` 不是 WKWebView 的公开属性，只能走 KVC——wry 内部开 transparent 时
    /// 也是同一条路（`setValue:NO forKey:@"drawsBackground"`）。这里显式再做一次，
    /// 免得上游版本差异让这层白回来，那玻璃就又「看不见」了。
    pub fn clear_webview_background(app: &AppHandle, label: &str) {
        let (_ns, content, _h) = content_view_of(app, label);
        if content.is_null() {
            return;
        }
        unsafe {
            let web = webview_of(content);
            if web.is_null() {
                return;
            }
            let Some(num_cls) = AnyClass::get(c"NSNumber") else {
                return;
            };
            let no: *mut AnyObject = msg_send![num_cls, numberWithBool: false];
            let key = NSString::from_str("drawsBackground");
            let _: () = msg_send![web, setValue: no, forKey: &*key];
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

    /// 把球挂到窗口内容视图上，并明确压在网页层**之上**。
    /// 直接 `addSubview:` 只是"排在最后"，一旦容器后来又把 webview 加回顶层（窗口 resize、
    /// 进出全屏都会），球就被压在画面下面——存在、位置也对，就是看不见。指定相对 webview
    /// 的 NSWindowAbove 顺序，这个顺序就不会被后来的重排改掉。
    unsafe fn attach_orb(content: *mut NSView, orb: *mut NSView) {
        unsafe {
            let web = webview_of(content);
            if web.is_null() {
                let _: () = msg_send![content, addSubview: orb];
                return;
            }
            const NS_WINDOW_ABOVE: isize = 1;
            let _: () =
                msg_send![content, addSubview: orb, positioned: NS_WINDOW_ABOVE, relativeTo: web];
        }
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
        log(&format!(
            "sync x={x} y={y} size={size} open={open} content_h={height}"
        ));
        let radius = size / 2.0;
        let frame = NSRect::new(NSPoint::new(x, height - y - size), NSSize::new(size, size));
        let symbol = if open {
            "xmark"
        } else {
            "circle.grid.2x2.fill"
        };
        unsafe {
            let existing = find_orb(content);
            if existing.is_null() {
                if let Some(v) = build(frame, radius, symbol) {
                    let ptr = Retained::as_ptr(&v) as *mut NSView;
                    attach_orb(content, ptr);
                    let _: () = msg_send![ptr, setHidden: false];
                    drop(v);
                    log(&format!(
                        "sync: built orb frame=({}, {}, {}, {}) content_h={height}",
                        frame.origin.x, frame.origin.y, frame.size.width, frame.size.height
                    ));
                } else {
                    log("sync: build failed");
                }
                return;
            }
            let _: () = msg_send![existing, setFrame: frame];
            let _: () = msg_send![existing, setHidden: false];
            // 重新置顶：webview 在窗口 resize / 进出全屏 / 换标签时会被容器重新加回父视图，
            // 只要它被 addSubview 一次就压到球上面，球明明存在却一个像素都看不见（用户报的
            // 「球还是没有」）。每次 sync 都把球摘下来再加回去，代价只是一次兄弟视图重排。
            let _: () = msg_send![existing, removeFromSuperview];
            attach_orb(content, existing);
            update_symbol(existing, symbol);
            let actual: NSRect = msg_send![existing, frame];
            let hidden: bool = msg_send![existing, isHidden];
            log(&format!(
                "sync: place frame=({}, {}, {}, {}) actual=({}, {}) hidden={hidden} content_h={height}",
                frame.origin.x,
                frame.origin.y,
                frame.size.width,
                frame.size.height,
                actual.origin.x,
                actual.origin.y
            ));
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
            log(if v.is_null() {
                "hide: no orb"
            } else {
                "hide: orb hidden"
            });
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

    // ───── 矩形玻璃（工具栏浮条 / 弹层 / 沉浸工具条） ─────
    //
    // 和球是同一套材质、同一套退路，只是没有图标、没有拖动：
    // 容器按网页报来的位置 / 尺寸摆好，材质视图铺满容器并随容器缩放。

    /// 系统现在是不是深色外观。
    ///
    /// 走 NSApp 的 `effectiveAppearance`：AppKit 自己画材质时判断的就是这一份（系统外观 + 应用
    /// 级强制），比读 `AppleInterfaceStyle` 更贴近真正的渲染结果。
    unsafe fn app_dark() -> bool {
        unsafe {
            let Some(cls) = AnyClass::get(c"NSApplication") else {
                return true;
            };
            let app: *mut AnyObject = msg_send![cls, sharedApplication];
            if app.is_null() {
                return true;
            }
            let ap: *mut AnyObject = msg_send![app, effectiveAppearance];
            if ap.is_null() {
                return true;
            }
            let name: *mut AnyObject = msg_send![ap, name];
            if name.is_null() {
                return true;
            }
            // 深色的四种写法都认（含高对比度变体）；不整串转 Rust String，直接比，省一次分配
            for cand in [
                "NSAppearanceNameDarkAqua",
                "NSAppearanceNameAccessibilityHighContrastDarkAqua",
                "NSAppearanceNameVibrantDark",
            ] {
                let want = NSString::from_str(cand);
                let same: bool = msg_send![name, isEqualToString: &*want];
                if same {
                    return true;
                }
            }
            false
        }
    }

    /// 让一块玻璃跟着系统外观走：`appearance` 与材质两处都要改。
    ///
    /// - `appearance`：窗口是透明、无标题栏的，没有可继承的窗口外观时 AppKit 会退回默认参数，
    ///   浅色系统下就成了一块暗灰玻璃。显式给 aqua / darkAqua，玻璃与它内部的东西才按当前外观渲染；
    /// - 材质：`hudWindow` 天生是 HUD 那种深灰，浅色外观下继续用它只会更暗。深色保留 hudWindow，
    ///   浅色换成 popover（浅色那套半透明，和 HIG 里浅色功能层一致）。
    ///
    /// 每次 sync / content 都调一次：系统外观可以在运行中切换，材质需要跟着重算。
    unsafe fn apply_glass_appearance(view: *mut NSView, dark_override: Option<bool>) {
        unsafe {
            if view.is_null() {
                return;
            }
            // 网页报来的主题优先；没报（球、球给的位置）时退回系统外观
            let dark = dark_override.unwrap_or_else(|| app_dark());
            let Some(ap_cls) = AnyClass::get(c"NSAppearance") else {
                return;
            };
            let want = NSString::from_str(if dark {
                "NSAppearanceNameDarkAqua"
            } else {
                "NSAppearanceNameAqua"
            });
            let ap: *mut AnyObject = msg_send![ap_cls, appearanceNamed: &*want];
            if !ap.is_null() {
                let _: () = msg_send![view, setAppearance: ap];
            }
            let subviews: *mut AnyObject = msg_send![view, subviews];
            if subviews.is_null() {
                return;
            }
            let count: usize = msg_send![subviews, count];
            let ve_cls = AnyClass::get(c"NSVisualEffectView");
            for i in 0..count {
                let v: *mut NSView = msg_send![subviews, objectAtIndex: i];
                if v.is_null() {
                    continue;
                }
                if !ap.is_null() {
                    let _: () = msg_send![v, setAppearance: ap];
                }
                if let Some(vcls) = ve_cls {
                    let cls_ptr: *const AnyClass = vcls;
                    let is_ve: bool = msg_send![v, isKindOfClass: cls_ptr];
                    if is_ve {
                        // 11 = hudWindow（深色 HUD 玻璃）/ 6 = popover（浅色半透明）
                        let _: () = msg_send![v, setMaterial: if dark { 11isize } else { 6isize }];
                    }
                }
            }
        }
    }

    /// 建一块矩形材质（+1 引用，调用方 addSubview 之后 release）
    /// 建一块矩形玻璃。`blending` 是 NSVisualEffectView 退路的混合方式：
    /// - 0 = behindWindow：材质挂在 webview **之下**（网页在那块位置没铺不透明像素时用），
    ///   只能采样窗口之外的东西
    /// - 1 = withinWindow：材质挂在 webview **之上**（原生工具条），要模糊的是网页自己画在下面的
    ///   像素；behindWindow 在这个位置采样不到内容，材质会退化成一块死板的半透明灰
    unsafe fn build_rect(size: NSSize, radius: f64, blending: isize) -> Option<Retained<RectView>> {
        let mtm = MainThreadMarker::new()?;
        let frame = NSRect::new(NSPoint::new(0.0, 0.0), size);
        let this = mtm.alloc::<RectView>();
        let this = this.set_ivars(RectIvars {});
        let obj: Retained<RectView> = unsafe { msg_send![super(this), initWithFrame: frame] };
        let view = Retained::as_ptr(&obj) as *mut NSView;
        unsafe {
            let _: () = msg_send![view, setWantsLayer: true];
            // NSViewWidthSizable | NSViewHeightSizable：材质跟着容器一起拉伸，圆角不跟着变形
            let mask = 18usize;
            if let Some(cls) = AnyClass::get(c"NSGlassEffectView") {
                let g: *mut NSView = msg_send![cls, alloc];
                let g: *mut NSView = msg_send![g, initWithFrame: frame];
                let _: () = msg_send![g, setCornerRadius: radius];
                let _: () = msg_send![g, setStyle: 0isize]; // 0 = regular
                let _: () = msg_send![g, setAutoresizingMask: mask];
                let _: () = msg_send![view, addSubview: g];
                let _: () = msg_send![g, release];
            } else if let Some(cls) = AnyClass::get(c"NSVisualEffectView") {
                let v: *mut NSView = msg_send![cls, alloc];
                let v: *mut NSView = msg_send![v, initWithFrame: frame];
                // hudWindow / popover：按当前外观选，浅色不能还是 HUD 那块暗灰
                let _: () = msg_send![v, setMaterial: if app_dark() { 11isize } else { 6isize }];
                // 混合方式由调用方决定（见 build_rect 的 blending 参数）
                let _: () = msg_send![v, setBlendingMode: blending];
                let _: () = msg_send![v, setState: 1isize]; // active
                let _: () = msg_send![v, setWantsLayer: true];
                let _: () = msg_send![v, setAutoresizingMask: mask];
                let layer: *mut AnyObject = msg_send![v, layer];
                if !layer.is_null() {
                    let _: () = msg_send![layer, setCornerRadius: radius];
                    let _: () = msg_send![layer, setMasksToBounds: true];
                }
                let _: () = msg_send![view, addSubview: v];
                let _: () = msg_send![v, release];
            } else {
                return None;
            }
            // 建完立刻对齐当前外观（浅色系统里第一帧就是浅色玻璃，不会先闪一块暗灰）
            apply_glass_appearance(view, None);
        }
        Some(obj)
    }

    /// 按 identifier 找回自己的矩形视图（窗口重建、视图被移走时都靠它重新对上，不存裸指针）
    unsafe fn find_rect(content: *mut NSView, id: &str) -> *mut NSView {
        unsafe {
            let Some(cls) = AnyClass::get(RECT_CLASS) else {
                return std::ptr::null_mut();
            };
            let cls_ptr: *const AnyClass = cls;
            let subviews: *mut AnyObject = msg_send![content, subviews];
            if subviews.is_null() {
                return std::ptr::null_mut();
            }
            let want = NSString::from_str(id);
            let count: usize = msg_send![subviews, count];
            for i in 0..count {
                let v: *mut NSView = msg_send![subviews, objectAtIndex: i];
                if v.is_null() {
                    continue;
                }
                let mine: bool = msg_send![v, isKindOfClass: cls_ptr];
                if !mine {
                    continue;
                }
                let ident: *mut AnyObject = msg_send![v, identifier];
                if ident.is_null() {
                    continue;
                }
                let same: bool = msg_send![ident, isEqualToString: &*want];
                if same {
                    return v;
                }
            }
        }
        std::ptr::null_mut()
    }

    /// 改圆角：玻璃材质自带 cornerRadius，退路的 visual effect 只能靠 layer 裁
    unsafe fn set_rect_radius(view: *mut NSView, radius: f64) {
        unsafe {
            let subviews: *mut AnyObject = msg_send![view, subviews];
            if subviews.is_null() {
                return;
            }
            let count: usize = msg_send![subviews, count];
            let glass_cls = AnyClass::get(c"NSGlassEffectView");
            for i in 0..count {
                let v: *mut NSView = msg_send![subviews, objectAtIndex: i];
                if v.is_null() {
                    continue;
                }
                let mut done = false;
                if let Some(cls) = glass_cls {
                    let cls_ptr: *const AnyClass = cls;
                    let is_glass: bool = msg_send![v, isKindOfClass: cls_ptr];
                    if is_glass {
                        let _: () = msg_send![v, setCornerRadius: radius];
                        done = true;
                    }
                }
                if done {
                    continue;
                }
                let _: () = msg_send![v, setWantsLayer: true];
                let layer: *mut AnyObject = msg_send![v, layer];
                if !layer.is_null() {
                    let _: () = msg_send![layer, setCornerRadius: radius];
                    let _: () = msg_send![layer, setMasksToBounds: true];
                }
            }
        }
    }

    /// 网页算好位置后同步过来（x/y 是窗口内左上角的 CSS px，等于 pt）
    pub fn rect_sync(
        app: &AppHandle,
        window_label: Option<&str>,
        id: &str,
        x: f64,
        y: f64,
        width: f64,
        height: f64,
        radius: f64,
    ) -> Result<(), String> {
        let label = window_label.unwrap_or(crate::CONSOLE);
        let (_ns, content, win_h) = content_view_of(app, label);
        if content.is_null() {
            return Err(format!("窗口 {label} 没有 contentView"));
        }
        if width < 1.0 || height < 1.0 {
            return Ok(());
        }
        // 网页是左上角原点，AppKit 是左下角原点；换算基准取网页层自己的 frame（见 web_base）
        let (bx, bt) = web_base(content, win_h);
        let frame = NSRect::new(
            NSPoint::new(bx + x, bt - y - height),
            NSSize::new(width, height),
        );
        unsafe {
            let mut v = find_rect(content, id);
            if v.is_null() {
                let built = build_rect(NSSize::new(width, height), radius, 0)
                    .ok_or_else(|| "系统没有可用的玻璃材质类".to_string())?;
                let ptr = Retained::as_ptr(&built) as *mut NSView;
                let ident = NSString::from_str(id);
                let _: () = msg_send![ptr, setIdentifier: &*ident];
                // 只在「第一次建出来」时挂进视图树，而且挂在 webview 之下（见 attach_below_webview）。
                // 之后每帧的 rect_sync 都会先 find_rect 找回来，走下面的 else 分支，只改 frame / 圆角：
                // 重复 addSubview 会把视图在兄弟里的顺序打乱（甚至跑到 webview 上面去），所以不重复挂。
                attach_below_webview(content, ptr);
                drop(built);
                v = find_rect(content, id);
                if v.is_null() {
                    return Err("玻璃视图没挂上".to_string());
                }
            } else {
                // 已经在树上：只更新圆角与下面的 frame，不重建、不重挂
                set_rect_radius(v, radius);
            }
            let _: () = msg_send![v, setFrame: frame];
            let _: () = msg_send![v, setHidden: false];
            // 标签栏这块也要跟外观（浅色下不能还是暗灰玻璃）
            apply_glass_appearance(v, None);
        }
        Ok(())
    }

    /// 在整棵子树里按 identifier + 类名找视图（find_view 只看一层，这里往下翻几层兜底）
    unsafe fn find_anywhere(
        root: *mut NSView,
        identifier: &str,
        cls: *const AnyClass,
        depth: usize,
    ) -> *mut NSView {
        unsafe {
            if root.is_null() || depth == 0 {
                return std::ptr::null_mut();
            }
            let subs: *mut AnyObject = msg_send![root, subviews];
            if subs.is_null() {
                return std::ptr::null_mut();
            }
            let count: usize = msg_send![subs, count];
            let want = NSString::from_str(identifier);
            for i in 0..count {
                let v: *mut NSView = msg_send![subs, objectAtIndex: i];
                if v.is_null() {
                    continue;
                }
                let mine: bool = msg_send![v, isKindOfClass: cls];
                if mine {
                    let ident: *mut AnyObject = msg_send![v, identifier];
                    if !ident.is_null() {
                        let same: bool = msg_send![ident, isEqualToString: &*want];
                        if same {
                            return v;
                        }
                    }
                }
                let deeper = find_anywhere(v, identifier, cls, depth - 1);
                if !deeper.is_null() {
                    return deeper;
                }
            }
            std::ptr::null_mut()
        }
    }

    /// 藏起来（destroy = 从视图树里摘掉，下次同步再建）
    pub fn rect_hide(app: &AppHandle, window_label: Option<&str>, id: &str, destroy: bool) {
        let label = window_label.unwrap_or(crate::CONSOLE);
        let (_ns, content, _h) = content_view_of(app, label);
        if content.is_null() {
            return;
        }
        unsafe {
            let v = find_rect(content, id);
            if v.is_null() {
                return;
            }
            if destroy {
                let _: () = msg_send![v, removeFromSuperview];
            } else {
                let _: () = msg_send![v, setHidden: true];
            }
        }
    }

    // ───── 原生工具条（玻璃 + 原生内容） ─────
    //
    // 为什么这一层的内容也要原生画：系统材质只有盖在 webview **之上**才看得见（webview 自己
    // 不画背景，材质才透得出来），可一旦盖上去，系统玻璃会对背景做透镜与模糊，网页画在下面的
    // 按钮文字 / 图标就一起被糊掉。所以工具条这一层改成「材质在上 + 内容原生画」：
    //
    // ```text
    // NSWindow（transparent）→ WKWebView（内容区实色 / 远程画面）
    //                        → 矩形材质（RectView，本轮从 webview 之下改到 webview 之上）
    //                        → 工具条内容视图（BarView，压在材质之上，用 AppKit 画图标与文字）
    // ```
    //
    // 网页那边只留一块同样大小的透明占位（`.toolbar.native` / `.popout-bar.native` →
    // opacity 0 + pointer-events none）：布局照旧、尺寸照旧上报，点击与悬浮由内容视图接住，
    // 点完通过 `airhand-native-bar` 事件回传前端，前端调原来那个业务函数（业务逻辑一行没改）。
    //
    // 样式数字一律不在这里写死：字号 / 字重 / 颜色 / 圆角 / 内距 / 间距 / 图标尺寸全部由前端
    // 从 getComputedStyle 读出来一起报过来（见 client/src/lib/nativeBar.ts），这里只负责画。
    // CSS 改了样式，原生层跟着变，不会出现两套对不上的数字。

    /// 原生工具条总开关（回退开关）：关掉之后前端按网页实色画，行为与改造前一致。
    /// 与 `client/src/lib/nativeBar.ts` 的 `NATIVE_BARS` 成对，两边都置 false 才是真回退。
    /// 只管会话浮条、沉浸工具条、弹出窗口顶栏三条；标题栏那颗原生按钮看 `NATIVE_TITLE_BUTTONS`。
    pub const NATIVE_BARS: bool = false;

    /// 标题栏原生按钮开关（多屏总览 / 收起 / 设置 / 新建标签）：与工具条开关拆开，
    /// 工具条回退网页后这排按钮仍走原生玻璃。与 `client/src/lib/nativeTitleButtons.ts` 的
    /// `NATIVE_TITLE_BUTTONS` 成对。
    pub const NATIVE_TITLE_BUTTONS: bool = true;

    /// 工具条内容视图的类名（材质视图复用 RECT_CLASS，两者并排挂在 webview 之上）
    const BAR_CLASS: &CStr = c"AirhandNativeBar";

    /// 点击槽：一个可点控件在工具条里的矩形，悬浮 / 按下 / 点击都按它判定
    #[derive(serde::Deserialize, Clone, Default)]
    #[serde(rename_all = "camelCase")]
    pub struct BarSlot {
        /// 回传给前端的动作名（前端据此调既有的业务函数）
        #[serde(default)]
        pub k: String,
        #[serde(default)]
        pub x: f64,
        #[serde(default)]
        pub y: f64,
        #[serde(default)]
        pub w: f64,
        #[serde(default)]
        pub h: f64,
        /// 悬浮时的底色（网页里是 :hover 的 background，前端从同一份 CSS 变量算出来）
        #[serde(default)]
        pub hover: Option<[f64; 4]>,
        /// 悬浮时的文字 / 图标色（网页里是 :hover 的 color）
        #[serde(default)]
        pub hover_text: Option<[f64; 4]>,
        /// 抓手：按下去不发点击，由系统发起一次窗口拖动（隐藏状态栏时窗口上唯一的拖动入口）
        #[serde(default)]
        pub drag: bool,
    }

    /// 绘制项：网页把工具条拆成「盒子 / 图标 / 文字」三种最小单元报过来，按顺序画
    #[derive(serde::Deserialize, Clone, Default)]
    #[serde(rename_all = "camelCase")]
    pub struct BarItem {
        /// box | sym | txt
        #[serde(default)]
        pub t: String,
        #[serde(default)]
        pub x: f64,
        #[serde(default)]
        pub y: f64,
        #[serde(default)]
        pub w: f64,
        #[serde(default)]
        pub h: f64,
        /// 盒子的圆角
        #[serde(default)]
        pub r: f64,
        /// 盒子的底色 r,g,b,a（0..255 + 0..1）
        #[serde(default)]
        pub fill: Option<[f64; 4]>,
        /// 盒子的描边 r,g,b,a,线宽
        #[serde(default)]
        pub stroke: Option<[f64; 5]>,
        /// SF Symbol 名（t = sym）
        #[serde(default)]
        pub k: Option<String>,
        /// 文字（t = txt）
        #[serde(default)]
        pub s: Option<String>,
        /// 字号（CSS px）
        #[serde(default)]
        pub size: Option<f64>,
        /// CSS 字重（100..900）
        #[serde(default)]
        pub weight: Option<f64>,
        #[serde(default)]
        pub color: Option<[f64; 4]>,
        /// 0 左 / 1 中 / 2 右
        #[serde(default)]
        pub align: Option<i64>,
        /// 归属的点击槽序号，-1 表示不参与悬浮
        #[serde(default)]
        pub slot: i64,
        /// 图标自身的旋转角（度）：收纳箭头的 rotate(90deg) 就靠它
        #[serde(default)]
        pub rot: f64,
    }

    /// 调试用：仅当 /tmp/airhand-bar.debug 存在时，把工具条槽位与点击回传写到日志，
    /// 供端到端点击验证脚本按真实几何定位按钮。生产环境没有这个文件，不会写任何东西。
    pub fn bar_debug_log(line: &str) {
        use std::io::Write;
        if !std::path::Path::new("/tmp/airhand-bar.debug").exists() {
            return;
        }
        if let Ok(mut f) = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open("/tmp/airhand-bar.log")
        {
            let _ = writeln!(f, "{line}");
        }
    }

    #[derive(serde::Deserialize, Clone, Default)]
    pub struct BarData {
        #[serde(default)]
        pub items: Vec<BarItem>,
        #[serde(default)]
        pub slots: Vec<BarSlot>,
        /// 网页侧的深浅色（`data-theme`）判定结果。系统外观和网页主题可以不一致（用户手动锁了
        /// 浅色而系统是深色），材质必须跟网页走，否则会出现深玻璃配深字。
        #[serde(default)]
        pub dark: Option<bool>,
    }

    /// 一条工具条的运行时状态。挂在 thread_local 里（objc 视图只存得下裸指针，状态放外面
    /// 更好改），key 是视图指针：一条工具条一个视图，不会串。
    struct BarState {
        label: String,
        id: String,
        data: BarData,
        hover: i64,
        pressed: i64,
        tracked: bool,
    }

    thread_local! {
        static BARS: std::cell::RefCell<std::collections::HashMap<usize, BarState>> =
            std::cell::RefCell::new(std::collections::HashMap::new());
    }

    fn bar_state<R>(key: usize, f: impl FnOnce(&mut BarState) -> R) -> Option<R> {
        BARS.with(|m| m.borrow_mut().get_mut(&key).map(f))
    }

    struct BarIvars {}

    define_class!(
        #[unsafe(super(NSView))]
        #[name = "AirhandNativeBar"]
        #[thread_kind = MainThreadOnly]
        #[ivars = BarIvars]
        struct BarView;

        impl BarView {
            /// 翻转坐标系：绘制坐标和网页一致（左上角原点），DOM 报来的几何可以直接用
            #[unsafe(method(isFlipped))]
            fn is_flipped(&self) -> bool {
                true
            }

            /// 窗口不是 key 的时候，第一下点击也要直接落到按钮上。
            /// NSView 默认返回 NO：系统会把这一下只当作「激活窗口」，事件根本不派发给视图，
            /// 表现出来就是「从别的 app 切回来，第一下点工具条永远没反应，得点第二次」。
            #[unsafe(method(acceptsFirstMouse:))]
            fn accepts_first_mouse(&self, _event: &NSEvent) -> bool {
                true
            }

            #[unsafe(method(drawRect:))]
            fn draw_rect(&self, _dirty: NSRect) {
                let key = self as *const Self as usize;
                let (data, hover, pressed) = match bar_state(key, |s| {
                    (s.data.clone(), s.hover, s.pressed)
                }) {
                    Some(v) => v,
                    None => return,
                };
                if data.items.is_empty() {
                    return;
                }
                let this = self as *const Self as *mut AnyObject;
                unsafe { paint_bar(this, &data, hover, pressed) }
            }

            /// 悬浮 / 按下要跟手：加一次跟踪区（InVisibleRect 会自己贴合 bounds 变化）
            #[unsafe(method(updateTrackingAreas))]
            fn update_tracking_areas(&self) {
                let key = self as *const Self as usize;
                if bar_state(key, |s| s.tracked).unwrap_or(true) {
                    return;
                }
                let this = self as *const Self as *mut NSView;
                unsafe {
                    let Some(cls) = AnyClass::get(c"NSTrackingArea") else {
                        return;
                    };
                    let area: *mut AnyObject = msg_send![cls, alloc];
                    if area.is_null() {
                        return;
                    }
                    let b: NSRect = msg_send![this, bounds];
                    // MouseEnteredAndExited(1) | MouseMoved(2) | ActiveInKeyWindow(0x20) | InVisibleRect(0x200)
                    let opts: usize = 0x1 | 0x2 | 0x20 | 0x200;
                    let area: *mut AnyObject = msg_send![
                        area,
                        initWithRect: b,
                        options: opts,
                        owner: this,
                        userInfo: std::ptr::null::<AnyObject>()
                    ];
                    if area.is_null() {
                        return;
                    }
                    let _: () = msg_send![this, addTrackingArea: area];
                    let _: () = msg_send![area, release];
                }
                bar_state(key, |s| s.tracked = true);
            }

            #[unsafe(method(mouseDown:))]
            fn mouse_down(&self, event: &NSEvent) {
                let key = self as *const Self as usize;
                let slot = self.slot_under(event);
                let drag = bar_state(key, |s| {
                    s.data.slots.get(slot.max(0) as usize).map(|sl| sl.drag).unwrap_or(false)
                })
                .unwrap_or(false);
                if drag {
                    // 抓手：网页那颗按钮已经让位（pointer-events: none），拖动只能由原生发起
                    let win: *mut NSWindow = unsafe { msg_send![self, window] };
                    if !win.is_null() {
                        unsafe {
                            let _: () = msg_send![win, performWindowDragWithEvent: event];
                        }
                    }
                    return;
                }
                bar_state(key, |s| {
                    s.pressed = slot;
                    s.hover = slot;
                });
                unsafe { redraw(self as *const Self as *mut NSView) };
            }

            #[unsafe(method(mouseDragged:))]
            fn mouse_dragged(&self, event: &NSEvent) {
                let key = self as *const Self as usize;
                let slot = self.slot_under(event);
                // 按下去之后滑出这个控件：按下态取消（和网页按钮一致）
                let mut changed = false;
                bar_state(key, |s| {
                    if s.pressed >= 0 && s.pressed != slot {
                        s.pressed = -1;
                        changed = true;
                    }
                    if s.hover != slot {
                        s.hover = slot;
                        changed = true;
                    }
                });
                if changed {
                    unsafe { redraw(self as *const Self as *mut NSView) };
                }
            }

            #[unsafe(method(mouseUp:))]
            fn mouse_up(&self, event: &NSEvent) {
                let key = self as *const Self as usize;
                let slot = self.slot_under(event);
                let mut action = String::new();
                let mut label = String::new();
                let mut id = String::new();
                bar_state(key, |s| {
                    if slot >= 0 && slot == s.pressed {
                        if let Some(sl) = s.data.slots.get(slot as usize) {
                            action = sl.k.clone();
                        }
                        label = s.label.clone();
                        id = s.id.clone();
                    }
                    s.pressed = -1;
                    s.hover = slot;
                });
                unsafe { redraw(self as *const Self as *mut NSView) };
                if action.is_empty() {
                    return;
                }
                unsafe { emit_click(&label, &id, &action) };
            }

            #[unsafe(method(mouseMoved:))]
            fn mouse_moved(&self, event: &NSEvent) {
                let key = self as *const Self as usize;
                let slot = self.slot_under(event);
                let mut changed = false;
                bar_state(key, |s| {
                    if s.hover != slot {
                        s.hover = slot;
                        changed = true;
                    }
                });
                if changed {
                    unsafe { redraw(self as *const Self as *mut NSView) };
                }
            }

            #[unsafe(method(mouseExited:))]
            fn mouse_exited(&self, _event: &NSEvent) {
                let key = self as *const Self as usize;
                let mut changed = false;
                bar_state(key, |s| {
                    if s.hover != -1 {
                        s.hover = -1;
                        changed = true;
                    }
                });
                if changed {
                    unsafe { redraw(self as *const Self as *mut NSView) };
                }
            }
        }
    );

    impl BarView {
        /// 事件落在哪个点击槽里（视图坐标已经是左上角原点，和 DOM 报来的坐标同一套）
        fn slot_under(&self, event: &NSEvent) -> i64 {
            let this = self as *const Self as *mut NSView;
            let p: NSPoint = unsafe {
                msg_send![this, convertPoint: event.locationInWindow(), fromView: std::ptr::null::<NSView>()]
            };
            let key = self as *const Self as usize;
            let hit = bar_state(key, |s| (slot_at(&s.data, p), s.data.slots.len()));
            {
                let fr: NSRect = unsafe { msg_send![this, frame] };
                let bo: NSRect = unsafe { msg_send![this, bounds] };
                let wl = unsafe { event.locationInWindow() };
                bar_debug_log(&format!(
                    "HIT ptr={:p} frame=({:.1},{:.1},{:.1},{:.1}) bounds=({:.1},{:.1},{:.1},{:.1}) p=({:.1},{:.1}) win=({:.1},{:.1}) hit={}",
                    this,
                    fr.origin.x,
                    fr.origin.y,
                    fr.size.width,
                    fr.size.height,
                    bo.origin.x,
                    bo.origin.y,
                    bo.size.width,
                    bo.size.height,
                    p.x,
                    p.y,
                    wl.x,
                    wl.y,
                    hit.map(|(i, _)| i).unwrap_or(-1)
                ));
            }
            hit.map(|(i, _)| i).unwrap_or(-1)
        }
    }

    unsafe fn redraw(view: *mut NSView) {
        unsafe {
            let _: () = msg_send![view, setNeedsDisplay: true];
        }
    }

    /// 落在哪个点击槽里（先到先得，槽之间不重叠）
    fn slot_at(data: &BarData, p: NSPoint) -> i64 {
        for (i, s) in data.slots.iter().enumerate() {
            if p.x >= s.x && p.x <= s.x + s.w && p.y >= s.y && p.y <= s.y + s.h {
                return i as i64;
            }
        }
        -1
    }

    /// 点击回传前端：action 是槽的名字，前端按名字调既有的业务函数
    unsafe fn emit_click(label: &str, id: &str, action: &str) {
        use tauri::Emitter;
        #[derive(serde::Serialize, Clone)]
        struct Click {
            id: String,
            action: String,
        }
        let Some(app) = APP.get() else {
            return;
        };
        bar_debug_log(&format!("CLICK label={label} id={id} action={action}"));
        let _ = app.emit_to(
            label,
            "airhand-native-bar",
            Click {
                id: id.to_string(),
                action: action.to_string(),
            },
        );
    }

    unsafe fn ns_color(c: [f64; 4]) -> *mut AnyObject {
        let Some(cls) = AnyClass::get(c"NSColor") else {
            return std::ptr::null_mut();
        };
        unsafe {
            msg_send![
                cls,
                colorWithSRGBRed: c[0] / 255.0,
                green: c[1] / 255.0,
                blue: c[2] / 255.0,
                alpha: c[3]
            ]
        }
    }

    /// CSS 字重 → NSFontWeight（Regular 0 / Medium .23 / Semibold .3 / Bold .4）
    fn font_weight(css: f64) -> f64 {
        if css >= 700.0 {
            0.4
        } else if css >= 600.0 {
            0.3
        } else if css >= 500.0 {
            0.23
        } else {
            0.0
        }
    }

    unsafe fn ns_font(size: f64, css_weight: f64) -> *mut AnyObject {
        let Some(cls) = AnyClass::get(c"NSFont") else {
            return std::ptr::null_mut();
        };
        unsafe { msg_send![cls, systemFontOfSize: size, weight: font_weight(css_weight)] }
    }

    /// 状态胶囊里那段文字（返回 +1，调用方 release）。
    ///
    /// 字号固定 12pt：网页那边量胶囊宽度用的就是 `border-box` 里的 12px 文字，
    /// 两边同一档，原生才不会因为字更宽把文字截成「在线…」。
    unsafe fn attributed_title(text: &str, color: Option<[f64; 4]>) -> *mut AnyObject {
        unsafe {
            let Some(attr_cls) = AnyClass::get(c"NSAttributedString") else {
                return std::ptr::null_mut();
            };
            let Some(dict_cls) = AnyClass::get(c"NSMutableDictionary") else {
                return std::ptr::null_mut();
            };
            let font = ns_font(12.0, 400.0);
            if font.is_null() {
                return std::ptr::null_mut();
            }
            let mut fg: *mut AnyObject = match color {
                Some(c) => ns_color(c),
                None => std::ptr::null_mut(),
            };
            if fg.is_null()
                && let Some(cls) = AnyClass::get(c"NSColor")
            {
                fg = msg_send![cls, secondaryLabelColor];
            }
            let attrs: *mut AnyObject = msg_send![dict_cls, dictionaryWithCapacity: 2usize];
            let k_font = NSString::from_str("NSFont");
            let k_color = NSString::from_str("NSColor");
            let _: () = msg_send![attrs, setObject: font, forKey: &*k_font];
            if !fg.is_null() {
                let _: () = msg_send![attrs, setObject: fg, forKey: &*k_color];
            }
            let ns_text = NSString::from_str(text);
            let attr: *mut AnyObject = msg_send![attr_cls, alloc];
            msg_send![attr, initWithString: &*ns_text, attributes: attrs]
        }
    }

    /// 画一个圆角盒子（底色 / 描边都按网页给的值）
    unsafe fn draw_box(
        rect: NSRect,
        radius: f64,
        fill: Option<[f64; 4]>,
        stroke: Option<[f64; 5]>,
    ) {
        if fill.is_none() && stroke.is_none() {
            return;
        }
        let Some(cls) = AnyClass::get(c"NSBezierPath") else {
            return;
        };
        unsafe {
            let path: *mut AnyObject = msg_send![
                cls,
                bezierPathWithRoundedRect: rect,
                xRadius: radius,
                yRadius: radius
            ];
            if path.is_null() {
                return;
            }
            if let Some(f) = fill {
                if f[3] > 0.0 {
                    let color = ns_color(f);
                    if !color.is_null() {
                        let _: () = msg_send![color, setFill];
                        let _: () = msg_send![path, fill];
                    }
                }
            }
            if let Some(s) = stroke {
                if s[3] > 0.0 && s[4] > 0.0 {
                    let color = ns_color([s[0], s[1], s[2], s[3]]);
                    if !color.is_null() {
                        let _: () = msg_send![path, setLineWidth: s[4]];
                        let _: () = msg_send![color, setStroke];
                        let _: () = msg_send![path, stroke];
                    }
                }
            }
        }
    }

    /// 图标色的可读性下限（0.4.13，0.4.17 起只作护栏）。
    ///
    /// 工具条整条由原生画，图标走 `tinted_symbol`。0.4.13 时那里叠的是 hierarchical 着色，
    /// SF Symbol 会把次要层压到约 50% 不透明度：网页报上来的要是次级文字色（深色外观
    /// `--text-2` #a2a19c 压 `--pop` #262626），主层 5.5:1、次要层只剩 2.8:1，整颗图标看着
    /// 发灰发暗——用户反馈的「按钮太暗、看不清」。0.4.17 起 `tinted_symbol` 改走 palette
    /// 平涂（所有层同一个颜色，见那里的注释），压暗的来源没有了；这里保留成护栏：网页之后
    /// 再把图标色报成很低对比的一档时，仍然单向推到够亮 / 够深（深色外观最暗通道 >= 235/255、
    /// 浅色外观最亮通道 <= 24/255），不会白底白字。
    /// 只往「更清楚」的方向推，绝不把已经够清楚的色压暗。
    fn icon_contrast_floor(c: [f64; 4], dark: bool) -> [f64; 4] {
        let (r, g, b) = (
            c[0].clamp(0.0, 255.0),
            c[1].clamp(0.0, 255.0),
            c[2].clamp(0.0, 255.0),
        );
        let a = c[3];
        // 带色相的颜色（开启态的金色 --accent、危险操作的 --danger）原样返回：把它推到近白 / 近黑
        // 等于把「这个按钮开着」这件事抹掉——0.4.13 的开启态就靠图标自己换色表达（见 styles.css 的
        // .tb-btn.on svg），色相是唯一的信息载体，不能为了对比度牺牲掉。这类色的原生对比度本就
        // 够（深色外观 #cbb896 压 #262626 约 8:1），不需要再兜底。
        let chroma = r.max(g).max(b) - r.min(g).min(b);
        if chroma >= 24.0 {
            return [r, g, b, a];
        }
        if dark {
            const FLOOR: f64 = 235.0;
            let m = r.min(g).min(b);
            if m >= FLOOR {
                return [r, g, b, a];
            }
            let t = (FLOOR - m) / (255.0 - m).max(1.0);
            return [
                r + (255.0 - r) * t,
                g + (255.0 - g) * t,
                b + (255.0 - b) * t,
                a,
            ];
        }
        const CEIL: f64 = 24.0;
        let m = r.max(g).max(b);
        if m <= CEIL {
            return [r, g, b, a];
        }
        let t = (m - CEIL) / m.max(1.0);
        [r * (1.0 - t), g * (1.0 - t), b * (1.0 - t), a]
    }

    /// SF Symbol + 按网页的文字色平涂（palette 渲染，所有层同一个颜色）
    unsafe fn tinted_symbol(name: &str, size: f64, color: *mut AnyObject) -> *mut AnyObject {
        unsafe {
            let Some(img_cls) = AnyClass::get(c"NSImage") else {
                return std::ptr::null_mut();
            };
            let Some(cfg_cls) = AnyClass::get(c"NSImageSymbolConfiguration") else {
                return std::ptr::null_mut();
            };
            let ns_name = NSString::from_str(name);
            let img: *mut AnyObject = msg_send![
                img_cls,
                imageWithSystemSymbolName: &*ns_name,
                accessibilityDescription: std::ptr::null::<NSString>()
            ];
            if img.is_null() {
                return std::ptr::null_mut();
            }
            let base: *mut AnyObject =
                msg_send![cfg_cls, configurationWithPointSize: size, weight: 0.0f64];
            // 只给「层次色」（configurationWithHierarchicalColor）时系统按 hierarchical 渲染：
            // 多层的 SF Symbol 把次要层压到约 50% 不透明度。电视框 + 框里那颗星、窗口 + 里面那条
            // 这类图标就变成「边框暗、内部元素亮」，跟单层图标（一顺色）摆在一排上亮度对不齐——
            // 用户反馈的「有的图标边框与内部元素亮度不一样」就是这个。
            // 改走 palette 渲染、只给一个颜色：所有层同一个色画，整颗图标一个亮度，和网页 SVG
            // 单色描边的观感一致（0.4.17）。
            let arr_cls = AnyClass::get(c"NSArray");
            let mut tint: *mut AnyObject = std::ptr::null_mut();
            if let Some(arr_cls) = arr_cls {
                let colors: [*mut AnyObject; 1] = [color];
                let arr: *mut AnyObject = msg_send![
                    arr_cls,
                    arrayWithObjects: colors.as_ptr(),
                    count: 1usize
                ];
                if !arr.is_null() {
                    tint = msg_send![cfg_cls, configurationWithPaletteColors: arr];
                }
            }
            // 注意：configurationByApplyingConfiguration: 的接收者是**配置对象**、返回值也是配置对象，
            // 必须最后再经 imageWithSymbolConfiguration: 才算拿到图。0.4.17 首版在这里提前 return，
            // 把 NSImageSymbolConfiguration 当成 NSImage 交出去，调用方一句 [img size] 就
            // unrecognized selector → 未捕获的 ObjC 异常穿进 Rust 帧 → SIGABRT（连远程设备即崩）。
            let mut cfg: *mut AnyObject = base;
            if !cfg.is_null() && !tint.is_null() {
                cfg = msg_send![cfg, configurationByApplyingConfiguration: tint];
            }
            if cfg.is_null() {
                return img;
            }
            msg_send![img, imageWithSymbolConfiguration: cfg]
        }
    }

    /// 画一个图标：按盒子中心摆，不拉伸（盒子的边长就是网页里 svg 的 width/height）
    unsafe fn draw_symbol(rect: NSRect, name: &str, color: *mut AnyObject, rot: f64) {
        unsafe {
            let size = rect.size.height.min(rect.size.width);
            if size < 1.0 {
                return;
            }
            let img = tinted_symbol(name, size, color);
            if img.is_null() {
                return;
            }
            let natural: NSSize = msg_send![img, size];
            let w = if natural.width > 0.0 {
                natural.width
            } else {
                size
            };
            let h = if natural.height > 0.0 {
                natural.height
            } else {
                size
            };
            let r = NSRect::new(
                NSPoint::new(
                    rect.origin.x + (rect.size.width - w) / 2.0,
                    rect.origin.y + (rect.size.height - h) / 2.0,
                ),
                NSSize::new(w, h),
            );
            if rot.abs() < 0.5 {
                let _: () = msg_send![img, drawInRect: r];
                return;
            }
            // 网页里靠 CSS transform 转的图标（比如「更多」那个箭头），这里绕自身中心转同样的角度
            let cx = rect.origin.x + rect.size.width / 2.0;
            let cy = rect.origin.y + rect.size.height / 2.0;
            let Some(ctx_cls) = AnyClass::get(c"NSGraphicsContext") else {
                let _: () = msg_send![img, drawInRect: r];
                return;
            };
            let ctx: *mut AnyObject = msg_send![ctx_cls, currentContext];
            if ctx.is_null() {
                let _: () = msg_send![img, drawInRect: r];
                return;
            }
            let _: () = msg_send![ctx, saveGraphicsState];
            let tf: *mut AnyObject = match AnyClass::get(c"NSAffineTransform") {
                Some(cls) => msg_send![cls, transform],
                None => std::ptr::null_mut(),
            };
            if !tf.is_null() {
                let _: () = msg_send![tf, translateXBy: cx, yBy: cy];
                let _: () = msg_send![tf, rotateByDegrees: rot];
                let _: () = msg_send![tf, translateXBy: -cx, yBy: -cy];
                let _: () = msg_send![tf, concat];
            }
            let _: () = msg_send![img, drawInRect: r];
            let _: () = msg_send![ctx, restoreGraphicsState];
        }
    }

    /// 画一段单行文字：字体 / 字号 / 颜色 / 对齐都按网页给的值，超出宽度尾部省略
    unsafe fn draw_text(
        rect: NSRect,
        text: &str,
        size: f64,
        weight: f64,
        color: *mut AnyObject,
        align: i64,
    ) {
        if text.is_empty() || size <= 0.0 || color.is_null() {
            return;
        }
        unsafe {
            let Some(attr_cls) = AnyClass::get(c"NSAttributedString") else {
                return;
            };
            let Some(dict_cls) = AnyClass::get(c"NSMutableDictionary") else {
                return;
            };
            let Some(para_cls) = AnyClass::get(c"NSMutableParagraphStyle") else {
                return;
            };
            let font = ns_font(size, weight);
            let para: *mut AnyObject = msg_send![para_cls, new];
            if para.is_null() {
                return;
            }
            let _: () = msg_send![para, setLineBreakMode: 4isize]; // TruncatingTail
            let _: () = msg_send![para, setAlignment: align];
            let attrs: *mut AnyObject = msg_send![dict_cls, dictionaryWithCapacity: 3usize];
            // 属性名就是 AppKit 的公开常量值（NSFontAttributeName = @"NSFont" 等）
            let k_font = NSString::from_str("NSFont");
            let k_color = NSString::from_str("NSColor");
            let k_para = NSString::from_str("NSParagraphStyle");
            if !font.is_null() {
                let _: () = msg_send![attrs, setObject: font, forKey: &*k_font];
            }
            let _: () = msg_send![attrs, setObject: color, forKey: &*k_color];
            let _: () = msg_send![attrs, setObject: para, forKey: &*k_para];
            let ns_text = NSString::from_str(text);
            let attr: *mut AnyObject = msg_send![attr_cls, alloc];
            let attr: *mut AnyObject =
                msg_send![attr, initWithString: &*ns_text, attributes: attrs];
            if !attr.is_null() {
                let _: () = msg_send![attr, drawInRect: rect];
                let _: () = msg_send![attr, release];
            }
            let _: () = msg_send![para, release];
        }
    }

    /// 把一帧内容画出来：顺序 = 网页的 DOM 顺序（后画的压在先画的上面）。
    /// 悬浮 / 按下：属于该槽的盒子换底色、图标与文字换前景色；按下比悬浮再深一档。
    unsafe fn paint_bar(view: *mut AnyObject, data: &BarData, hover: i64, pressed: i64) {
        unsafe {
            let _ = view;
            for item in &data.items {
                let rect = NSRect::new(NSPoint::new(item.x, item.y), NSSize::new(item.w, item.h));
                if rect.size.width < 0.5 || rect.size.height < 0.5 {
                    continue;
                }
                // 这一项属于哪个槽：决定要不要跟随悬浮 / 按下变色
                let slot = if item.slot >= 0 {
                    data.slots.get(item.slot as usize)
                } else {
                    None
                };
                let hot =
                    item.slot >= 0 && (item.slot == pressed || (pressed < 0 && item.slot == hover));
                match item.t.as_str() {
                    "box" => {
                        let mut fill = item.fill;
                        if hot {
                            if let Some(h) = slot.and_then(|s| s.hover) {
                                // 按下态网页里没有单独规则，取悬浮色加深（alpha 放大一档）
                                fill = Some(if item.slot == pressed {
                                    [h[0], h[1], h[2], (h[3] * 1.8).min(1.0)]
                                } else {
                                    h
                                });
                            }
                        }
                        draw_box(rect, item.r, fill, item.stroke);
                    }
                    "sym" => {
                        let Some(name) = item.k.as_deref() else {
                            continue;
                        };
                        if name.is_empty() {
                            continue;
                        }
                        // 前端没报颜色时按外观兜底：浅色外观下写死白 = 白底白字，看不清
                        // 图标色一律用网页报上来的计算色（`.tb-btn svg` 那一档，开启态是橙色高亮），
                        // 悬浮 / 按下不再覆盖：网页侧 hover 也不改图标色（见 styles.css 的注释），
                        // 这里跟着改会把开启态的橙色抹成白 —— 「点上去高亮就没了」。
                        let color = item.color.unwrap_or(if app_dark() {
                            [241.0, 240.0, 237.0, 1.0]
                        } else {
                            [27.0, 27.0, 30.0, 1.0]
                        });
                        // 图标一律过一遍可读性下限（见 icon_contrast_floor）：网页报一档很暗的
                        // 图标色进来时，压到玻璃上仍要看得清（平涂之后所有层一个亮度，见 tinted_symbol）
                        // 静息态把图标亮度压 20%（alpha 0.8），鼠标移上来 / 按下回到全亮：工具条上
                        // 一排图标、又没有常驻底色，靠这点亮度差就能看出指针正指着哪一颗。
                        // 必须由原生算：原生上屏时网页层 pointer-events 已关掉，网页的 :hover 永远
                        // 不命中，报上来的颜色只有静息那一档，没法自己分出两态（见 styles.css 同名注释）。
                        let mut ink = icon_contrast_floor(color, app_dark());
                        if !hot {
                            ink[3] *= 0.8;
                        }
                        let c = ns_color(ink);
                        if !c.is_null() {
                            draw_symbol(rect, name, c, item.rot);
                        }
                    }
                    "txt" => {
                        let Some(text) = item.s.as_deref() else {
                            continue;
                        };
                        // 前端没报颜色时按外观兜底：浅色外观下写死白 = 白底白字，看不清
                        let mut color = item.color.unwrap_or(if app_dark() {
                            [241.0, 240.0, 237.0, 1.0]
                        } else {
                            [27.0, 27.0, 30.0, 1.0]
                        });
                        if hot {
                            if let Some(t) = slot.and_then(|s| s.hover_text) {
                                color = t;
                            }
                        }
                        let c = ns_color(color);
                        if c.is_null() {
                            continue;
                        }
                        draw_text(
                            rect,
                            text,
                            item.size.unwrap_or(13.0),
                            item.weight.unwrap_or(400.0),
                            c,
                            item.align.unwrap_or(0),
                        );
                    }
                    _ => {}
                }
            }
        }
    }

    /// 建一条工具条的内容视图（+1 引用）
    unsafe fn build_bar(label: &str, id: &str, frame: NSRect) -> Option<Retained<BarView>> {
        let mtm = MainThreadMarker::new()?;
        let this = mtm.alloc::<BarView>();
        let this = this.set_ivars(BarIvars {});
        let obj: Retained<BarView> = unsafe { msg_send![super(this), initWithFrame: frame] };
        let key = Retained::as_ptr(&obj) as usize;
        BARS.with(|m| {
            m.borrow_mut().insert(
                key,
                BarState {
                    label: label.to_string(),
                    id: id.to_string(),
                    data: BarData::default(),
                    hover: -1,
                    pressed: -1,
                    tracked: false,
                },
            )
        });
        Some(obj)
    }

    /// 按 identifier + 类名在 contentView 的一级子视图里找回自己的视图
    unsafe fn find_view(content: *mut NSView, id: &str, class: &CStr) -> *mut NSView {
        unsafe {
            let Some(cls) = AnyClass::get(class) else {
                return std::ptr::null_mut();
            };
            let cls_ptr: *const AnyClass = cls;
            let subviews: *mut AnyObject = msg_send![content, subviews];
            if subviews.is_null() {
                return std::ptr::null_mut();
            }
            let want = NSString::from_str(id);
            let count: usize = msg_send![subviews, count];
            for i in 0..count {
                let v: *mut NSView = msg_send![subviews, objectAtIndex: i];
                if v.is_null() {
                    continue;
                }
                let mine: bool = msg_send![v, isKindOfClass: cls_ptr];
                if !mine {
                    continue;
                }
                let ident: *mut AnyObject = msg_send![v, identifier];
                if ident.is_null() {
                    continue;
                }
                let same: bool = msg_send![ident, isEqualToString: &*want];
                if same {
                    return v;
                }
            }
        }
        std::ptr::null_mut()
    }

    /// 摆一块原生工具条：材质视图 + 内容视图，两者并排挂在 webview **之上**（内容压着材质）。
    ///
    /// 和 `rect_sync` 的区别就在层级：`rect_sync` 把材质挂在 webview 之下，只适合「网页在这块
    /// 位置没画不透明像素」的地方（标题栏）；工具条压在 .stage 实底与远程画面上，材质必须在上面
    /// 才看得见，而材质一上来内容就得原生画，否则会被系统玻璃糊掉。
    pub fn bar_sync(
        app: &AppHandle,
        window_label: Option<&str>,
        id: &str,
        x: f64,
        y: f64,
        width: f64,
        height: f64,
        radius: f64,
    ) -> Result<bool, String> {
        let label = window_label.unwrap_or(crate::CONSOLE);
        let (_ns, content, win_h) = content_view_of(app, label);
        if content.is_null() {
            return Err(format!("窗口 {label} 没有 contentView"));
        }
        if width < 1.0 || height < 1.0 {
            return Ok(false);
        }
        // 换算基准取网页层自己的 frame（见 web_base）：全屏时 contentView 高度不等于网页视口高度
        let (bx, bt) = web_base(content, win_h);
        let frame = NSRect::new(
            NSPoint::new(bx + x, bt - y - height),
            NSSize::new(width, height),
        );
        bar_debug_log(&format!(
            "SYNC id={id} web=({bx:.1},{bt:.1}) content_h={win_h:.1} req=({x:.1},{y:.1},{width:.1},{height:.1}) frame=({:.1},{:.1},{:.1},{:.1})",
            frame.origin.x, frame.origin.y, frame.size.width, frame.size.height
        ));
        let bar_id = format!("{id}#bar");
        unsafe {
            // 1) 材质：复用矩形玻璃那一套（macOS 26+ NSGlassEffectView，否则 NSVisualEffectView）
            let mut glass = find_rect(content, id);
            if glass.is_null() {
                // 1 = withinWindow：这块材质盖在 webview 之上，要模糊的就是网页画在下面的像素
                let built = build_rect(NSSize::new(width, height), radius, 1)
                    .ok_or_else(|| "系统没有可用的玻璃材质类".to_string())?;
                let ptr = Retained::as_ptr(&built) as *mut NSView;
                let ident = NSString::from_str(id);
                let _: () = msg_send![ptr, setIdentifier: &*ident];
                let _: () = msg_send![content, addSubview: ptr]; // 置顶：盖在 webview 之上
                drop(built);
                glass = find_rect(content, id);
            } else {
                set_rect_radius(glass, radius);
            }
            if glass.is_null() {
                return Err("材质视图没挂上".to_string());
            }
            let _: () = msg_send![glass, setFrame: frame];
            let _: () = msg_send![glass, setHidden: false];
            // 外观可能已经换了（系统深浅色切换、或网页改了 data-theme）：每次同步都对齐一次
            apply_glass_appearance(glass, None);

            // 2) 内容：原生画的图标与文字，必须在材质之后再 addSubview 才压在它上面
            let mut bar = find_view(content, &bar_id, BAR_CLASS);
            // 内容视图本次新建：里面还是空的，前端必须重发一次内容，否则这一层是块空白玻璃
            let mut created = false;
            if bar.is_null() {
                created = true;
                let built = build_bar(label, id, frame)
                    .ok_or_else(|| "建不出工具条内容视图".to_string())?;
                let ptr = Retained::as_ptr(&built) as *mut NSView;
                let ident = NSString::from_str(&bar_id);
                let _: () = msg_send![ptr, setIdentifier: &*ident];
                let _: () = msg_send![content, addSubview: ptr];
                drop(built);
                bar = find_view(content, &bar_id, BAR_CLASS);
            }
            if bar.is_null() {
                return Err("工具条内容视图没挂上".to_string());
            }
            let _: () = msg_send![bar, setFrame: frame];
            let _: () = msg_send![bar, setHidden: false];
            return Ok(created);
        }
    }

    /// 网页把工具条的绘制内容报过来（只在内容变化时调，不是每帧）
    pub fn bar_content(
        app: &AppHandle,
        window_label: Option<&str>,
        id: &str,
        json: &str,
    ) -> Result<(), String> {
        let label = window_label.unwrap_or(crate::CONSOLE);
        let data: BarData =
            serde_json::from_str(json).map_err(|e| format!("工具条内容解析失败: {e}"))?;
        let (_ns, content, _h) = content_view_of(app, label);
        if content.is_null() {
            return Err(format!("窗口 {label} 没有 contentView"));
        }
        let bar_id = format!("{id}#bar");
        unsafe {
            let bar = find_view(content, &bar_id, BAR_CLASS);
            if bar.is_null() {
                return Err("工具条内容视图还没建出来（先发一次位置）".to_string());
            }
            let dark = data.dark;
            if bar_state(bar as usize, |s| s.data = data).is_none() {
                return Err("工具条状态丢了".to_string());
            }
            // 内容重发往往正是「系统换了深浅色 / 网页换了 data-theme」：材质的外观也一起对齐
            let glass = find_rect(content, id);
            if !glass.is_null() {
                apply_glass_appearance(glass, dark);
            }
            bar_state(bar as usize, |s| {
                s.hover = -1;
                s.pressed = -1;
                for (i, sl) in s.data.slots.iter().enumerate() {
                    bar_debug_log(&format!(
                        "SLOT id={} i={} k={} x={:.1} y={:.1} w={:.1} h={:.1}",
                        s.id, i, sl.k, sl.x, sl.y, sl.w, sl.h
                    ));
                }
            });
            redraw(bar);
        }
        Ok(())
    }

    /// 藏起来 / 销毁（回退到网页绘制、或这一层不需要时）
    pub fn bar_hide(app: &AppHandle, window_label: Option<&str>, id: &str, destroy: bool) {
        let label = window_label.unwrap_or(crate::CONSOLE);
        let (_ns, content, _h) = content_view_of(app, label);
        if content.is_null() {
            return;
        }
        let bar_id = format!("{id}#bar");
        unsafe {
            let bar = locate(content, &bar_id, BAR_CLASS);
            if !bar.is_null() {
                // 先隐藏再摘：removeFromSuperview 之后这一帧视图还挂在别处（例如父视图在动画里）
                // 时，仍然不会以「工具条还浮在原处」的形态出现
                let _: () = msg_send![bar, setHidden: true];
                if destroy {
                    BARS.with(|m| m.borrow_mut().remove(&(bar as usize)));
                    let _: () = msg_send![bar, removeFromSuperview];
                }
            }
            let glass = locate_rect(content, id);
            if !glass.is_null() {
                let _: () = msg_send![glass, setHidden: true];
                if destroy {
                    let _: () = msg_send![glass, removeFromSuperview];
                }
            }
        }
    }

    /// 先按一层找，找不到再往子树里翻（有些重建路径会把视图挂到别处的父视图下）
    unsafe fn locate(content: *mut NSView, identifier: &str, cls: &CStr) -> *mut NSView {
        unsafe {
            let v = find_view(content, identifier, cls);
            if !v.is_null() {
                return v;
            }
            match AnyClass::get(cls) {
                Some(c) => find_anywhere(content, identifier, c, 5),
                None => std::ptr::null_mut(),
            }
        }
    }

    /// 同上，用于矩形玻璃（材质视图与工具条内容视图同 identifier，靠类名区分）
    unsafe fn locate_rect(content: *mut NSView, id: &str) -> *mut NSView {
        unsafe {
            let v = find_rect(content, id);
            if !v.is_null() {
                return v;
            }
            let mut classes: Vec<*const AnyClass> = Vec::new();
            if let Some(c) = AnyClass::get(c"NSGlassEffectView") {
                classes.push(c);
            }
            if let Some(c) = AnyClass::get(c"NSVisualEffectView") {
                classes.push(c);
            }
            for c in classes {
                let hit = find_anywhere(content, id, c, 5);
                if !hit.is_null() {
                    return hit;
                }
            }
            std::ptr::null_mut()
        }
    }

    // ───────────── 标题栏 / 标签栏的图标按钮：系统原生玻璃按钮 ─────────────
    //
    // 这一排按钮（多屏总览、工具栏收起、设置、新建标签）以前是网页用 CSS 拼出来的
    // 「半透明圆 + 1px 描边 + 上沿内高光」，属于 `docs/standards/01-native-materials.md`
    // 的 G-02 / WEB-02 明令禁止的手工玻璃：观感永远差半口气，三种尺寸还各自飘着。
    //
    // 现在的做法是把整颗按钮交给 AppKit：`NSButton` + `bezelStyle = .glass`（macOS 26+ 的
    // Liquid Glass 按钮样式）。盘的大小、圆角、透明度、悬停提亮、按下回弹全部由系统给，
    // 我们只报位置和 SF Symbol。网页那层整块让位（`.native`），点击由原生按钮接住后
    // emit `airhand-native-bar` 回前端，触发同一颗按钮原来的 onClick。

    const TITLE_CLASS: &CStr = c"AirhandTitleButtons";

    /// 网页报来的一颗按钮。几何是**容器内**的左上角坐标（和 CSS 一致）。
    #[derive(serde::Deserialize, Clone)]
    pub struct TitleButton {
        /// 回传给网页的动作名（与 DOM 上的 `data-native-btn` 一致）
        k: String,
        x: f64,
        y: f64,
        w: f64,
        h: f64,
        /// SF Symbol 名（纯图标键用；带文字的胶囊不给）
        #[serde(default)]
        sym: String,
        /// 开启态（`aria-pressed` / `.on`）：交给系统画选中盘
        #[serde(default)]
        on: bool,
        #[serde(default)]
        enabled: Option<bool>,
        #[serde(default)]
        tip: Option<String>,
        /// 图标点尺寸，给不出就按系统默认
        #[serde(default)]
        icon: Option<f64>,
        /// 有文字时这颗是「圆点 + 文字」的胶囊（服务器状态），不是纯图标键。
        /// 文字的排版、胶囊形状、玻璃底仍旧由系统给，我们只报字符串。
        #[serde(default)]
        text: Option<String>,
        /// 圆点颜色（rgba，0–255）：由网页读 `.dot` 的计算样式得到，主题切换自动跟着走
        #[serde(default)]
        dot: Option<[f64; 4]>,
        /// 文字颜色（rgba，0–255，同样取计算样式）；不给就用系统次要标签色
        #[serde(default)]
        tc: Option<[f64; 4]>,
    }

    #[derive(serde::Deserialize)]
    pub struct TitleData {
        items: Vec<TitleButton>,
    }

    struct TitleState {
        label: String,
        id: String,
        /// tag → 动作名
        actions: Vec<String>,
    }

    thread_local! {
        static TITLES: std::cell::RefCell<std::collections::HashMap<usize, TitleState>> =
            std::cell::RefCell::new(std::collections::HashMap::new());
    }

    struct TitleButtonIvars {}

    define_class!(
        #[unsafe(super(NSButton))]
        #[name = "AirhandTitleButton"]
        #[thread_kind = MainThreadOnly]
        #[ivars = TitleButtonIvars]
        struct TitleButtonView;

        impl TitleButtonView {
            /// 窗口不是 key 的时候，第一下点击也要直接落到按钮上。
            /// NSButton 默认跟 NSView 一样返回 NO——系统把这一下只当「激活窗口」，事件不派发，
            /// 表现就是「从别的 app 切回来，第一下点标题栏图标永远没反应，得点第二次」。
            /// Airhand 又是菜单栏 app（LSUIElement），窗口经常不在 key 状态，所以必须接。
            #[unsafe(method(acceptsFirstMouse:))]
            fn accepts_first_mouse(&self, _event: &NSEvent) -> bool {
                true
            }
        }
    );

    struct TitleIvars {}

    define_class!(
        #[unsafe(super(NSView))]
        #[name = "AirhandTitleButtons"]
        #[thread_kind = MainThreadOnly]
        #[ivars = TitleIvars]
        struct TitleButtonsView;

        impl TitleButtonsView {
            /// 子视图坐标用左上角原点，和网页报来的几何同一套（省掉一次翻转换算）
            #[unsafe(method(isFlipped))]
            fn flipped(&self) -> bool {
                true
            }

            /// 只有按钮自己接鼠标，容器空白处一律穿透：标题栏拖动、标签拖动、点空白处
            /// 都必须照旧落到 webview 上，不能因为这一层容器占了整条标题栏就失灵。
            ///
            /// 命中判定必须交给 AppKit 自己（`super hitTest:`）：传进来的 point 是**父视图坐标系**
            /// 里的点，而按钮 frame 用的是容器内坐标；0.4.15 拿 point 直接和容器内 rect 比，
            /// 容器原点在屏幕右侧（x≈1400），永远比不上 0..30 的局部坐标，于是 hitTest 恒为 nil
            /// —— 点击全部糊给了下层 webview，表现就是「按钮点了没反应」。
            #[unsafe(method(hitTest:))]
            fn hit_test(&self, point: NSPoint) -> *mut NSView {
                let hit: *mut NSView = unsafe { msg_send![super(self), hitTest: point] };
                if hit.is_null() {
                    return hit;
                }
                // 点到容器自己 = 点在按钮之间的空隙上，一律当没命中（穿透给 webview）
                if std::ptr::eq(hit, self as *const Self as *const NSView) {
                    return std::ptr::null_mut();
                }
                hit
            }

            /// 系统按钮点下去 → 把动作名还给网页，由网页跑它自己的 onClick
            #[unsafe(method(titleButtonAction:))]
            fn button_action(&self, sender: *mut AnyObject) {
                let key = self as *const Self as usize;
                let tag: isize = unsafe { msg_send![sender, tag] };
                if tag < 0 {
                    return;
                }
                let hit = TITLES.with(|m| {
                    m.borrow().get(&key).and_then(|s| {
                        s.actions
                            .get(tag as usize)
                            .map(|k| (s.label.clone(), s.id.clone(), k.clone()))
                    })
                });
                if let Some((label, id, k)) = hit
                    && !k.is_empty()
                {
                    unsafe { emit_click(&label, &id, &k) };
                }
            }
        }
    );

    /// 建一颗系统玻璃按钮（返回 +1 引用，addSubview 之后由调用方 release）
    unsafe fn build_title_button(
        parent: *mut NSView,
        rect: NSRect,
        item: &TitleButton,
        tag: isize,
    ) -> *mut NSView {
        let Some(mtm) = MainThreadMarker::new() else {
            return std::ptr::null_mut();
        };
        unsafe {
            // 用 AirhandTitleButton（NSButton 子类，只为了 acceptsFirstMouse）而不是裸 NSButton
            let this = mtm.alloc::<TitleButtonView>();
            let this = this.set_ivars(TitleButtonIvars {});
            let obj: Retained<TitleButtonView> = msg_send![super(this), initWithFrame: rect];
            let btn = Retained::as_ptr(&obj) as *mut NSView;
            // 16 = NSButton.BezelStyle.glass（macOS 26 起有；老系统上这个值是非法的，
            // 由 sync 里的 has_glass_bezel 判断后走 NSVisualEffectView 兜底）
            let _: () = msg_send![btn, setBezelStyle: 16isize];
            let _: () = msg_send![btn, setBordered: true];
            // 盘形状必须显式指定（`NSControlBorderShape`，macOS 26 起，头文件 NSControl.h:152）：
            //   Automatic(0) / Capsule(1) / RoundedRectangle(2) / Circle(3)
            // 默认 0 交给系统「自动判断」，30×30 的方形按钮被它判成圆角矩形，看着就是个方块。
            // 正方形一律 Circle，长条给 Capsule —— 与系统标题栏按钮同形。
            let shape: isize = if (item.w - item.h).abs() <= 1.0 { 3 } else { 1 };
            let _: () = msg_send![btn, setBorderShape: shape];
            // 控制尺寸用 regular：small 会把玻璃盘的内距整体收一档，盘和图标一起缩小
            // （用户反馈「比系统级的小很多」就是这一层）。系统标题栏控件在 52pt 标题栏里
            // 占 36pt 高（NSGlassEffectView 托盘 frame 高 36、上下各留 8），regular 正对 36。
            let _: () = msg_send![btn, setControlSize: 0isize]; // NSControlSize.regular
            let _: () = msg_send![btn, setButtonType: 0isize]; // momentaryLight
            let _: () = msg_send![btn, setImageScaling: 2isize];
            // 两种键共用同一套玻璃底，内容不同：
            //   纯图标键（多屏总览 / 工具栏 / 设置 / 新建标签）：一颗 SF Symbol 居中；
            //   状态胶囊（服务器「在线」）：左边一颗彩色圆点、右边一段文字。
            // 两者都由 AppKit 排版——网页那边只量出胶囊该有多宽多高（见 nativeTitleButtons.ts）。
            let pill_text = item.text.as_deref().filter(|s| !s.is_empty());
            let img = match pill_text {
                Some(_) => match item.dot {
                    Some(c) => {
                        let color = ns_color(c);
                        if color.is_null() {
                            std::ptr::null_mut()
                        } else {
                            // 网页那颗圆点直径 7px，去掉 box-shadow 的光晕后本体就是这个尺寸
                            tinted_symbol("circle.fill", item.icon.unwrap_or(7.0), color)
                        }
                    }
                    None => std::ptr::null_mut(),
                },
                None => symbol_image(&item.sym),
            };
            if !img.is_null() {
                if pill_text.is_none()
                    && let Some(sz) = item.icon
                {
                    let _: () = msg_send![img, setSize: NSSize::new(sz, sz)];
                }
                let _: () = msg_send![btn, setImage: img];
            }
            if let Some(text) = pill_text {
                // 圆点在左、文字在右，间距交给系统（imageHugsTitle 让系统按内容收紧）
                let _: () = msg_send![btn, setImagePosition: 7isize]; // NSImageLeading
                let _: () = msg_send![btn, setImageHugsTitle: true];
                let attr = attributed_title(text, item.tc);
                if !attr.is_null() {
                    let _: () = msg_send![btn, setAttributedTitle: attr];
                    let _: () = msg_send![attr, release];
                }
            } else {
                let _: () = msg_send![btn, setImagePosition: 1isize]; // 只要图标
            }
            let _: () = msg_send![btn, setTag: tag];
            let _: () = msg_send![btn, setTarget: parent];
            let sel = objc2::sel!(titleButtonAction:);
            let _: () = msg_send![btn, setAction: sel];
            // 开启态**不**用 `setState:1`：玻璃按钮的 state=on 是一块常驻的「已按下」盘，
            // 形状跟着按钮 frame 走，方键上就成了一块圆角矩形底 —— 用户看到的「矩形」里
            // 有一颗就是它（工具栏收起、设置打开时那两颗）。系统的标题栏图标键从不常驻按下态，
            // 开启只把图标点色提亮，所以这里改成 tint 图标：开启 = labelColor，关闭 = secondaryLabelColor。
            let _: () = msg_send![btn, setState: 0isize];
            // 胶囊不染：它那颗圆点是「状态色」（绿 / 黄 / 红），被压成 labelColor 就没意义了；
            // 文字颜色已经在 attributedTitle 里给过。
            if pill_text.is_none()
                && !img.is_null()
                && let Some(cls) = AnyClass::get(c"NSColor")
            {
                let tint: *mut AnyObject = if item.on {
                    msg_send![cls, labelColor]
                } else {
                    msg_send![cls, secondaryLabelColor]
                };
                let _: () = msg_send![btn, setContentTintColor: tint];
            }
            let _: () = msg_send![btn, setEnabled: item.enabled.unwrap_or(true)];
            if let Some(tip) = &item.tip {
                let t = NSString::from_str(tip);
                let _: () = msg_send![btn, setToolTip: &*t];
            }
            let _: () = msg_send![parent, addSubview: btn];
            // obj 在这里 drop 掉自己那一份 +1；父视图 addSubview 已经 retain，指针继续有效
            drop(obj);
            btn
        }
    }

    unsafe fn build_title_buttons(
        label: &str,
        id: &str,
        frame: NSRect,
    ) -> Option<Retained<TitleButtonsView>> {
        let mtm = MainThreadMarker::new()?;
        let this = mtm.alloc::<TitleButtonsView>();
        let this = this.set_ivars(TitleIvars {});
        let obj: Retained<TitleButtonsView> =
            unsafe { msg_send![super(this), initWithFrame: frame] };
        let key = Retained::as_ptr(&obj) as usize;
        TITLES.with(|m| {
            m.borrow_mut().insert(
                key,
                TitleState {
                    label: label.to_string(),
                    id: id.to_string(),
                    actions: Vec::new(),
                },
            )
        });
        Some(obj)
    }

    /// 摆一排原生图标按钮：容器盖在 webview 之上，里面每颗都是系统玻璃按钮。
    /// `json` 是 `{ items: [...] }`，几何为容器内左上角坐标；只在几何或清单变化时调。
    pub fn title_buttons_sync(
        app: &AppHandle,
        window_label: Option<&str>,
        id: &str,
        x: f64,
        y: f64,
        width: f64,
        height: f64,
        json: &str,
    ) -> Result<(), String> {
        let label = window_label.unwrap_or(crate::CONSOLE);
        // `.glass` 按钮样式与 NSGlassEffectView 同属 macOS 26 的 Liquid Glass：系统没有它就别硬画，
        // 让网页那层留着（悬停只有一档纯色底，不是假玻璃），比在旧系统上画个不存在的按钮强。
        if AnyClass::get(c"NSGlassEffectView").is_none() {
            return Err("系统不支持 Liquid Glass 按钮".to_string());
        }
        let data: TitleData =
            serde_json::from_str(json).map_err(|e| format!("标题栏按钮清单解析失败: {e}"))?;
        let (_ns, content, win_h) = content_view_of(app, label);
        if content.is_null() {
            return Err(format!("窗口 {label} 没有 contentView"));
        }
        if width < 1.0 || height < 1.0 {
            return Ok(());
        }
        let (bx, bt) = web_base(content, win_h);
        let frame = NSRect::new(
            NSPoint::new(bx + x, bt - y - height),
            NSSize::new(width, height),
        );
        unsafe {
            let mut view = find_view(content, id, TITLE_CLASS);
            if view.is_null() {
                let built = build_title_buttons(label, id, frame)
                    .ok_or_else(|| "建不出按钮容器".to_string())?;
                let ptr = Retained::as_ptr(&built) as *mut NSView;
                let ident = NSString::from_str(id);
                let _: () = msg_send![ptr, setIdentifier: &*ident];
                let _: () = msg_send![content, addSubview: ptr]; // 置顶：盖在 webview 之上
                drop(built);
                view = find_view(content, id, TITLE_CLASS);
            }
            if view.is_null() {
                return Err("按钮容器没挂上".to_string());
            }
            let _: () = msg_send![view, setFrame: frame];
            let _: () = msg_send![view, setHidden: false];

            // 重建（张数少、只在清单变化时发）：先摘旧的，再把新的按顺序摆进去
            let subviews: *mut AnyObject = msg_send![view, subviews];
            if !subviews.is_null() {
                let count: usize = msg_send![subviews, count];
                for i in (0..count).rev() {
                    let v: *mut NSView = msg_send![subviews, objectAtIndex: i];
                    if !v.is_null() {
                        let _: () = msg_send![v, removeFromSuperview];
                    }
                }
            }
            let mut actions: Vec<String> = Vec::new();
            for (i, item) in data.items.iter().enumerate() {
                let rect = NSRect::new(NSPoint::new(item.x, item.y), NSSize::new(item.w, item.h));
                let btn = build_title_button(view, rect, item, i as isize);
                if btn.is_null() {
                    continue;
                }
                actions.push(item.k.clone());
            }
            let key = view as usize;
            TITLES.with(|m| {
                if let Some(s) = m.borrow_mut().get_mut(&key) {
                    s.actions = actions;
                }
            });
        }
        Ok(())
    }

    /// 撤掉这排按钮：`destroy` 为 true 摘视图（元素卸载），否则只藏起来
    pub fn title_buttons_hide(
        app: &AppHandle,
        window_label: Option<&str>,
        id: &str,
        destroy: bool,
    ) {
        let label = window_label.unwrap_or(crate::CONSOLE);
        let (_ns, content, _h) = content_view_of(app, label);
        if content.is_null() {
            return;
        }
        unsafe {
            let view = locate(content, id, TITLE_CLASS);
            if view.is_null() {
                return;
            }
            let _: () = msg_send![view, setHidden: true];
            if destroy {
                TITLES.with(|m| m.borrow_mut().remove(&(view as usize)));
                let _: () = msg_send![view, removeFromSuperview];
            }
        }
    }
}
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

/// 网页上报一块矩形玻璃的位置 / 尺寸 / 圆角（CSS px = pt，窗口内左上角坐标）。
/// `id` 是这块玻璃的标识（同一个窗口内唯一）；`window_label` 指明画在哪个 Tauri 窗口里，
/// 不传就是控制台窗口——弹出窗口里的工具条由主窗口的 React 渲染（portal），必须点名窗口。
#[tauri::command]
pub fn glass_rect_sync(
    app: AppHandle,
    id: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    radius: f64,
    window_label: Option<String>,
) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        mac::rect_sync(
            &app,
            window_label.as_deref(),
            &id,
            x,
            y,
            width,
            height,
            radius,
        )
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (&app, id, x, y, width, height, radius, window_label);
        Err("原生材质只在 macOS 上提供".to_string())
    }
}

/// 撤掉一块矩形玻璃：`destroy` 为 true 时把视图从视图树里摘掉（元素卸载），
/// false 只是藏起来（这一层暂时不需要材质，下次同步直接复用）。
#[tauri::command]
pub fn glass_rect_hide(
    app: AppHandle,
    id: String,
    destroy: Option<bool>,
    window_label: Option<String>,
) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        mac::rect_hide(&app, window_label.as_deref(), &id, destroy.unwrap_or(false));
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (&app, id, destroy, window_label);
    }
    Ok(())
}

/// 摆一块**原生工具条**：材质挂在 webview 之上，工具条的图标与文字由原生画。
///
/// 与 `glass_rect_sync` 的区别：那个只给材质、内容还是网页画的，所以材质只能挂在 webview 之下
/// （盖上去会把网页文字糊掉）；工具条压在实底与远程画面上，材质挂下面根本看不见，于是这一层
/// 必须「材质在上 + 内容原生画」。`id` 与前端 `useNativeBar(id)` 一致。
#[tauri::command]
pub fn glass_bar_sync(
    app: AppHandle,
    id: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    radius: f64,
    window_label: Option<String>,
) -> Result<bool, String> {
    #[cfg(target_os = "macos")]
    {
        if !mac::NATIVE_BARS {
            return Err("原生工具条已关闭".to_string());
        }
        mac::bar_sync(
            &app,
            window_label.as_deref(),
            &id,
            x,
            y,
            width,
            height,
            radius,
        )
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (&app, id, x, y, width, height, radius, window_label);
        Err("原生材质只在 macOS 上提供".to_string())
    }
}

/// 网页把工具条要画的内容报过来：`json` 是 `{ items: [...], slots: [...] }`，
/// 坐标是工具条内的左上角坐标，尺寸 / 颜色 / 字号全部来自 CSS 计算值。
/// 只在内容变化时调（不是每帧）；点击槽的名字由前端定，点完原样回传。
#[tauri::command]
pub fn glass_bar_content(
    app: AppHandle,
    id: String,
    json: String,
    window_label: Option<String>,
) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        if !mac::NATIVE_BARS {
            return Err("原生工具条已关闭".to_string());
        }
        mac::bar_content(&app, window_label.as_deref(), &id, &json)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (&app, id, json, window_label);
        Err("原生材质只在 macOS 上提供".to_string())
    }
}

/// 撤掉一块原生工具条：`destroy` 为 true 摘掉视图（元素卸载），否则只是藏起来。
#[tauri::command]
pub fn glass_bar_hide(
    app: AppHandle,
    id: String,
    destroy: Option<bool>,
    window_label: Option<String>,
) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        mac::bar_hide(&app, window_label.as_deref(), &id, destroy.unwrap_or(false));
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (&app, id, destroy, window_label);
    }
    Ok(())
}

/// 摆一排**原生图标按钮**（标题栏 / 标签栏里的多屏总览、工具栏收起、设置、新建标签）。
///
/// 一整套按钮共用一个容器（`id`），`json` 是 `{ items: [...] }`：每颗带容器内几何、
/// SF Symbol 名、开启态、提示文字。材质与几何全交给系统（`NSButton` + `.glass` 按钮样式），
/// 网页那层只留位置并由 `.native` 让位；点击由原生回传 `airhand-native-bar`。
#[tauri::command]
pub fn glass_title_buttons_sync(
    app: AppHandle,
    id: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    json: String,
    window_label: Option<String>,
) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        if !mac::NATIVE_TITLE_BUTTONS {
            return Err("原生按钮已关闭".to_string());
        }
        mac::title_buttons_sync(
            &app,
            window_label.as_deref(),
            &id,
            x,
            y,
            width,
            height,
            &json,
        )
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (&app, id, x, y, width, height, json, window_label);
        Err("原生材质只在 macOS 上提供".to_string())
    }
}

/// 撤掉这排原生按钮：`destroy` 为 true 摘视图，否则只是藏起来。
#[tauri::command]
pub fn glass_title_buttons_hide(
    app: AppHandle,
    id: String,
    destroy: Option<bool>,
    window_label: Option<String>,
) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        mac::title_buttons_hide(&app, window_label.as_deref(), &id, destroy.unwrap_or(false));
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (&app, id, destroy, window_label);
    }
    Ok(())
}

/// 让窗口里的网页层自己不画背景（macOS）。
///
/// 这是「玻璃能透出来」的前提之一：窗口开了 transparent 之后，WKWebView 仍会画一层白色
/// under-page，把挂在它下面的矩形玻璃整个盖住。窗口建好后调一次即可（见 lib.rs 的 setup）。
pub fn clear_webview_background(app: &AppHandle, label: &str) {
    #[cfg(target_os = "macos")]
    {
        mac::clear_webview_background(app, label);
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, label);
    }
}

/// 启动时把 AppHandle 交给原生视图回调（点击 / 拖动要回调网页）
pub fn init(app: AppHandle) {
    #[cfg(target_os = "macos")]
    mac::set_app(app);
    #[cfg(not(target_os = "macos"))]
    let _ = app;
}
