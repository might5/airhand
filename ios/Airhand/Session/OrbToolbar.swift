import SwiftUI
import UIKit

/// 悬浮球旁的操作层：主栏是 iOS 家庭 App 长按控件弹出的那种整块圆角卡片 + 纵向列表行，
/// 点开某一行在里侧 / 上下弹出二级面板。
///
/// 和桌面版专注模式的悬浮球同一套交互：点球叫出 / 收起，拖球时收起，点画面空白处收起。
/// 原来那张整页弹出的菜单（`SessionMenu`）不再使用，功能和子页面都收进这里。
struct OrbToolbar: View {
    let app: AppModel
    @Bindable var session: RemoteSession
    let ui: SessionUIState
    @ObservedObject var anchor: OrbAnchor
    let actions: SessionMenuActions
    @State private var page: OrbPage?
    /// 「更多」就地展开：条目直接长在主栏卡片里（排在「更多」行下方），不再另弹一块面板
    @State private var moreOpen = false
    /// 量出来的整组高度：用来把它整体夹进屏幕
    @State private var groupHeight: CGFloat = 0
    @Environment(\.verticalSizeClass) private var vSize
    /// 设置 → 辅助功能 → 显示与文字大小 → 降低透明度：开启时卡片改实色，不再透出远程画面
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    /// 设置 → 辅助功能 → 显示与文字大小 → 增强对比度：开启时文字图标提亮、分隔线与描边加深
    @Environment(\.accessibilityContrast) private var contrast

    private var computer: Bool { !session.os.isPhone }

    /// 当前是不是横屏：iPhone 横屏时纵向 size class 是 compact（iPad / 竖屏都是 regular）
    private var landscape: Bool { vSize == .compact }

