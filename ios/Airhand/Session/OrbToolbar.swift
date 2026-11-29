import SwiftUI
import UIKit

/// 悬浮球旁的操作层：主栏是一列圆按钮，点开某个按钮在里侧弹出二级面板。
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
    /// 量出来的整组高度：用来把它整体夹进屏幕
    @State private var groupHeight: CGFloat = 0

    @Environment(\.verticalSizeClass) private var vSize

    private var computer: Bool { !session.os.isPhone }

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
        .animation(.easeOut(duration: 0.16), value: page)
        .animation(.easeOut(duration: 0.16), value: anchor.right)
    }

    /// 屏幕可用高度（扣掉上下安全区与边距）
    private func limit(_ geo: GeometryProxy) -> CGFloat {
        max(180, geo.size.height - anchor.top - anchor.bottom - 16)
    }

    // 主栏单列（图标 + 右侧文字）、二级面板最宽 220、两者间距 8
    private let barWidth: CGFloat = 132
    private let gap: CGFloat = 8
    private let margin: CGFloat = 8

    /// 竖屏窄屏：左右并排塞不下（球 + 主栏 + 面板一摆就顶满屏宽，只能压住球），
    /// 改成上下弹——竖向空间长得多
    private func stacked(_ geo: GeometryProxy) -> Bool {
        geo.size.width < 640 && geo.size.height > geo.size.width
    }

    /// 面板宽度跟着屏幕走：整组（主栏 + 间距 + 面板）连同两侧边距一定要塞进屏幕
    private func panelWidth(_ geo: GeometryProxy) -> CGFloat {
        if stacked(geo) {
            return min(220, max(150, geo.size.width - margin * 2 - 24))
        }
        let room = geo.size.width - barWidth - gap - margin * 2
        return min(220, max(130, room))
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

    /// 整组布局：竖屏窄屏上下弹（球在下半屏就往上弹，在上半屏就往下弹），宽屏依旧左右并排。
    /// 上下弹只占一列宽度，怎么拖都不会被球压住。
    @ViewBuilder
    private func group(_ geo: GeometryProxy) -> some View {
        if stacked(geo) {
            let w = columnWidth(geo)
            let room = stackedRoom(geo) - gap
            VStack(spacing: gap) {
                if anchor.y > geo.size.height / 2 {
                    secondary(geo, width: w, maxHeight: room * 0.40)
                    bar(width: w, maxHeight: room * 0.54)
                } else {
                    bar(width: w, maxHeight: room * 0.54)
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

    /// 所有按钮一次全摆出来：单列、图标在左文字在右，认得出、也不用滚
    private func bar(width: CGFloat, maxHeight: CGFloat) -> some View {
        ScrollView(.vertical, showsIndicators: false) {
            VStack(spacing: 4) {
                if !session.viewOnly {
                    key("keyboard", L.t("menu_keyboard")) { actions.keyboard() }
                }
                key(session.audioOn ? "speaker.wave.2.fill" : "speaker.slash", L.t("menu_sound"), on: session.audioOn) {
                    session.setAudio(!session.audioOn)
                }
                if computer {
                    key(ui.effectiveMode == "touch" ? "hand.point.up.left" : "rectangle.and.hand.point.up.left",
                        ui.effectiveMode == "touch" ? L.t("mode_touch") : L.t("mode_trackpad"),
                        on: ui.effectiveMode == "touch") {
                        actions.mode(ui.effectiveMode == "touch" ? "trackpad" : "touch")
                    }
                }
                key("sparkles.tv", L.t("menu_quality"), on: page == .quality) { select(.quality) }
                if !session.viewOnly {
                    key("command", L.t("menu_shortcuts"), on: page == .shortcuts) { select(.shortcuts) }
                    key("doc.on.clipboard", L.t("menu_clipboard"), on: page == .clipboard) { select(.clipboard) }
                }
                key("ellipsis.circle", L.t("menu_more"), on: page == .more) { select(.more) }

                Divider().overlay(Theme.stroke).padding(.vertical, 2)

                // 断开留在最外面：藏进「更多」里要点两次，容易着急
                key("rectangle.portrait.and.arrow.forward", L.t("disconnect"), tint: Theme.bad) { actions.disconnect() }
            }
            .padding(6)
        }
        .scrollBounceBehavior(.basedOnSize)
        .frame(width: width)
        .frame(maxHeight: maxHeight)
        .background { GlassSurface(RoundedRectangle(cornerRadius: 24, style: .continuous), tint: Theme.card.opacity(0.5)) }
    }

    /// 一个按钮：图标在左、文字在右。文字接近纯白并带一点压暗阴影，远程画面再花也读得出来
    private func key(_ icon: String, _ title: String, on: Bool = false, tint: Color = Theme.text,
                     action: @escaping () -> Void) -> some View {
        Button {
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
            action()
        } label: {
            HStack(spacing: 8) {
                Image(systemName: icon)
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundStyle(on ? Theme.text : tint)
                    .frame(width: 22)
                Text(title)
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(on ? Theme.text : Theme.text.opacity(0.92))
                    .lineLimit(1)
                    .minimumScaleFactor(0.8)
                    .shadow(color: .black.opacity(0.6), radius: 1.5, y: 0.5)
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 9)
            .frame(height: 38)
            .background {
                RoundedRectangle(cornerRadius: 11, style: .continuous)
                    .fill(Color.white.opacity(on ? 0.2 : 0.06))
            }
            .overlay {
                RoundedRectangle(cornerRadius: 11, style: .continuous)
                    .strokeBorder(Color.white.opacity(on ? 0.3 : 0.1), lineWidth: 1)
            }
            .contentShape(RoundedRectangle(cornerRadius: 11, style: .continuous))
        }
        .buttonStyle(.plain)
        .accessibilityLabel(title)
    }

    private func select(_ p: OrbPage) {
        page = page == p ? nil : p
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
                Text(title(p)).font(.footnote.weight(.semibold)).foregroundStyle(Theme.sub)
                Spacer(minLength: 0)
                Button { page = nil } label: {
                    Image(systemName: "xmark")
                        .font(.system(size: 11, weight: .bold))
                        .foregroundStyle(Theme.faint)
                        .frame(width: 26, height: 26)
                        .contentShape(Circle())
                }
                .buttonStyle(.plain)
            }
            .padding(.leading, 14)
            .padding(.trailing, 6)
            .padding(.top, 10)
            .padding(.bottom, 2)

            ScrollView(.vertical, showsIndicators: false) {
                content(p)
                    .padding(.horizontal, 6)
                    .padding(.bottom, 8)
            }
            .scrollBounceBehavior(.basedOnSize)
        }
        .frame(width: width)
        .frame(maxHeight: maxHeight)
        .background { GlassSurface(RoundedRectangle(cornerRadius: 22, style: .continuous), tint: Theme.card.opacity(0.5)) }
    }

    private func title(_ p: OrbPage) -> String {
        switch p {
        case .quality: return L.t("menu_quality")
        case .shortcuts: return L.t("menu_shortcuts")
        case .clipboard: return L.t("menu_clipboard")
        case .displays: return L.t("menu_displays")
        case .privacy: return L.t("privacy_toggle")
        case .more: return L.t("menu_more")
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
        case .more: more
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
            Divider().overlay(Theme.stroke).padding(.vertical, 4)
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
            Divider().overlay(Theme.stroke).padding(.vertical, 4)
            row(L.t("av_sync"), L.t("av_sync_desc"), check: session.avSyncOn) {
                session.setAvSync(!session.avSyncOn)
            }
            if let e = session.encoder {
                Text(L.t("encoder_info", e.codec.label, e.width, e.height, e.name, e.hardware ? L.t("hardware") : L.t("software")))
                    .font(.caption2)
                    .foregroundStyle(Theme.faint)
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
                .foregroundStyle(Theme.faint)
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
                            .foregroundStyle(s.active ? Theme.text : Theme.sub)
                            .frame(width: 24)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(L.t("privacy_toggle")).foregroundStyle(Theme.text)
                            Text(hint(s)).font(.caption2).foregroundStyle(s == .failed ? Theme.bad : Theme.faint)
                        }
                        Spacer(minLength: 6)
                        Text(L.t(s.active ? "on" : "off")).font(.caption).foregroundStyle(Theme.sub)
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
                        .foregroundStyle(Theme.faint)
                        .padding(.horizontal, 8)
                        .padding(.bottom, 4)
                }
            }
        } else {
            Text(L.t("session_reconnecting"))
                .font(.caption)
                .foregroundStyle(Theme.sub)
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

    // 更多：其余能用的都在这儿，三列格子
    private var more: some View {
        VStack(spacing: 2) {
            LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 6), count: 3), spacing: 6) {
                if let st = session.micState, !session.viewOnly {
                    tile(session.micOn ? "mic.fill" : "mic.slash", L.t("menu_mic"), on: session.micOn) {
                        session.setMic(!session.micOn)
                    }
                }
                if computer {
                    tile(session.mouseLock ? "lock.fill" : "lock.open", L.t("menu_mouse_lock"), on: session.mouseLock) {
                        session.mouseLock.toggle()
                    }
                    tile("arrow.clockwise", L.t("menu_restart_capture")) {
                        UIImpactFeedbackGenerator(style: .medium).impactOccurred()
                        session.system(.restartCapture)
                        page = nil
                    }
                }
                if session.privacyState != nil, !session.viewOnly {
                    tile("lock.shield", L.t("privacy_toggle"), on: session.privacyState?.active ?? false) {
                        page = .privacy
                    }
                }
                if session.displays.count > 1 {
                    tile("display.2", L.t("menu_displays")) { page = .displays }
                }
                if computer, !session.viewOnly {
                    tile("gamecontroller", L.t("menu_game"), on: app.games.pref(session.code).enabled) {
                        actions.game()
                        page = nil
                    }
                }
                if !session.viewOnly {
                    tile("doc.badge.arrow.up", L.t("menu_files")) {
                        actions.files()
                        page = nil
                    }
                }
                tile("arrow.down.right.and.arrow.up.left", L.t("menu_fit")) {
                    actions.fit()
                    page = nil
                }
                if let r = actions.rotate {
                    tile("rotate.right", L.t("menu_rotate"), action: r)
                }
                tile("hand.raised", L.t("menu_help")) { actions.tips() }
                tile("rectangle.portrait.and.arrow.forward", L.t("menu_minimize")) {
                    actions.minimize()
                    page = nil
                }
            }
        }
    }

    private func tile(_ icon: String, _ title: String, on: Bool = false, action: @escaping () -> Void) -> some View {
        Button {
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
            action()
        } label: {
            VStack(spacing: 4) {
                Image(systemName: icon)
                    .font(.system(size: 17, weight: .semibold))
                    .foregroundStyle(on ? Theme.text : Theme.sub)
                    .frame(height: 20)
                Text(title)
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(on ? Theme.text : Theme.text.opacity(0.88))
                    .lineLimit(1)
                    .minimumScaleFactor(0.7)
                    .shadow(color: .black.opacity(0.6), radius: 1.5, y: 0.5)
            }
            .frame(maxWidth: .infinity, minHeight: 56)
            .background {
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .fill(Color.white.opacity(on ? 0.16 : 0.05))
            }
            .overlay {
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .strokeBorder(Color.white.opacity(on ? 0.26 : 0.08), lineWidth: 1)
            }
            .contentShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
        }
        .buttonStyle(.plain)
    }

    // 一行：左标题 + 可选的说明，右边打勾
    private func row(_ title: String, _ sub: String? = nil, check: Bool = false, action: @escaping () -> Void) -> some View {
        Button {
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
            action()
        } label: {
            HStack(spacing: 8) {
                VStack(alignment: .leading, spacing: 1) {
                    Text(title).font(.subheadline.weight(.medium)).foregroundStyle(Theme.text).lineLimit(1)
                        .shadow(color: .black.opacity(0.45), radius: 1, y: 0.5)
                    if let sub {
                        Text(sub).font(.caption2).foregroundStyle(Theme.sub).lineLimit(2)
                    }
                }
                Spacer(minLength: 4)
                if check {
                    Image(systemName: "checkmark").font(.system(size: 12, weight: .bold)).foregroundStyle(Theme.text)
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
    case quality, shortcuts, clipboard, displays, privacy, more
}

/// 量整组高度的 preference（子视图把自己高度往上抛，父视图据此夹取位置）
struct OrbGroupHeightKey: PreferenceKey {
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
}
