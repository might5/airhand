import SwiftUI
import UIKit

/// 专注模式的状态条：和桌面控制台、Web 控制台同一条样式 —— 贴屏幕上沿的一条液态玻璃悬浮胶囊，
/// 左边是设备名和连接状态（安全码、帧率、码率、延时、直连 / 中转、编码格式这些控制码不再显示 ——
/// 和 Web / Android / TV 同一策略，整条宽度让给设备名），
/// 右边一排按钮（快捷键、声音、画质、画布、显示器、方向、防窥、鼠标锁、文件、断开……）和一颗展开箭头。
///
/// 和桌面版专注模式的悬浮球同一套交互：点球叫出 / 收起，拖球时收起，点画面空白处收起。
/// 原来那张整页弹出的菜单（`SessionMenu`）和悬浮球旁的整块纵向卡片（旧版本 `OrbToolbar`）都不再使用：
/// - 状态条贴顶且宽度封顶、左右各留 8pt，小屏 / 竖屏也整条在屏幕里，不会溢出去；
/// - 按钮装不下时那一行横向滑动；
/// - 按钮那一行可以点箭头收起 / 展开，收起时只剩一条胶囊。
/// 卡片的玻璃渲染与悬浮球共用 `OrbGlassSurface`，液态玻璃观感保持不变。
struct OrbToolbar: View {
    let app: AppModel
    @Bindable var session: RemoteSession
    /// 悬浮球现在的落点。状态条改成贴屏幕顶之后位置跟球无关了，这个参数只为不改调用方保留
    @ObservedObject var anchor: OrbAnchor
    let actions: SessionMenuActions

    @State private var page: OrbPage?
    /// 「更多」是否就地展开（和 Android 主菜单一致：不跳页，就在这一行下面接几行）
    @State private var moreOpen = false
    /// 「更多（高级）」是否展开：低频的画质三项折在里面，默认收起
    @State private var advancedOpen = false
    /// 当前展开的行内说明（键 = 说明文本）。说明不再走顶部提示条：提示条是另一层宿主，面板展开时
    /// 压在面板下面（点了看不见），所以就地摊在那一行下面，也就贴着标题
    @State private var hintOpen: String?
    @Environment(\.verticalSizeClass) private var vSize
    /// 设置 → 辅助功能 → 显示与文字大小 → 增强对比度：开启时文字图标提亮、分隔线与描边加深
    /// 用 `colorSchemeContrast` 读这个开关：`\.accessibilityContrast` 在当前 SDK 下不是合法的
    /// EnvironmentValues keypath（CI 会报 no exact matches in call to initializer / cannot infer
    /// key path type），两者读到的是同一个系统对比度偏好（`.increased` / `.standard`）。
    @Environment(\.colorSchemeContrast) private var contrast
    /// 卡片玻璃的命名空间：主菜单和二级页共用同一块玻璃，形变过渡由系统做
    @Namespace private var glassNS

    private var computer: Bool { !session.os.isPhone }

    /// 当前是不是横屏：iPhone 横屏时纵向 size class 是 compact（iPad / 竖屏都是 regular）
    private var landscape: Bool { vSize == .compact }

    var body: some View {
        GeometryReader { geo in
            ZStack(alignment: .top) {
                // 点画面空白处收起（下层的远程画面这一下不响应，和桌面端点球收起一致）。
                // 先交给统一的 dismiss 栈：面板 / 下拉开着就先关它（和桌面端、Android 的返回键同一顺序），
                // 栈空了才真的收起浮层
                Color.clear
                    .contentShape(Rectangle())
                    .onTapGesture { if !DismissStack.shared.dismissTop() { actions.close() } }

                // 主菜单与二级页是同一块玻璃：二级页只是换卡片里的内容，玻璃与 `glassEffectID` 都不动
                GlassGroup(spacing: gap) {
                    card(width: cardWidth(geo), maxHeight: cardRoom(geo))
                }
                // 卡片贴屏幕上沿、左右各留 margin：不管竖屏、横屏还是小屏，永远整块在屏幕里
                .frame(maxWidth: .infinity, alignment: .top)
                .padding(.top, anchor.top + 6)
                .padding(.horizontal, margin)
                // 横屏时再让开刘海 / 圆角那一段（同一份安全区，宽度已经在 `cardWidth` 里扣过了）
                .padding(.leading, anchor.leading)
                .padding(.trailing, anchor.trailing)
            }
        }
        .ignoresSafeArea()
        // 浮层本身是「退一层」的最后一层：二级页 / 下拉开着时，先关的是它们（dismissTop 按层级挑）
        .dismissLayer(DismissStack.Level.bar) {
            actions.close()
            return true
        }
        .preferredColorScheme(.dark)
        .animation(.snappy(duration: 0.26, extraBounce: 0.06), value: page)
        .animation(.snappy(duration: 0.22, extraBounce: 0), value: moreOpen)
    }

    // 卡片最宽 360（和 Android 主菜单同一个上限）、两侧各留 8：再宽的屏也是居中一条
    private let cardMax: CGFloat = 360
    private let gap: CGFloat = 8
    private let margin: CGFloat = 8
    /// 卡片头部（设备名 + 运行信息 + 关闭叉）的高度：算内容预算（`OrbFitScroll.overhead`）时先扣掉
    private let headerHeight: CGFloat = 60
    /// 二级页标题行（返回箭头 + 标题）的高度，同样先扣掉
    private let subHeaderHeight: CGFloat = 56

    // ───────────── 玻璃 / 可读性的可调参数（见 UI/Theme.swift） ─────────────
    // 玻璃参数 `OrbGlass`（染色浓度 / clear 变体）与共享玻璃 `OrbGlassSurface` 都放在 UI/Theme.swift：
    // 状态条、二级面板、悬浮球走同一段渲染代码，改一处三处一起变。

    // ── 跟随系统辅助功能的配色 ──
    private var strong: Bool { contrast == .increased }
    private var ink: Color { strong ? .white : Theme.text }
    private var inkSub: Color { strong ? Theme.text : Theme.sub }
    private var inkFaint: Color { strong ? Theme.sub : Theme.faint }
    private var hairline: Color { strong ? Color.white.opacity(0.28) : Theme.stroke }