    var body: some View {
        GeometryReader { geo in
            ZStack(alignment: .topLeading) {
                // 点画面空白处收起（下层的远程画面这一下不响应，和桌面端点球收起一致）
                Color.clear
                    .contentShape(Rectangle())
                    .onTapGesture { actions.close() }

                group(geo)
                // 量一下整组实际高度：只有知道多高，才能把它整体挪进屏幕里
                .background {
                    GeometryReader { g in
                        Color.clear.preference(key: OrbGroupHeightKey.self, value: g.size.height)
                    }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .onPreferenceChange(OrbGroupHeightKey.self) { groupHeight = $0 }
                .offset(x: xOffset(geo), y: yOffset(geo))
            }
        }
        .ignoresSafeArea()
        .preferredColorScheme(.dark)
        .animation(.snappy(duration: 0.28, extraBounce: 0.08), value: page)
        // 「更多」展开 / 收起：卡片高度变化、整组跟着往上挪，跟二级面板同一套动画
        .animation(.snappy(duration: 0.28, extraBounce: 0.08), value: moreOpen)
        .animation(.easeOut(duration: 0.16), value: anchor.right)
    }

    /// 屏幕可用高度（扣掉上下安全区与边距）
    private func limit(_ geo: GeometryProxy) -> CGFloat {
        max(180, geo.size.height - anchor.top - anchor.bottom - 16)
    }

    // 主栏一列列表行、二级面板最宽 292、两者间距 8
    private let barWidth: CGFloat = 212
    private let gap: CGFloat = 8
    private let margin: CGFloat = 8
    /// 面板标题栏固定占掉的高度（上 10 + 关闭按钮 26 + 下 2）：算面板内容预算时先扣掉它
    private let panelHeaderHeight: CGFloat = 38

    // ───────────── 悬浮菜单玻璃 / 可读性的可调参数（只在这里调） ─────────────
    /// 踩过的坑：`Glass.regular.tint(c)` 里颜色的 alpha 只决定「着色浓淡」，
    /// 并不控制系统玻璃本身的厚度 / 不透明度——所以把染色 0.5 降到 0.3，实机看不出任何变化。
    /// 现在透明度交回系统：iOS 26 的 Liquid Glass 自身会跟随
    /// 「设置 → 辅助功能 → 显示与文字大小 → 降低透明度 / 增强对比度」，这里不再手写 opacity
    /// 把系统行为削平（之前 `body: 0.62` 那一层 opacity 就是这么把系统效果压掉的）。
    /// 「降低透明度」开启时整块卡片直接改实色兜底（见 `card`），完全不透出远程画面。
    private enum OrbGlass {
        /// 卡片染色浓度（只影响着色深浅，不影响玻璃厚度）
        static let tint: Double = 0.30
        /// iOS 26 是否用 `Glass.clear` 薄变体（更透、更吃背景）。默认 regular：有底、文字可读
        static let clearVariant: Bool = false
        /// 「降低透明度」开启时的实色卡片：底色 + 描边（描边在增强对比度时再加粗加深）
        static let solidFill: Color = Theme.card
    }

    // ── 跟随系统辅助功能的配色 ──
    /// 是否处于「增强对比度」
    private var strong: Bool { contrast == .increased }
    /// 主文字 / 行图标：默认 Theme.text（亮色），增强对比度提到纯白
    private var ink: Color { strong ? .white : Theme.text }
    /// 次级文字（面板标题、开关状态值）
    private var inkSub: Color { strong ? Theme.text : Theme.sub }
    /// 弱文字（说明、箭头、关闭按钮）
    private var inkFaint: Color { strong ? Theme.sub : Theme.faint }
    /// 分隔线与卡片描边：增强对比度时更亮更实
    private var hairline: Color { strong ? Color.white.opacity(0.28) : Theme.stroke }
    /// 实色卡片的描边（实色底上比分隔线要亮一点，否则边界看不出来）
    private var edge: Color { strong ? Color.white.opacity(0.34) : Color.white.opacity(0.12) }

    /// 竖屏窄屏：左右并排塞不下（球 + 主栏 + 面板一摆就顶满屏宽，只能压住球），
    /// 改成上下弹——竖向空间长得多
    private func stacked(_ geo: GeometryProxy) -> Bool {
        geo.size.width < 640 && geo.size.height > geo.size.width
    }

    /// 面板宽度和主栏一样宽（之前最宽放到 292，弹出来比主栏胖一圈，很难看）。
    /// 只在屏幕实在塞不下时才跟着收，保证整组（主栏 + 间距 + 面板）连同两侧边距都进屏幕
    private func panelWidth(_ geo: GeometryProxy) -> CGFloat {
        let cap = stacked(geo) ? geo.size.width - margin * 2 - 16 : geo.size.width - barWidth - gap - margin * 2
        return min(barWidth, max(150, cap))
    }

    /// 上下弹时主栏和面板同宽、左边缘对齐才好看
    private func columnWidth(_ geo: GeometryProxy) -> CGFloat {
        max(barWidth, page == nil ? barWidth : panelWidth(geo))
    }

    private func groupWidth(_ geo: GeometryProxy) -> CGFloat {
        if stacked(geo) { return columnWidth(geo) }
        return page == nil ? barWidth : barWidth + gap + panelWidth(geo)
    }

    /// 上下弹时到底能有多高：球上方或下方能让出来的那段空间（留一点余量给球本身）
    private func stackedRoom(_ geo: GeometryProxy) -> CGFloat {
        let above = anchor.y - anchor.radius - 6 - (anchor.top + margin)
        let below = (geo.size.height - anchor.bottom - margin) - (anchor.y + anchor.radius + 6)
        let room = anchor.y > geo.size.height / 2 ? above : below
        return max(280, min(room, limit(geo)))
    }

    /// 卡片背景：只做「一层底垫在内容后面」，不再套 GlassEffectContainer / 挂 glassEffectID。
    ///
    /// 之前为了两块玻璃融合把整组内容包进 GlassEffectContainer 并挂 glassEffectID，实机上玻璃层被提到了
    /// 内容之上：面板只剩一块磨砂板，里面的文字图标全被压在底下糊掉。这几层现在拿掉，玻璃回归普通背景层。
    /// 三条分支：①「降低透明度」开启 → 实色兜底；②iOS 26 → 系统 Liquid Glass（自身跟随辅助功能设置）；
    /// ③老系统 → GlassSurface 材质兜底。
    @ViewBuilder
    private func card<S: InsettableShape>(_ shape: S) -> some View {
        if reduceTransparency {
            solidCard(shape)
        } else {
            #if compiler(>=6.2)
                if #available(iOS 26.0, *) {
                    liquidGlass(shape)
                } else {
                    legacyGlass(shape)
                }
            #else
                legacyGlass(shape)
            #endif
        }
    }