    /// 卡片宽度：屏宽减两侧 margin，封顶 360（和 Android 主菜单同一个上限）。
    /// 横屏时左右两侧还有刘海 / 圆角那一段安全区（`anchor.leading/trailing`）：整条 `.ignoresSafeArea()`，
    /// 不扣掉的话卡片两端会压到刘海底下。
    private func cardWidth(_ geo: GeometryProxy) -> CGFloat {
        min(cardMax, max(0, geo.size.width - margin * 2 - anchor.leading - anchor.trailing))
    }

    /// 窄卡片：宽度不够时运行信息只留 fps / 延迟 / 码率，其余靠横滑
    private func isNarrow(_ width: CGFloat) -> Bool { width < 340 }

    /// 卡片最多能有多高：屏幕高度扣掉上下安全区和上沿留白，剩下的都给它（内容超高时 `OrbFitScroll` 滚动）
    private func cardRoom(_ geo: GeometryProxy) -> CGFloat {
        max(220, geo.size.height - anchor.top - anchor.bottom - margin * 2 - 16)
    }

    /// 玻璃底：一律**不染色**，明暗只由系统 Liquid Glass 根据下方画面决定。
    /// `id` 是容器内的玻璃标识——主菜单与二级页共用同一块玻璃、同一个 `glassEffectID`，
    /// 换页时由系统在共享 `Namespace` 里接着这块玻璃做过渡，不自己写 scale / opacity。
    ///
    /// **玻璃贴在内容视图自身上**（`.orbGlassMorph`），不是塞进 `.background` 当兄弟层：
    /// 后者在 iOS 26 会被合成到内容之上，卡片里的文字与图标都会被压进玻璃里看不见。

    // ── 卡片：主菜单与二级页共用同一块玻璃 ──