    /// 「降低透明度」：不铺玻璃，直接满不透明实色底 + 细描边，卡片背后的远程画面一点都不透
    /// （描边在「增强对比度」下加粗加深，保证边界在实色上也看得清）
    private func solidCard<S: InsettableShape>(_ shape: S) -> some View {
        shape
            .fill(OrbGlass.solidFill)
            .overlay {
                shape.strokeBorder(edge, lineWidth: strong ? 1 : 0.75)
            }
    }

    #if compiler(>=6.2)
        /// iOS 26 液态玻璃：regular 变体（有底、文字可读）。
        /// 不再手写 opacity —— 系统 Liquid Glass 自身跟随「降低透明度 / 增强对比度」，
        /// 手动淡出只会把系统行为削平；要整体更透就换 `OrbGlass.clearVariant`。
        @available(iOS 26.0, *)
        private func liquidGlass<S: InsettableShape>(_ shape: S) -> some View {
            let glass: Glass = OrbGlass.clearVariant
                ? Glass.clear.tint(Theme.card.opacity(OrbGlass.tint))
                : Glass.regular.tint(Theme.card.opacity(OrbGlass.tint))
            return Color.clear.glassEffect(glass, in: shape)
        }
    #endif

    /// 老系统兜底：材质 + 染色 + 高光描边（材质本身也会跟随「降低透明度」）
    private func legacyGlass<S: InsettableShape>(_ shape: S) -> some View {
        GlassSurface(shape, tint: Theme.card.opacity(0.5))
    }

    /// 整组布局：竖屏窄屏上下弹（球在下半屏就往上弹，在上半屏就往下弹），宽屏依旧左右并排。
    /// 上下弹只占一列宽度，怎么拖都不会被球压住。
    @ViewBuilder
    private func group(_ geo: GeometryProxy) -> some View {
        if stacked(geo) {
            let w = columnWidth(geo)
            let room = stackedRoom(geo) - gap
            // 只有主栏时把可用高度全给它（「更多」就地展开要地方）；同时有二级面板才按 54 / 40 分
            let barRoom = page == nil ? room : room * 0.54
            VStack(spacing: gap) {
                if anchor.y > geo.size.height / 2 {
                    secondary(geo, width: w, maxHeight: room * 0.40)
                    bar(width: w, maxHeight: barRoom)
                } else {
                    bar(width: w, maxHeight: barRoom)
                    secondary(geo, width: w, maxHeight: room * 0.40)
                }
            }
        } else {
            HStack(alignment: .center, spacing: gap) {
                if anchor.right {
                    secondary(geo, width: panelWidth(geo), maxHeight: limit(geo))
                    bar(width: barWidth, maxHeight: limit(geo))
                } else {
                    bar(width: barWidth, maxHeight: limit(geo))
                    secondary(geo, width: panelWidth(geo), maxHeight: limit(geo))
                }
            }
        }
    }

    /// 水平位置：上下弹时以球心为中心夹进屏幕；并排时贴着球往屏幕里侧展开
    /// （球在右侧整组落球左边，球在左侧落球右边，里侧放不下才退回另一侧），
    /// 最后无论如何都夹在 [margin, 屏宽-margin] 里
    private func xOffset(_ geo: GeometryProxy) -> CGFloat {
        let w = min(groupWidth(geo), geo.size.width - margin * 2)
        let maxLeft = max(margin, geo.size.width - w - margin)

        if stacked(geo) {
            let left = min(max(anchor.x - w / 2, margin), maxLeft)
            return left + w / 2 - geo.size.width / 2
        }

        let gapToBall: CGFloat = 6
        let atLeft = anchor.x - anchor.radius - gapToBall - w
        let atRight = anchor.x + anchor.radius + gapToBall

        let fitsLeft = atLeft >= margin && atLeft <= maxLeft
        let fitsRight = atRight >= margin && atRight <= maxLeft

        let x: CGFloat
        if anchor.right {
            x = fitsLeft ? atLeft : (fitsRight ? atRight : atLeft)
        } else {
            x = fitsRight ? atRight : (fitsLeft ? atLeft : atRight)
        }
        return min(max(x, margin), maxLeft) + w / 2 - geo.size.width / 2
    }

    /// 垂直位置：上下弹时整块贴在球的上方 / 下方，跟球彻底错开；
    /// 并排时贴着球心居中，会顶出上下安全区就整体往里挪
    private func yOffset(_ geo: GeometryProxy) -> CGFloat {
        let h = groupHeight
        let top = anchor.top + margin
        let bottom = geo.size.height - anchor.bottom - margin
        let half = h > 0 ? h / 2 : 0

        if stacked(geo) {
            if anchor.y > geo.size.height / 2 {
                let want = anchor.y - anchor.radius - 6 - half   // 底边贴着球的上沿
                return max(top + half, want) - geo.size.height / 2
            }
            let want = anchor.y + anchor.radius + 6 + half       // 顶边贴着球的下沿
            return min(bottom - half, want) - geo.size.height / 2
        }

        let lo = top + half
        let hi = bottom - half
        let y = lo <= hi ? min(max(anchor.y, lo), hi) : top + half
        return y - geo.size.height / 2
    }

    // ── 主栏 ──

    /// 主栏：整块圆角卡片里一串纵向列表行（iOS 家庭 App 长按图标弹出的那种），
    /// 三组之间用细分隔线断开，行与行之间不加框线、不加底色块
    private func bar(width: CGFloat, maxHeight: CGFloat) -> some View {
        OrbFitScroll(maxHeight: maxHeight) {
            VStack(spacing: 0) {
                // 组一：最高频的开关与当前画质
                if !session.viewOnly {
                    item("keyboard", L.t("menu_keyboard")) { actions.keyboard() }
                }
                item(session.audioOn ? "speaker.wave.2.fill" : "speaker.slash", L.t("menu_sound"), on: session.audioOn) {
                    session.setAudio(!session.audioOn)
                }
                // 横竖屏切换：只在手机上能转（iPad 的 rotate 是 nil，不显示这一行），图标/文案跟着当前方向走
                if let r = actions.rotate {
                    item(landscape ? "rectangle.portrait.rotate" : "rectangle.landscape.rotate",
                         landscape ? L.t("menu_to_portrait") : L.t("menu_to_landscape"),
                         action: r)
                }
                if computer {
                    item(ui.effectiveMode == "touch" ? "hand.point.up.left" : "rectangle.and.hand.point.up.left",
                         ui.effectiveMode == "touch" ? L.t("mode_touch") : L.t("mode_trackpad"),
                         on: ui.effectiveMode == "touch") {
                        actions.mode(ui.effectiveMode == "touch" ? "trackpad" : "touch")
                    }
                }
                item("sparkles.tv", L.t("menu_quality"), on: page == .quality, chevron: true) { select(.quality) }

                divider

                // 组二：要再弹一层的二级页
                if !session.viewOnly {
                    item("command", L.t("menu_shortcuts"), on: page == .shortcuts, chevron: true) { select(.shortcuts) }
                    item("doc.on.clipboard", L.t("menu_clipboard"), on: page == .clipboard, chevron: true) { select(.clipboard) }
                }
                item("ellipsis.circle", L.t("menu_more"), on: moreOpen, chevron: true, expanded: moreOpen) { toggleMore() }
                if moreOpen {
                    // 就地展开：条目直接接在「更多」行下面，后面的分组线、断开行被往下推，
                    // 整组高度变大后由 yOffset 自动上移，保证整块卡片还在屏幕里
                    more
                        .transition(.opacity)
                }

                divider

                // 组三：断开留在最外面：藏进「更多」里要点两次，容易着急
                item("rectangle.portrait.and.arrow.forward", L.t("disconnect"), danger: true) { actions.disconnect() }
            }
            .padding(6)
        }
        .frame(width: width)
        .background { card(RoundedRectangle(cornerRadius: 22, style: .continuous)) }
    }