    /// 整块卡片：顶部头部行 + 下面一列菜单行；二级页时换成「返回 + 标题」+ 内容。
    /// 玻璃只有一块、`glassEffectID` 也只有 "bar" 这一个，页面切换只换内容，玻璃不动。
    private func card(width: CGFloat, maxHeight: CGFloat) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            if let p = page {
                subHeader(p)
                OrbFitScroll(maxHeight: maxHeight, overhead: subHeaderHeight) {
                    // 行自带的 18 / 14 内边距就是卡片内边距，这里不再叠一层
                    content(p)
                        .padding(.vertical, 2)
                }
            } else {
                header(width: width)
                OrbFitScroll(maxHeight: maxHeight, overhead: headerHeight) {
                    mainList
                        .padding(.bottom, 6)
                }
            }
        }
        .frame(width: width)
        .orbGlassMorph(RoundedRectangle(cornerRadius: 22, style: .continuous), id: "bar", namespace: glassNS)
        // 二级页占一层：点空白 / 退一层时先回主菜单，浮层留着（和 Android 返回键同一顺序）
        .dismissLayer(DismissStack.Level.panel, enabled: page != nil) {
            withAnimation(.snappy(duration: 0.24, extraBounce: 0.04)) { page = nil }
            return true
        }
    }

    // ── 头部：设备名 + 运行信息 + 关闭 ──

    private func header(width: CGFloat) -> some View {
        HStack(spacing: 12) {
            Circle()
                .fill(stateColor)
                .frame(width: 9, height: 9)
                .shadow(color: .black.opacity(0.4), radius: 1, y: 0.5)
            VStack(alignment: .leading, spacing: 1) {
                Text(displayName)
                    .font(.system(size: 15.5, weight: .semibold))
                    .foregroundStyle(ink)
                    .lineLimit(1)
                    .truncationMode(.middle)
                    .shadow(color: .black.opacity(0.38), radius: 1.2, y: 0.5)
                // 装不下就横着滑：运行信息宁可滑动，也不许把卡片顶宽、把文字挤出屏幕
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: isNarrow(width) ? 7 : 9) { info(narrow: isNarrow(width)) }
                        .padding(.horizontal, 1)
                }
                .frame(height: 15)
            }
            Spacer(minLength: 4)
            Button {
                UIImpactFeedbackGenerator(style: .light).impactOccurred()
                actions.close()
            } label: {
                Image(systemName: "xmark")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(inkSub)
                    .frame(width: 30, height: 30)
                    .contentShape(Rectangle())
                    .shadow(color: .black.opacity(0.38), radius: 1.2, y: 0.5)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(L.t("close"))
        }
        .padding(.leading, 18)
        .padding(.trailing, 8)
        .frame(height: headerHeight)
    }

    /// 二级页标题行：返回箭头 + 标题（和 Android `SubPage` 同一形态、同一行高）
    private func subHeader(_ p: OrbPage) -> some View {
        // 返回箭头占图标那一格（22）、间距 14：标题左边缘落在 54，和下面每一行的文字对齐，
        // 也和 1 级头部同一套内边距，两级翻页时标题不跳位
        HStack(spacing: 14) {
            Button {
                UIImpactFeedbackGenerator(style: .light).impactOccurred()
                withAnimation(.snappy(duration: 0.24, extraBounce: 0.04)) { page = nil }
            } label: {
                Image(systemName: "chevron.left")
                    .font(.system(size: 15, weight: .semibold))
                    .foregroundStyle(ink)
                    .frame(width: 22, height: 22)
                    .contentShape(Rectangle())
                    .shadow(color: .black.opacity(0.38), radius: 1.2, y: 0.5)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(L.t("action_back"))
            Text(title(p))
                .font(.system(size: 15.5, weight: .semibold))
                .foregroundStyle(ink)
                .lineLimit(1)
                .shadow(color: .black.opacity(0.38), radius: 1.2, y: 0.5)
            Spacer(minLength: 0)
        }
        .padding(.leading, 18)
        .padding(.trailing, 14)
        .frame(height: subHeaderHeight)
    }

    // ── 主菜单：一列行，分组之间只用一根细分隔线 ──

    private var mainList: some View {
        VStack(spacing: 0) {
            // 组一：高频单步动作 + 二级页入口
            if !session.viewOnly {
                item("keyboard", L.t("menu_keyboard")) { actions.keyboard() }
            }
            // 声音：和 Android 一样在主栏给一行开关，开着整行用强调色
            item(session.audioOn ? "speaker.wave.2.fill" : "speaker.slash.fill",
                 L.t("menu_sound"), on: session.audioOn) {
                session.setAudio(!session.audioOn)
            }
            if let r = actions.rotate {
                item(landscape ? "rectangle.portrait.rotate" : "rectangle.landscape.rotate",
                     landscape ? L.t("menu_to_portrait") : L.t("menu_to_landscape"), action: r)
            }
            item("sparkles.tv", L.t("menu_av"), on: page == .audio, chevron: true) { select(.audio) }
            // 被控端是电脑才有鼠标/触控这回事（控手机就是直接摸屏）
            if !session.os.isPhone {
                item("cursorarrow.rays", L.t("cat_mouse_touch"), on: page == .mouseTouch, chevron: true) {
                    select(.mouseTouch)
                }
            }
            if !session.viewOnly {
                // 和 Android 的「键盘与输入」同一页：双击浮标开关键盘 + 剪贴板 + 快捷键都在里面
                item("command", L.t("cat_keyboard"), on: page == .keyboard, chevron: true) { select(.keyboard) }
            }
            if session.displays.count > 1 {
                item("display.2", L.t("menu_displays"), on: page == .displays, chevron: true) { select(.displays) }
            }
            // 组二：低频项就地展开，不单独占一页（和 Android「更多」同一种做法）
            if moreVisible {
                listDivider
                item("ellipsis", L.t("menu_more"), chevron: true, expanded: moreOpen) {
                    withAnimation(.snappy(duration: 0.22, extraBounce: 0)) { moreOpen.toggle() }
                }
                if moreOpen { moreRows }
            }
            listDivider
            // 断开用的是「离开这台机器」（矩形+向右箭头），和网页端电源菜单里的 IconLogout 同一语义；
            // 电源符号会被当成「关掉这台机器」
            item("rectangle.portrait.and.arrow.right", L.t("disconnect"), danger: true) { actions.disconnect() }
        }
    }

    /// 「更多」里还剩下至少一项可显示：全都被隐藏时这一行不出现
    private var moreVisible: Bool {
        (computer && app.settings.chipShown("restart"))
            || (session.unlockable && !session.viewOnly && app.settings.chipShown("unlock"))
            || (!session.viewOnly && app.settings.chipShown("files"))
            || app.settings.chipShown("fit")
            || app.settings.chipShown("tips")
            || app.settings.chipShown("minimize")
    }

    @ViewBuilder
    private var moreRows: some View {
        if computer, app.settings.chipShown("restart") {
            item("arrow.clockwise", L.t("menu_restart_capture")) { actions.rebuildCapture() }
        }
        if session.unlockable, !session.viewOnly, app.settings.chipShown("unlock") {
            item("lock.open", L.t("unlock_menu")) { session.askUnlock(nil) }
        }
        if !session.viewOnly, app.settings.chipShown("files") {
            item("doc.badge.arrow.up", L.t("menu_files")) { actions.files() }
        }
        if app.settings.chipShown("fit") {
            item("arrow.down.right.and.arrow.up.left", L.t("menu_fit")) { actions.fit() }
        }
        if app.settings.chipShown("tips") {
            item("hand.raised", L.t("menu_help")) { actions.tips() }
        }
        if app.settings.chipShown("minimize") {
            item("house", L.t("menu_minimize")) { actions.minimize() }
        }
    }

    /// 分组分隔线：左边跟着图标缩进 54（和 Android `MenuDivider` 一致），右边留 18
    private var listDivider: some View {
        Rectangle()
            .fill(hairline)
            .frame(height: 0.5)
            .padding(.leading, 54)
            .padding(.trailing, 18)
    }

    /// 状态条上显示的名字：没有主机名就退回控制码
    private var displayName: String {
        session.hostName.isEmpty ? Code.format(session.code) : session.hostName
    }

    /// 菜单上的物理条件，按重要度排序：
    /// ① fps ② 延迟 ms ③ 码率 ④ 编码软硬标识（H265 H/W 橙色、H264 S/W 次要色）这四项必须留；
    /// ⑤ 分辨率 ⑥ 直连/中转 只在不挤的时候出现——窄屏先牺牲这两项，仍不够就让统计区横滑，绝不换行、不顶出状态条。
    /// 不显示控制码（安全码 / 六位数字码）。
    @ViewBuilder
    private func info(narrow: Bool) -> some View {
        if let st = session.stats {
            infoText(Text("\(Int(st.fps.rounded())) fps"), narrow: narrow)
            if let r = st.rttMs {
                infoText(Text("\(Int(r.rounded())) ms"), narrow: narrow)
            }
            infoText(Text(st.kbps >= 1000 ? String(format: "%.1f Mbps", st.kbps / 1000) : "\(Int(st.kbps.rounded())) kbps"), narrow: narrow)
            if !narrow {
                infoText(Text(st.direct ? L.t("bar_direct") : L.t("bar_via")), narrow: narrow)
                if st.width > 0, st.height > 0 {
                    infoText(Text("\(st.width)×\(st.height) px"), narrow: narrow)
                }
            }
        }
        // 编码格式：优先用被控端报上来的实际编码，还没收到（连接中）就用设置里的格式。
        // 窄屏也保留——软硬标识看不到正是要修的问题
        if let e = session.encoder {
            infoCodec(Text(e.codec.label + " ").foregroundColor(inkSub)
                + Text(Codec.mark(hardware: e.hardware))
                .foregroundColor(e.hardware ? Home.warn : inkSub.opacity(0.66)), narrow: narrow)
        } else {
            infoText(Text(session.quality.codec.label), narrow: narrow)
        }
    }

    /// 编码项：编码名用字面色、软硬标识自带上色，所以颜色由调用方拼好，这里只统一样式
    private func infoCodec(_ t: Text, narrow: Bool) -> some View {
        t.font(.system(size: narrow ? 11.5 : 12, weight: .medium).monospacedDigit())
            .lineLimit(1)
            .fixedSize()
            .shadow(color: .black.opacity(0.34), radius: 1, y: 0.5)
    }

    /// 信息小字统一这一套字号 / 颜色 / 阴影（玻璃上不投影会糊进画面）
    private func infoText(_ t: Text, narrow: Bool) -> some View {
        t.font(.system(size: narrow ? 11.5 : 12, weight: .medium).monospacedDigit())
            .foregroundStyle(inkSub)
            .lineLimit(1)
            .fixedSize()
            .shadow(color: .black.opacity(0.34), radius: 1, y: 0.5)
    }

    private var stateColor: Color {
        switch session.phase {
        case .live: return Theme.good
        case .connecting, .reconnecting, .waitingHost: return Theme.warn
        default: return Theme.bad
        }
    }

    // ── 二级页 ──

    /// 点同一个按钮两次就是收起（`select` 本身是 toggle）
    private func select(_ p: OrbPage) {
        page = page == p ? nil : p
    }

    private func show(_ p: OrbPage) {
        withAnimation(.snappy(duration: 0.26, extraBounce: 0.06)) { page = p }
    }

    private func title(_ p: OrbPage) -> String {
        switch p {
        case .audio: return L.t("menu_av")
        case .keyboard: return L.t("cat_keyboard")
        case .displays: return L.t("menu_displays")
        case .mouseTouch: return L.t("cat_mouse_touch")
        }
    }

    @ViewBuilder
    private func content(_ p: OrbPage) -> some View {
        switch p {
        case .audio: audio
        case .keyboard: keyboard
        case .displays: displays
        case .mouseTouch: mouseTouch
        }
    }

    // 鼠标与触控（和 Android 的 `MouseTouchCategoryPage` 同顺序）：操作方式（触控板 / 触屏）→ 锁定鼠标 →
    // 本机光标 → 双指滑动的速度与惯性。
    // iOS 没有「外接鼠标滚轮」那几项（滚轮模式 / 反转 / 平滑拆分），所以这一页不放它们，
    // 免得出现点了不生效的假开关；滑动速度与惯性都是真改手势引擎参数。
    private var mouseTouch: some View {
        let modes = ["trackpad", "touch"]
        let modeIdx = modes.firstIndex(of: app.settings.touchMode) ?? 0
        let speeds = [2, 5, 9]
        let speedIdx = app.settings.wheelSpeed <= 3 ? 0 : (app.settings.wheelSpeed <= 7 ? 1 : 2)
        return VStack(spacing: 0) {
            segRow("hand.point.up.left", L.t("touch_mode"),
                   labels: [L.t("mode_trackpad"), L.t("mode_touch")],
                   selected: modeIdx, columns: 2,
                   caption: modeIdx == 1 ? L.t("mode_touch_short") : L.t("mode_trackpad_short")) { k in
                app.settings.touchMode = modes[k]
            }
            // 锁定鼠标：被控端是电脑才有意义（和 Android 的 lockable 一样）
            if !session.viewOnly {
                toggleRow("cursorarrow.motionlines",
                          L.t(session.mouseLock ? "menu_mouse_lock_on" : "menu_mouse_lock_off"),
                          hint: L.t("menu_mouse_lock_desc"), on: session.mouseLock) {
                    session.mouseLock = !session.mouseLock
                    app.settings.mouseLock = session.mouseLock
                }
            }
            toggleRow("cursorarrow", L.t("local_cursor"), hint: L.t("local_cursor_desc"),
                      on: app.settings.localCursor) {
                app.settings.localCursor.toggle()
            }

            listDivider

            segRow("scroll", L.t("wheel_speed"), hint: L.t("wheel_speed_desc"),
                   labels: [L.t("speed_slow"), L.t("speed_normal"), L.t("speed_fast")],
                   selected: speedIdx, columns: 3) { k in
                app.settings.wheelSpeed = speeds[k]
            }
            toggleRow("arrow.up.and.down.and.arrow.left.and.right", L.t("touch_scroll_fling"),
                      hint: L.t("touch_scroll_fling_desc"), on: app.settings.touchScrollFling) {
                app.settings.touchScrollFling.toggle()
            }
        }
    }

    // 声音与画质（原来「声音」「麦克风」「画质」三颗按钮合成这一颗）：
    // 三段：声音（麦克风 / 音画同步+缓冲；播放开关在主栏那行「声音」，这里不再重复）→ 画质（五档预设 + 帧率/分辨率/码率常显）→ 编码（自动 + 各格式一行分段）。
    // 每一行都用 1 级菜单那副骨架（rowLine：图标 22 / 文字 15pt / 左 18 右 14 / 行高 50），
    // 分段控件挂在同一行下面、左边缘缩进 54 对齐文字：两级翻页时行距、图标、字号、缩进都不变。
    // 面板里不再出现打勾：开关就是开关、互斥就是分段、点一下就执行的就是 ›。长说明一律收进行内 ⓘ（点按弹提示），
    // 只有选中的档位下面留一行摘要（如「1080p · 60 fps · 4 Mbps」）。低频三项（自适应分辨率 / 高分辨率补屏 /
    // 适配当前画面）折进「更多（高级）」，默认收起 —— 和桌面端、安卓端同一套形态与顺序。
    private var audio: some View {
        VStack(spacing: 0) {
            // 「播放对方的声音」不在这一页重复：主栏那行「声音」就是同一个开关（Android 同样只在分类页留一份）
            // 麦克风：把本机的麦克风送给对方（对方不支持、或只看不控时不显示）
            if session.micState != nil, !session.viewOnly {
                toggleRow("mic", L.t("menu_mic"), hint: L.t("mic_row_desc"), on: session.micOn) {
                    session.setMic(!session.micOn)
                }
            }
            toggleRow("waveform.path", L.t("av_sync"), hint: L.t("av_sync_desc"), on: session.avSyncOn) {
                session.setAvSync(!session.avSyncOn)
            }
            if session.avSyncOn { bufferRow }

            listDivider

            // 画质：只有五档预设（不再有第 6 档「自定义」）。说明不再是每档两行，只给选中的那一档留一行摘要
            let presetIdx = Preset.allCases.firstIndex { Preset.match(session.quality) == $0 } ?? -1
            presetRow(selected: presetIdx)
            // 帧率 / 分辨率上限 / 码率三项常显：原先只在「自定义」里，最常调的一项藏得太深
            fpsRow
            customLines

            listDivider

            // 编码：自动 + 各可用格式
            let usable = session.usableCodecs
            let auto = app.settings.codec.isEmpty || !usable.contains(where: { $0.wire == app.settings.codec })
            let codecLabels = [L.t("codec_auto_value", usable.first?.short ?? "H.264")] + usable.map(\.label)
            let codecSel = auto
                ? 0
                : (usable.firstIndex(where: { $0.wire == session.quality.codec.wire }).map { $0 + 1 } ?? 0)
            segRow("cpu", L.t("group_codec"), hint: L.t("codec_desc"), labels: codecLabels, selected: codecSel,
                   columns: min(3, max(1, codecLabels.count))) { k in
                if k == 0 { session.setCodec(nil) } else { session.setCodec(usable[k - 1]) }
            }

            listDivider

            // 手机上一转屏就得用它重报尺寸：常显一项，不折进「更多」里
            if UIDevice.current.userInterfaceIdiom == .phone {
                item("rectangle.arrowtriangle.2.inward", L.t("fit_now")) { session.fitViewport() }
            }
            item("slider.horizontal.3", L.t("more_advanced"), chevron: true, expanded: advancedOpen) {
                withAnimation(.snappy(duration: 0.22, extraBounce: 0)) { advancedOpen.toggle() }
            }
            if advancedOpen {
                // 控制端的开关（记在设置里，见 AppSettings.adaptiveRes）：对方补屏用的虚拟显示器按本机屏幕大小建
                toggleRow("rectangle.inset.filled", L.t("adaptive_res"), hint: L.t("adaptive_res_desc"),
                          on: app.settings.adaptiveRes) {
                    app.settings.adaptiveRes.toggle()
                    session.pushAdaptive()
                }
                // 补屏清不清楚由用户定（见 AppSettings.hidpi）：2 倍屏字大又清楚，但不是每块屏都吃得消
                toggleRow("sparkles", L.t("hidpi"), hint: L.t("hidpi_desc"), on: app.settings.hidpi) {
                    app.settings.hidpi.toggle()
                    session.hidpiChanged()
                }
            }
            if let e = session.encoder {
                Text(L.t("encoder_info", e.codec.label, e.width, e.height, e.name, e.hardware ? L.t("hardware") : L.t("software")))
                    .font(.caption2)
                    .foregroundStyle(inkFaint)
                    .lineLimit(1)
                    .minimumScaleFactor(0.7)
                    .padding(.leading, 54)
                    .padding(.trailing, 14)
                    .padding(.top, 2)
                    .padding(.bottom, 6)
            }
        }
    }

    /// 行内 ⓘ：点一下就**在这一行下面**摊开说明（再点收起），不再走顶部提示条 ——
    /// 提示条是另一层宿主，面板展开时压在面板底下，点了看不见
    private func hintButton(_ text: String) -> some View {
        let open = hintOpen == text
        return Button {
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
            withAnimation(.snappy(duration: 0.2, extraBounce: 0)) { hintOpen = open ? nil : text }
        } label: {
            Image(systemName: open ? "info.circle.fill" : "info.circle")
                .font(.system(size: 13, weight: .regular))
                .foregroundStyle(open ? ink : inkSub)
                .frame(width: 22, height: 22)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(text)
    }

    /// 展开中的说明：贴在那一行下面，字号跟摘要同一套，自动换行（说明都比较长）
    @ViewBuilder
    private func hintText(_ text: String) -> some View {
        if hintOpen == text {
            Text(text)
                .font(.caption2)
                .foregroundStyle(inkSub)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.bottom, 3)
                .transition(.opacity)
        }
    }

    /// 画质那一行：只有五档预设（第 6 档「自定义」已去掉，要细调就用下面常显的三项）。
    /// 点预设就换档；当前值对不上任何预设时五档都不选中，摘要那行按当前值写
    private func presetRow(selected presetIdx: Int) -> some View {
        let names = Preset.allCases.map { L.t("preset_\($0.rawValue)") }
        return segRow("wand.and.stars", L.t("group_picture"), labels: names, selected: presetIdx,
                      columns: min(3, names.count), caption: qualityCaption(presetIdx)) { k in
            let p = Preset.allCases[k]
            // 换预设不动格式的选择方式：手动选的就还是手动选的
            var q = p.quality(session.quality.codec)
            q.manualCodec = session.quality.manualCodec
            session.setQuality(q)
            app.settings.preset = p.rawValue
        }
    }

    /// 帧率：最常调的一项，放在预设下面常显（不再只在「自定义」里出现）。
    /// 改帧率和在「自定义」里改是同一条路径：其余两项原样带着
    private var fpsRow: some View {
        let values = [60, 90, 120]
        return segRow("speedometer", L.t("quality_fps"), labels: values.map { "\($0)" },
                      selected: values.firstIndex(of: session.quality.fps) ?? -1,
                      columns: values.count) { k in
            applyCustom(fps: values[k])
        }
    }

    /// 手动细调的三项之两：分辨率上限 / 码率（帧率在上面单独一行），改哪项发哪项，其余保持当前值。
    /// 原来这三项藏在画质第 6 档「自定义」里，现在一律常显
    private var customLines: some View {
        let resValues = [720, 1080, 1440, 0]
        let rateValues = [1200, 4000, 8000, 16000, 30000]
        return VStack(spacing: 0) {
            segRow("aspectratio", L.t("quality_res"),
                   labels: ["720p", "1080p", "1440p", L.t("quality_res_original")],
                   selected: resValues.firstIndex(of: session.quality.maxShort) ?? -1,
                   columns: resValues.count) { k in
                applyCustom(maxShort: resValues[k])
            }
            segRow("chart.bar", L.t("quality_kbps"), labels: ["1.2", "4", "8", "16", "30"],
                   selected: rateValues.firstIndex(of: session.quality.kbps) ?? -1,
                   columns: rateValues.count) { k in
                applyCustom(kbps: rateValues[k])
            }
        }
    }

    /// 手动改一项：其余值原样带着，编码格式的选择方式也不动
    private func applyCustom(fps: Int? = nil, kbps: Int? = nil, maxShort: Int? = nil) {
        let cur = session.quality
        var q = Quality(fps: fps ?? cur.fps, kbps: kbps ?? cur.kbps,
                        maxShort: maxShort ?? cur.maxShort, adaptive: cur.adaptive, codec: cur.codec)
        q.manualCodec = cur.manualCodec
        session.setQuality(q)
    }

    /// 选中档的摘要：对上预设就报预设档位，对不上就是把当前三项值列出来
    private func qualityCaption(_ presetIdx: Int) -> String {
        if presetIdx >= 0 { return L.t("preset_\(Preset.allCases[presetIdx].rawValue)_desc") }
        let q = session.quality
        let res = q.maxShort == 0 ? L.t("quality_res_original") : "\(q.maxShort)p"
        let mbps = Double(q.kbps) / 1000
        let rate = mbps >= 10 ? String(format: "%.0f Mbps", mbps) : String(format: "%.1f Mbps", mbps)
        return "\(res) · \(q.fps) fps · \(rate)"
    }

    /// 等宽胶囊分段：选中只改底色，不出现打勾
    private func segPills(_ labels: [String], selected: Int, columns: Int,
                          pick: @escaping (Int) -> Void) -> some View {
        LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 4), count: max(1, columns)), spacing: 4) {
            ForEach(labels.indices, id: \.self) { k in
                let on = k == selected
                Button {
                    UIImpactFeedbackGenerator(style: .light).impactOccurred()
                    pick(k)
                } label: {
                    Text(labels[k])
                        .font(.caption.weight(on ? .semibold : .regular))
                        .foregroundStyle(on ? ink : inkSub)
                        .lineLimit(1)
                        .minimumScaleFactor(0.7)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 5)
                        .background {
                            RoundedRectangle(cornerRadius: 7, style: .continuous)
                                .fill(Color.white.opacity(on ? 0.22 : 0.07))
                        }
                        .overlay {
                            RoundedRectangle(cornerRadius: 7, style: .continuous)
                                .strokeBorder(Color.white.opacity(on ? 0.28 : 0), lineWidth: 0.5)
                        }
                }
                .buttonStyle(.plain)
                .accessibilityLabel(labels[k])
                .accessibilityAddTraits(on ? .isSelected : [])
            }
        }
    }

    /// 同步缓冲档位：打开同步后声音多缓冲这么久（画面跟着推迟同样多，音画仍对齐）
    private var bufferRow: some View {
        segRow("timer", L.t("av_buffer"), hint: L.t("av_buffer_desc"),
               labels: AvBuffer.levelsMs.map { $0 == 0 ? L.t("av_buffer_off") : L.t("av_buffer_ms", $0) },
               selected: AvBuffer.levelsMs.firstIndex(of: session.avBufferMs) ?? 0,
               columns: AvBuffer.levelsMs.count) { k in
            session.setAvBufferMs(AvBuffer.levelsMs[k])
        }
    }

    // 键盘与输入（对齐 Android `KeyboardCategoryPage`，顺序一致）：
    // 双击浮标开关键盘 → 剪贴板 → 快捷键。以前剪贴板虽然有页却没有入口、快捷键单独一页，
    // 现在并成一页；对方给了系统操作就只列它，没给才用按系统预设的组合
    private var keyboard: some View {
        VStack(spacing: 0) {
            toggleRow("hand.tap.fill", L.t("double_tap_keyboard"), hint: L.t("double_tap_keyboard_desc"),
                      on: app.settings.doubleTapKeyboard) {
                app.settings.doubleTapKeyboard.toggle()
            }
            listDivider
            clipboardRows
            if !combos.isEmpty || !(session.hello?.actions?.isEmpty ?? true) {
                listDivider
                shortcutRows
            }
        }
    }

    // 快捷键：对方提供的能力 + 按系统给的常用组合
    private var shortcutRows: some View {
        VStack(spacing: 0) {
            if let list = session.hello?.actions, !list.isEmpty {
                ForEach(list, id: \.self) { a in
                    item("bolt.fill", L.t("action_\(a.rawValue)")) {
                        session.system(a)
                        page = nil
                    }
                }
            }
            ForEach(combos, id: \.0) { key, codes in
                item("command", L.t(key)) {
                    session.input(Input.chord(codes))
                    page = nil
                }
            }
        }
    }

    private var combos: [(String, [String])] {
        switch session.os {
        case .mac:
            return [("combo_cmd_tab", ["MetaLeft", "Tab"]), ("combo_spotlight", ["MetaLeft", "Space"]),
                    ("combo_mission_control", ["ControlLeft", "ArrowUp"]), ("combo_cmd_w", ["MetaLeft", "KeyW"]),
                    ("combo_cmd_q", ["MetaLeft", "KeyQ"]), ("combo_force_quit", ["MetaLeft", "AltLeft", "Escape"]),
                    ("combo_lock_mac", ["ControlLeft", "MetaLeft", "KeyQ"]), ("combo_screenshot_mac", ["MetaLeft", "ShiftLeft", "Digit5"]),
                    ("combo_copy_mac", ["MetaLeft", "KeyC"]), ("combo_paste_mac", ["MetaLeft", "KeyV"]), ("combo_undo_mac", ["MetaLeft", "KeyZ"])]
        case .android, .ios:
            return []
        default:
            return [("combo_ctrl_alt_del", ["ControlLeft", "AltLeft", "Delete"]), ("combo_alt_tab", ["AltLeft", "Tab"]),
                    ("combo_win", ["MetaLeft"]), ("combo_win_d", ["MetaLeft", "KeyD"]), ("combo_win_e", ["MetaLeft", "KeyE"]),
                    ("combo_win_l", ["MetaLeft", "KeyL"]), ("combo_alt_f4", ["AltLeft", "F4"]),
                    ("combo_task_manager", ["ControlLeft", "ShiftLeft", "Escape"]), ("combo_copy", ["ControlLeft", "KeyC"]),
                    ("combo_paste", ["ControlLeft", "KeyV"]), ("combo_undo", ["ControlLeft", "KeyZ"]), ("combo_print_screen", ["PrintScreen"])]
        }
    }

    // 剪贴板：把手机上的文字发过去，或者直接打过去
    private var clipboardRows: some View {
        VStack(spacing: 0) {
            item("doc.on.clipboard", L.t("clipboard_send"), sub: L.t("clipboard_send_desc")) {
                guard let text = UIPasteboard.general.string, !text.isEmpty else {
                    app.show(L.t("clipboard_empty"))
                    return
                }
                session.sendClipboard(text)
                app.show(L.t("clipboard_sent"))
                page = nil
            }
            item("keyboard", L.t("clipboard_type"), sub: L.t("clipboard_type_desc")) {
                guard let text = UIPasteboard.general.string, !text.isEmpty else {
                    app.show(L.t("clipboard_empty"))
                    return
                }
                session.typeText(text)
                page = nil
            }
        }
    }

    // 显示器：对方有多块屏时才能切
    @ViewBuilder
    private var displays: some View {
        if session.displays.count > 1 {
            VStack(spacing: 2) {
                ForEach(session.displays) { d in
                    item("display",
                         d.name.isEmpty ? L.t("display_n", d.index + 1) : d.name,
                         sub: "\(d.width)×\(d.height)\(d.primary ? " · " + L.t("display_primary") : "")",
                         check: d.index == session.currentDisplay) {
                        session.selectDisplay(d.index)
                    }
                }
            }
        } else {
            Text(L.t("menu_displays"))
                .font(.caption)
                .foregroundStyle(inkFaint)
                .padding(14)
        }
    }


    /// 行骨架（1 级与 2 级菜单共用同一套，所以两级看起来是一件东西）：
    /// 左侧 22pt 图标只上色、没有底色块，中间标题（可带一行副标题），右侧留给控件或箭头。
    /// 尺寸照 Android `MenuListRow`：行高 50、左内边距 18、右内边距 14、图标与文字间距 14
    /// （文字左边缘 = 18 + 22 + 14 = 54，正好也是分组线、分段控件的左缩进）。
    private func rowLine<Trailing: View>(_ icon: String, _ title: String, sub: String? = nil,
                                         hint: String? = nil, on: Bool = false, danger: Bool = false,
                                         @ViewBuilder trailing: () -> Trailing) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 14) {
                Image(systemName: icon)
                    .font(.system(size: 22, weight: .regular))
                    .frame(width: 22, height: 22)
                    // 激活态整行强调色；危险行（断开）图标与文字一起变红；其余一律亮色。
                    // 不用灰色表示「关」——灰在玻璃上暗到快看不见
                    .foregroundStyle(danger ? Theme.bad : (on ? Theme.c3 : ink))
                VStack(alignment: .leading, spacing: 1) {
                    Text(title)
                        .font(.system(size: 15, weight: .medium))
                        .foregroundStyle(danger ? Theme.bad : (on ? Theme.c3 : ink))
                        .lineLimit(1)
                    if let sub {
                        Text(sub)
                            .font(.system(size: 11))
                            .foregroundStyle(inkSub)
                            .lineLimit(1)
                    }
                }
                // ⓘ 紧贴标题：说明属于这一行，右边留给控件
                if let hint { hintButton(hint) }
                Spacer(minLength: 6)
                trailing()
            }
            .padding(.leading, 18)
            .padding(.trailing, 14)
            .frame(height: 50)
            .contentShape(Rectangle())
            if let hint {
                hintText(hint)
                    .padding(.leading, 54)
                    .padding(.trailing, 14)
                    .padding(.bottom, 6)
            }
        }
        // 玻璃更透之后，靠一层很淡的投影把图标文字从明亮的远程画面里托出来
        .shadow(color: .black.opacity(0.38), radius: 1.2, y: 0.5)
    }

    /// 菜单里的一行（可点）：右侧可选箭头或打勾。`on` 是激活态（声音开着、当前这块屏）：
    /// 整行换成强调色，对应 Android 里把一行染成 primary。
    private func item(_ icon: String, _ title: String, sub: String? = nil, on: Bool = false,
                      danger: Bool = false, chevron: Bool = false, expanded: Bool = false,
                      check: Bool = false, action: @escaping () -> Void) -> some View {
        Button {
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
            action()
        } label: {
            rowLine(icon, title, sub: sub, on: on, danger: danger) {
                if chevron {
                    Image(systemName: "chevron.right")
                        .font(.system(size: 11, weight: .semibold))
                        // 箭头与左侧行图标同色（都用 ink）：用淡色在玻璃上暗到快看不见
                        .foregroundStyle(ink)
                        // 「更多」展开时箭头转成朝下，收起时朝右
                        .rotationEffect(.degrees(expanded ? 90 : 0))
                } else if check {
                    Image(systemName: "checkmark")
                        .font(.system(size: 12, weight: .bold))
                        .foregroundStyle(ink)
                }
            }
        }
        .buttonStyle(.plain)
        .accessibilityLabel(title)
    }

    /// 一行开关：和 1 级同一副行骨架，右侧是系统开关。标题、副标题与开关都能点，语义一致
    private func toggleRow(_ icon: String, _ title: String, hint: String? = nil, on: Bool,
                           action: @escaping () -> Void) -> some View {
        Button {
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
            action()
        } label: {
            rowLine(icon, title, hint: hint) {
                Toggle("", isOn: Binding(get: { on }, set: { _ in action() }))
                    .labelsHidden()
                    .controlSize(.mini)
                    .accessibilityLabel(title)
            }
        }
        .buttonStyle(.plain)
        .accessibilityLabel(title)
        .accessibilityAddTraits(on ? .isSelected : [])
    }

    /// 分段行（2 级里的互斥选项）：上半行和 1 级同一个骨架（图标 + 标题 + 可选 ⓘ），
    /// 分段控件挂在下面、左边缘对齐文字（缩进 54），再下面是可选的摘要
    private func segRow(_ icon: String, _ title: String, hint: String? = nil,
                        labels: [String], selected: Int, columns: Int, caption: String? = nil,
                        pick: @escaping (Int) -> Void) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 14) {
                Image(systemName: icon)
                    .font(.system(size: 22, weight: .regular))
                    .frame(width: 22, height: 22)
                    .foregroundStyle(ink)
                Text(title)
                    .font(.system(size: 15, weight: .medium))
                    .foregroundStyle(ink)
                    .lineLimit(1)
                if let hint { hintButton(hint) }
                Spacer(minLength: 6)
            }
            .padding(.leading, 18)
            .padding(.trailing, 14)
            .frame(height: 44)
            .shadow(color: .black.opacity(0.38), radius: 1.2, y: 0.5)

            VStack(alignment: .leading, spacing: 5) {
                segPills(labels, selected: selected, columns: columns, pick: pick)
                if let caption {
                    Text(caption)
                        .font(.caption2)
                        .foregroundStyle(inkFaint)
                        .lineLimit(1)
                        .minimumScaleFactor(0.75)
                        .shadow(color: .black.opacity(0.34), radius: 1, y: 0.5)
                }
                if let hint { hintText(hint) }
            }
            .padding(.leading, 54)
            .padding(.trailing, 14)
            .padding(.bottom, 8)
        }
    }
}

enum OrbPage: String {
    case audio, keyboard, displays, mouseTouch
}

/// 卡片内容区：高度 = min(内容自然高度 h, 预算 room)。h ≤ room 就是内容高度（顶部紧贴标题行、不留白）；
/// h > room 才封顶成 room 并换成卡片内滚动 —— 「内容超高必须能滚」和「不留白」两件事同时成立。
///
/// 为什么不用 `ViewThatFits`：它判断「放不放得下」用的是**父级提议的高度**，横屏走并排分支时提议就是整屏，
/// 主栏 20 项这种必然超预算的内容在它眼里「放得下」，于是选自然高度分支 —— 卡片伸出屏幕还不能滚。
///
/// 也不用任何 `.frame(maxHeight:)` 弹性上限：弹性 frame 的自身高度取「提议值（超上限才截断）」，
/// 不会缩到内容高度，正是反复出现的「卡片=可用高度、内容贴顶、下方大片空白」的根因。
///
/// 所以高度显式定：先在 background 里放一份 `hidden()` 的内容副本量出自然高度 h
/// （副本用 `fixedSize` 钉住竖直理想高度、宽度与真实内容一致，且作为 background 完全不参与布局），
/// 拿到 h 之后：
/// - h ≤ room：内容按自然高度铺开（`frame(height: h)` 定值，不是弹性上限）；
/// - h > room：`ScrollView` + `frame(height: room)`，顶部对齐、可滚动。
/// 首帧还没量到 h 时先按内容自然高度渲染（宁可一帧略微溢出，也不退回 `room` 留白）。
private struct OrbFitScroll<Content: View>: View {
    let maxHeight: CGFloat
    /// 卡片里滚动内容之外固定占掉的高度（面板标题栏），先从头寸预算里扣掉
    var overhead: CGFloat = 0
    @ViewBuilder var content: () -> Content