    /// 组与组之间的细线：左端缩进 54（18 + 22 + 14，正好对齐文字左边缘），右端缩进 14
    /// 「增强对比度」下这条线要更明显（深色玻璃上 0.08 的白线会糊掉）
    private var divider: some View {
        Rectangle()
            .fill(strong ? Color.white.opacity(0.30) : Color.white.opacity(0.08))
            .frame(height: 1)
            .padding(.leading, 54)
            .padding(.trailing, 14)
    }

    private func select(_ p: OrbPage) {
        page = page == p ? nil : p
    }

    /// 「更多」就地展开 / 收起；顺便把已经开着的二级面板收掉（两块同时开着太挤）
    private func toggleMore() {
        withAnimation(.snappy(duration: 0.28, extraBounce: 0.08)) {
            let open = !moreOpen
            moreOpen = open
            if open { page = nil }
        }
    }

    /// 从展开的条目里进二级页：先把「更多」收起来，免得两套列表叠在一起
    private func show(_ p: OrbPage) {
        withAnimation(.snappy(duration: 0.28, extraBounce: 0.08)) {
            moreOpen = false
            page = p
        }
    }

    // ── 二级面板 ──

    @ViewBuilder
    private func secondary(_ geo: GeometryProxy, width: CGFloat, maxHeight: CGFloat) -> some View {
        if let p = page {
            panel(p, width: width, maxHeight: maxHeight)
                .transition(.opacity.combined(with: .scale(scale: 0.96,
                                                           anchor: stacked(geo) ? (anchor.y > geo.size.height / 2 ? .bottom : .top)
                                                                                : (anchor.right ? .trailing : .leading))))
        }
    }