    /// 量到的内容自然高度；0 表示还没量到（首帧 / 内容刚好为空）
    @State private var natural: CGFloat = 0

    private var room: CGFloat { max(44, maxHeight - overhead) }

    var body: some View {
        Group {
            if natural > room {
                // h > room：封顶成 room，并在卡片里滚动（内容超高必须能滚）
                ScrollView(.vertical, showsIndicators: false) {
                    content()
                }
                // 浮层整体 `.ignoresSafeArea()`，但里面的 ScrollView 还是会自己按安全区再避让一次，
                // 滚动内容顶部凭空多出约一行半（面板顶部那块说不清来历的空白）。
                // contentMargins 只清内容边距、清不掉这层安全区，所以让 ScrollView 自己也忽略安全区，
                // 再由下面的 `.frame(height:)` 把高度钉回预算 —— 顺序不能换，先忽略再钉高。
                .contentMargins(.vertical, 0, for: .scrollContent)
                .defaultScrollAnchor(.top)
                .scrollBounceBehavior(.basedOnSize)
                .ignoresSafeArea(.container, edges: .vertical)
                .frame(height: room, alignment: .top)
            } else {
                // h ≤ room（含首帧还没量到）：内容多高就多高，上下都不留空。
                content()
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(height: natural > 0 ? natural : nil, alignment: .top)
            }
        }
        // 高度探针：隐藏的内容副本，只用来量自然高度，作为 background 不参与上面的布局。
        // 副本比可见内容高（内容超高时）也绝不能挡点击、不能被读屏念第二遍，所以关掉命中测试与无障碍。
        .background(alignment: .top) {
            content()
                .fixedSize(horizontal: false, vertical: true)
                .hidden()
                .allowsHitTesting(false)
                .accessibilityHidden(true)
                .background {
                    GeometryReader { g in
                        Color.clear.preference(key: OrbContentHeightKey.self, value: g.size.height)
                    }
                }
        }
        .onPreferenceChange(OrbContentHeightKey.self) { h in
            // 内容高度变化（切页、「更多」展开）时跟着走；同值不写回，避免布局来回抖动
            if h > 0, abs(h - natural) > 0.5 { natural = h }
        }
        .animation(.snappy(duration: 0.24, extraBounce: 0), value: room)
        .animation(.snappy(duration: 0.24, extraBounce: 0), value: natural)
    }
}

/// `OrbFitScroll` 量内容自然高度用的 preference（隐藏副本把自己高度往上抛）
private struct OrbContentHeightKey: PreferenceKey {
    static var defaultValue: CGFloat = 0
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) {
        value = max(value, nextValue())
    }
}

/// 悬浮球在屏幕上的位置（球贴在左边还是右边、球心的高度、安全区）：球被拖动或转屏后刷新，浮层跟着重排
final class OrbAnchor: ObservableObject {
    @Published var y: CGFloat = 0
    /// 球心横坐标与球半径：浮层按它贴到球的里侧，球拖到哪里浮层就跟到哪里
    @Published var x: CGFloat = 0
    @Published var radius: CGFloat = 23
    @Published var right = true
    @Published var top: CGFloat = 0
    @Published var bottom: CGFloat = 0
    /// 横屏时的左右安全区（刘海 / 圆角那一侧）：浮层整体 `.ignoresSafeArea()`，胶囊两端要按它让开
    @Published var leading: CGFloat = 0
    @Published var trailing: CGFloat = 0
}