    private func panel(_ p: OrbPage, width: CGFloat, maxHeight: CGFloat) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 8) {
                Text(title(p)).font(.footnote.weight(.semibold)).foregroundStyle(inkSub)
                    .shadow(color: .black.opacity(0.38), radius: 1.2, y: 0.5)
                Spacer(minLength: 0)
                Button { page = nil } label: {
                    Image(systemName: "xmark")
                        .font(.system(size: 11, weight: .bold))
                        .foregroundStyle(inkFaint)
                        .frame(width: 26, height: 26)
                        .contentShape(Circle())
                }
                .buttonStyle(.plain)
            }
            .padding(.leading, 14)
            .padding(.trailing, 6)
            .padding(.top, 10)
            .padding(.bottom, 2)

            OrbFitScroll(maxHeight: maxHeight, overhead: panelHeaderHeight) {
                content(p)
                    .padding(.horizontal, 6)
                    .padding(.bottom, 8)
            }
        }
        .frame(width: width)
        // 只是硬上限：面板永远不超预算高度，正常情况按内容收拢，够不上这条
        .frame(maxHeight: maxHeight)
        .background { card(RoundedRectangle(cornerRadius: 22, style: .continuous)) }
    }

    private func title(_ p: OrbPage) -> String {
        switch p {
        case .quality: return L.t("menu_quality")
        case .shortcuts: return L.t("menu_shortcuts")
        case .clipboard: return L.t("menu_clipboard")
        case .displays: return L.t("menu_displays")
        case .privacy: return L.t("privacy_toggle")
        }
    }

    @ViewBuilder
    private func content(_ p: OrbPage) -> some View {
        switch p {
        case .quality: quality
        case .shortcuts: shortcuts
        case .clipboard: clipboard
        case .displays: displays
        case .privacy: privacy
        }
    }

    // 画质：预设、编码器、音画同步
    private var quality: some View {
        VStack(spacing: 2) {
            ForEach(Preset.allCases) { p in
                row(L.t("preset_\(p.rawValue)"), L.t("preset_\(p.rawValue)_desc"), check: Preset.match(session.quality) == p) {
                    session.setQuality(p.quality(session.quality.codec))
                    app.settings.preset = p.rawValue
                }
            }
            Divider().overlay(hairline).padding(.vertical, 4)
            let usable = session.usableCodecs
            let auto = app.settings.codec.isEmpty || !usable.contains(where: { $0.wire == app.settings.codec })
            row(L.t("codec"), L.t("codec_auto_value", usable.first?.short ?? "H.264"), check: auto) {
                session.setCodec(nil)
            }
            ForEach(usable) { c in
                row(c.label, nil, check: !auto && session.quality.codec == c) {
                    session.setCodec(c)
                }
            }
            Divider().overlay(hairline).padding(.vertical, 4)
            row(L.t("av_sync"), L.t("av_sync_desc"), check: session.avSyncOn) {
                session.setAvSync(!session.avSyncOn)
            }
            if let e = session.encoder {
                Text(L.t("encoder_info", e.codec.label, e.width, e.height, e.name, e.hardware ? L.t("hardware") : L.t("software")))
                    .font(.caption2)
                    .foregroundStyle(inkFaint)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.horizontal, 8)
                    .padding(.top, 4)
            }
        }
    }

    // 快捷键：对方提供的能力 + 按系统给的常用组合
    private var shortcuts: some View {
        VStack(spacing: 2) {
            if let list = session.hello?.actions, !list.isEmpty {
                ForEach(list, id: \.self) { a in
                    row(L.t("action_\(a.rawValue)"), nil) {
                        session.system(a)
                        page = nil
                    }
                }
            }
            ForEach(combos, id: \.0) { key, codes in
                row(L.t(key), nil) {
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
    private var clipboard: some View {
        VStack(spacing: 2) {
            row(L.t("clipboard_send"), L.t("clipboard_send_desc")) {
                guard let text = UIPasteboard.general.string, !text.isEmpty else {
                    app.show(L.t("clipboard_empty"))
                    return
                }
                session.sendClipboard(text)
                app.show(L.t("clipboard_sent"))
                page = nil
            }
            row(L.t("clipboard_type"), L.t("clipboard_type_desc")) {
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
                    row(d.name.isEmpty ? L.t("display_n", d.index + 1) : d.name,
                        "\(d.width)×\(d.height)\(d.primary ? " · " + L.t("display_primary") : "")",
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

    // 防窥：开关 + 现在怎么样
    @ViewBuilder
    private var privacy: some View {
        if let s = session.privacyState {
            VStack(spacing: 2) {
                Button {
                    UIImpactFeedbackGenerator(style: .light).impactOccurred()
                    session.setPrivacy(!s.active)
                } label: {
                    HStack(spacing: 10) {
                        Image(systemName: s.active ? "lock.shield.fill" : "lock.shield")
                            .font(.system(size: 16, weight: .semibold))
                            .foregroundStyle(ink)
                            .frame(width: 24)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(L.t("privacy_toggle")).foregroundStyle(ink)
                            Text(hint(s)).font(.caption2).foregroundStyle(s == .failed ? Theme.bad : inkFaint)
                        }
                        Spacer(minLength: 6)
                        Text(L.t(s.active ? "on" : "off")).font(.caption).foregroundStyle(inkSub)
                    }
                    .padding(.horizontal, 8)
                    .padding(.vertical, 9)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(!s.usable)
                .opacity(s.usable ? 1 : 0.55)

                if s.usable {
                    Text(L.t("privacy_note"))
                        .font(.caption2)
                        .foregroundStyle(inkFaint)
                        .padding(.horizontal, 8)
                        .padding(.bottom, 4)
                }
            }
        } else {
            Text(L.t("session_reconnecting"))
                .font(.caption)
                .foregroundStyle(inkSub)
                .padding(14)
        }
    }

    private func hint(_ s: PrivacyState) -> String {
        let mac = session.os == .mac
        switch s {
        case .unavailable: return L.t(mac ? "privacy_unavailable_mac" : "privacy_unavailable")
        case .notAllowed: return L.t("privacy_not_allowed")
        case .starting: return L.t(mac ? "privacy_starting_mac" : "privacy_starting")
        case .on: return L.t("privacy_on")
        case .failed: return L.t("privacy_failed", session.privacyDetail ?? "—")
        case .off: return L.t(mac ? "privacy_off_mac" : "privacy_off")
        }
    }

    // 更多：其余能用的都在这儿，跟主栏同一套纵向列表行，分两组
    private var more: some View {
        VStack(spacing: 0) {
            if session.micState != nil, !session.viewOnly {
                item(session.micOn ? "mic.fill" : "mic.slash", L.t("menu_mic"), on: session.micOn) {
                    session.setMic(!session.micOn)
                }
            }
            if computer {
                item(session.mouseLock ? "lock.fill" : "lock.open", L.t("menu_mouse_lock"), on: session.mouseLock) {
                    session.mouseLock.toggle()
                }
                item("arrow.clockwise", L.t("menu_restart_capture")) {
                    UIImpactFeedbackGenerator(style: .medium).impactOccurred()
                    session.system(.restartCapture)
                    page = nil
                }
            }
            if session.privacyState != nil, !session.viewOnly {
                item("lock.shield", L.t("privacy_toggle"), on: session.privacyState?.active ?? false, chevron: true) {
                    show(.privacy)
                }
            }
            if session.displays.count > 1 {
                item("display.2", L.t("menu_displays"), on: page == .displays, chevron: true) { show(.displays) }
            }

            divider

            if computer, !session.viewOnly {
                item("gamecontroller", L.t("menu_game"), on: app.games.pref(session.code).enabled) {
                    actions.game()
                    page = nil
                }
            }
            if !session.viewOnly {
                item("doc.badge.arrow.up", L.t("menu_files")) {
                    actions.files()
                    page = nil
                }
            }
            item("arrow.down.right.and.arrow.up.left", L.t("menu_fit")) {
                actions.fit()
                page = nil
            }
            item("hand.raised", L.t("menu_help")) { actions.tips() }
            item("rectangle.portrait.and.arrow.forward", L.t("menu_minimize")) {
                actions.minimize()
                page = nil
            }
        }
    }

    /// 菜单里的一行：左侧 22pt 图标只上色、没有底色块也没有阴影，右侧可选箭头。
    /// 行高 50、水平内边距 18 / 14、图标与文字间距 14（文字左边缘 = 18 + 22 + 14 = 54）
    /// `on` 只保留作状态语义与将来恢复分色用，当前不参与配色：所有行图标一律 `Theme.text`。
    private func item(_ icon: String, _ title: String, on: Bool = false, danger: Bool = false,
                      chevron: Bool = false, expanded: Bool = false,
                      action: @escaping () -> Void) -> some View {
        Button {
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
            action()
        } label: {
            HStack(spacing: 14) {
                Image(systemName: icon)
                    .font(.system(size: 22, weight: .regular))
                    .frame(width: 22, height: 22)
                    // 图标统一取亮色（同「声音」行），不再按 on/off 变灰；
                    // 危险行只让文字变红，图标保持一致。增强对比度时提亮到纯白
                    .foregroundStyle(ink)
                Text(title)
                    .font(.system(size: 15, weight: .medium))
                    .foregroundStyle(danger ? Theme.bad : ink)
                    .lineLimit(1)
                Spacer(minLength: 6)
                if chevron {
                    Image(systemName: "chevron.right")
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundStyle(inkFaint)
                        // 「更多」展开时箭头转成朝下，收起时朝右
                        .rotationEffect(.degrees(expanded ? 90 : 0))
                }
            }
            .padding(.leading, 18)
            .padding(.trailing, 14)
            .frame(height: 50)
            .contentShape(Rectangle())
            // 玻璃更透之后，靠一层很淡的投影把图标文字从明亮的远程画面里托出来
            .shadow(color: .black.opacity(0.38), radius: 1.2, y: 0.5)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(title)
    }

    // 一行：左标题 + 可选的说明，右边打勾
    private func row(_ title: String, _ sub: String? = nil, check: Bool = false, action: @escaping () -> Void) -> some View {
        Button {
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
            action()
        } label: {
            HStack(spacing: 8) {
                VStack(alignment: .leading, spacing: 1) {
                    Text(title).font(.subheadline.weight(.medium)).foregroundStyle(ink).lineLimit(1)
                        .shadow(color: .black.opacity(0.45), radius: 1, y: 0.5)
                    if let sub {
                        Text(sub).font(.caption2).foregroundStyle(inkSub).lineLimit(2)
                            .shadow(color: .black.opacity(0.34), radius: 1, y: 0.5)
                    }
                }
                Spacer(minLength: 4)
                if check {
                    Image(systemName: "checkmark").font(.system(size: 12, weight: .bold)).foregroundStyle(ink)
                }
            }
            .padding(.horizontal, 8)
            .padding(.vertical, sub == nil ? 9 : 7)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

enum OrbPage: String {
    case quality, shortcuts, clipboard, displays, privacy
}

/// 量整组高度的 preference（子视图把自己高度往上抛，父视图据此夹取位置）
struct OrbGroupHeightKey: PreferenceKey {
    static var defaultValue: CGFloat = 0
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) {
        value = max(value, nextValue())
    }
}

/// 量卡片内容高度的 preference
private struct OrbContentHeightKey: PreferenceKey {
    static var defaultValue: CGFloat = 0
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) {
        value = max(value, nextValue())
    }
}

private extension View {
    /// 把视图自身高度抛给上层（量在背景里，不参与布局，不会撑大视图）
    func measureOrbHeight(_ height: Binding<CGFloat>) -> some View {
        background {
            GeometryReader { g in
                Color.clear.preference(key: OrbContentHeightKey.self, value: g.size.height)
            }
        }
        .onPreferenceChange(OrbContentHeightKey.self) { height.wrappedValue = $0 }
    }
}

/// 卡片内容区：内容多高卡片就多高，不再拿满可用高度把卡片撑开（竖屏时底下会空出一大截）；
/// 只有内容确实超过 maxHeight 才受限，这时固定成 maxHeight 并在卡片里滚动。
///
/// 高度由内容自己量出来再回灌给 ScrollView 的 frame：量的是滚动内容的自然高度，
/// 跟 viewport 高度无关，所以不会出现「量到的是被夹过的高度」导致的来回抖。
private struct OrbFitScroll<Content: View>: View {
    let maxHeight: CGFloat
    /// 卡片里滚动内容之外固定占掉的高度（面板标题栏），先从头寸预算里扣掉
    var overhead: CGFloat = 0
    @ViewBuilder var content: () -> Content

    @State private var contentHeight: CGFloat = 0

    private var room: CGFloat { max(44, maxHeight - overhead) }
    /// 量到之前先按上限给（跟旧行为一致，免得卡片先闪一帧 0 高度），量到后立刻按内容收拢
    private var fitted: CGFloat { contentHeight <= 0 ? room : min(contentHeight, room) }

    var body: some View {
        ScrollView(.vertical, showsIndicators: false) {
            content().measureOrbHeight($contentHeight)
        }
        .scrollBounceBehavior(.basedOnSize)
        .frame(height: fitted)
        .animation(.snappy(duration: 0.24, extraBounce: 0), value: fitted)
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
}
