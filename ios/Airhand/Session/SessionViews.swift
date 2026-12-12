import SwiftUI
import UIKit

/// 画面还没来、断线重连、对方离线、会话结束时盖在画面上的那一层
struct SessionOverlay: View {
    let session: RemoteSession
    let ui: SessionUIState
    let close: () -> Void

    /// 等画面超过十来秒还是黑的：把可能的原因说出来，别让人对着一个转圈干等
    @State private var waitedTooLong = false

    var body: some View {
        ZStack {
            Color.black.opacity(session.phase == .live ? 0.35 : 0.8).ignoresSafeArea()
            VStack(spacing: 18) {
                switch session.phase {
                case .connecting:
                    spinner(L.t("session_connecting", session.hostName))
                    button(L.t("cancel"), close)
                case .live:
                    spinner(L.t("session_waiting_video"))
                    if waitedTooLong {
                        Text(L.t("session_waiting_video_detail"))
                            .font(.subheadline)
                            .foregroundStyle(Theme.sub)
                            .multilineTextAlignment(.center)
                    }
                case .reconnecting:
                    spinner(L.t("session_reconnecting"))
                    button(L.t("disconnect"), close)
                case .waitingHost:
                    DeviceIcon(os: session.os, size: 64).opacity(0.7)
                    Text(L.t("session_waiting_host", session.hostName)).font(.title3.weight(.semibold)).foregroundStyle(.white)
                    Text(L.t("session_waiting_host_detail")).font(.subheadline).foregroundStyle(Theme.sub)
                    HStack(spacing: 12) {
                        button(L.t("retry")) { session.retryNow() }
                        button(L.t("disconnect"), close)
                    }
                case .ended(let p), .failed(let p):
                    Image(systemName: "bolt.horizontal.circle").font(.system(size: 48)).foregroundStyle(Theme.sub)
                    Text(L.t("session_ended")).font(.title3.weight(.semibold)).foregroundStyle(.white)
                    Text(Messages.problem(p)).font(.subheadline).foregroundStyle(Theme.sub).multilineTextAlignment(.center)
                    button(L.t("close"), close)
                case .closed:
                    EmptyView()
                }
            }
            .padding(32)
            .frame(maxWidth: 460)
        }
        .task {
            waitedTooLong = false
            try? await Task.sleep(nanoseconds: 12_000_000_000)
            if session.phase == .live && !ui.hasVideo { waitedTooLong = true }
        }
        .preferredColorScheme(.dark)
    }

    private func spinner(_ text: String) -> some View {
        VStack(spacing: 14) {
            ProgressView().controlSize(.large).tint(.white)
            Text(text).font(.headline).foregroundStyle(.white).multilineTextAlignment(.center)
        }
    }

    private func button(_ t: String, _ f: @escaping () -> Void) -> some View {
        Button(t, action: f).buttonStyle(SecondaryButtonStyle())
    }
}

/// 提示条自身的高度（见 SessionBanner 的 onHeight）
private struct BannerHeightKey: PreferenceKey {
    static var defaultValue: CGFloat = 0
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value = max(value, nextValue()) }
}

/// 画面顶上的提示：被控端的问题（缺权限、采集失败）、只能看、剪贴板来了这类短提示
struct SessionBanner: View {
    let session: RemoteSession
    let app: AppModel
    /// 提示条真正占多高：条数是浮动的（toast、解锁、被控端问题各自来各自走），
    /// 外层 hosting view 的 frame 由 SessionController 摆，得知道内容长到多高了才裁不到
    var onHeight: (CGFloat) -> Void = { _ in }
    @State private var hidden: Set<String> = []

    private var lines: [(String, String, Color)] {
        var out: [(String, String, Color)] = []
        if session.viewOnly, session.phase == .live { out.append(("viewOnly", L.t("view_only_host"), Theme.sub)) }
        for (k, n) in session.notices.sorted(by: { $0.key < $1.key }) {
            if let text = Messages.notice(n, host: session.os) { out.append((k, text, Theme.warn)) }
        }
        if let e = session.audioError { out.append(("audio", L.t("audio_playback_failed", e), Theme.warn)) }
        return out.filter { !hidden.contains($0.0) }
    }

    /// 顶部那条解锁提示：对方的锁着屏、正在投递、解开了、没解开都在这里。
    /// 需要用户动手的两种（锁着 / 没解开）后面直接跟一颗按钮，不用翻悬浮菜单。
    /// 密码本身不进这里，只有结果
    private var unlockRow: (key: String, text: String, warn: Bool, action: String?, run: (() -> Void)?)? {
        switch session.unlockState {
        case .idle:
            guard session.unlockable, session.locked == true else { return nil }
            return ("unlockLocked", L.t("unlock_locked"), false, L.t("unlock_send"), { session.askUnlock(nil) })
        case .sending:
            return ("unlockSending", L.t("unlock_sending"), false, nil, nil)
        case .done:
            return ("unlockDone", L.t("unlock_done"), false, nil, nil)
        case .failed(let r):
            // 屏幕本来就没锁时不给「重试」：再点一次也还是这个结果。
            // 重试先走 retryUnlock：记着密码就直接投，没有或者试满次数才弹窗要密码
            return ("unlockFailed", L.t("unlock_failed", r.text), true,
                    r.retriable ? L.t("unlock_retry") : nil,
                    r.retriable ? { session.retryUnlock(r) } : nil)
        // asking 有弹窗，不用再在画面上说一遍
        case .asking:
            return nil
        }
    }

    var body: some View {
        // 同屏相邻的几块玻璃必须进同一个 GlassGroup：iOS 26 的玻璃是「一批一起采样」的，
        // 各条各自 `.orbGlass` 又同时出现时（提示条 + 解锁条 + 被控端问题），系统把它们当互相独立的玻璃层合成，
        // 会出现边缘互相吞、模糊里透出另一条影子这类错乱 —— 只在多条一起冒出来时犯，单条看不出来
        GlassGroup(spacing: 8) { hintStack }
        // 宽度分两层：外层吃满父视图给的宽度（手机竖屏就是屏幕宽扣左右余量），内层再封顶 560。
        // 以前只有 560 这一道 —— 窄屏时内容的理想宽度比父视图大，SwiftUI 照样按理想宽度画，
        // 那条「解锁失败：…」就横着捅出了屏幕。有了外层这道，文本才真的按窄屏换行
        .frame(maxWidth: 560)
        .frame(maxWidth: .infinity)
        // 量出真正占多高再报给外面：多条提示一起冒出来时，外面那个 hosting view 的高度必须跟着长，
        // 不然新的那条落在 frame 外面，被 clipsToBounds 裁掉半截
        .background(GeometryReader { g in
            Color.clear.preference(key: BannerHeightKey.self, value: g.size.height)
        })
        .onPreferenceChange(BannerHeightKey.self) { onHeight($0) }
        .animation(.spring(duration: 0.3), value: app.toast)
        .preferredColorScheme(.dark)
    }

    /// 一条条往上摞的提示：toast、解锁、被控端问题。每条的玻璃材质在各自的 `.orbGlass` 里，
    /// 相邻玻璃的统一采样交给 body 的 `GlassGroup`，不要在这里再加一层容器
    private var hintStack: some View {
        VStack(spacing: 8) {
            if let t = app.toast {
                HStack(spacing: 10) {
                    Text(t.text).font(.footnote.weight(.medium)).foregroundStyle(.white)
                        .fixedSize(horizontal: false, vertical: true)
                    if let a = t.action {
                        Button(a) {
                            app.toastAction?()
                            app.toast = nil
                        }.font(.footnote.weight(.bold)).foregroundStyle(Theme.c3)
                    }
                }
                .padding(.horizontal, 14).padding(.vertical, 9)
                // 会话页提示也是一块玻璃：走共享玻璃，和状态条 / 面板同一套系统渲染
                .orbGlass(Capsule())
                .transition(.move(edge: .top).combined(with: .opacity))
                .task(id: t.id) {
                    try? await Task.sleep(for: .seconds(t.action == nil ? 2.4 : 6))
                    if app.toast?.id == t.id { withAnimation { app.toast = nil } }
                }
            }
            // 解锁排在最上面：要用户动手的那两种（锁着 / 没解开）后面直接跟一颗按钮
            if let u = unlockRow, !hidden.contains(u.key) {
                HStack(spacing: 8) {
                    Image(systemName: u.warn ? "exclamationmark.triangle.fill" : "lock.fill")
                        .foregroundStyle(u.warn ? Theme.warn : Theme.sub)
                    Text(u.text).font(.footnote).foregroundStyle(.white).multilineTextAlignment(.leading)
                        .fixedSize(horizontal: false, vertical: true)
                    if let a = u.action, let run = u.run {
                        Button(a) { run() }
                            .font(.footnote.weight(.semibold))
                            .foregroundStyle(.white)
                            .padding(.horizontal, 12).padding(.vertical, 5)
                            .background(Capsule().fill(Theme.c1))
                            .buttonStyle(.plain)
                    }
                    Button { withAnimation { _ = hidden.insert(u.key) } } label: {
                        Image(systemName: "xmark").font(.caption2).foregroundStyle(Theme.faint)
                    }
                    .buttonStyle(.plain)
                }
                .padding(.horizontal, 14).padding(.vertical, 9)
                .orbGlass(RoundedRectangle(cornerRadius: 14, style: .continuous))
                .transition(.move(edge: .top).combined(with: .opacity))
            }
            ForEach(lines, id: \.0) { k, text, color in
                Button {
                    withAnimation { _ = hidden.insert(k) }
                } label: {
                    HStack(alignment: .top, spacing: 8) {
                        Image(systemName: color == Theme.warn ? "exclamationmark.triangle.fill" : "eye").foregroundStyle(color)
                        Text(text).font(.footnote).foregroundStyle(.white).multilineTextAlignment(.leading)
                            .fixedSize(horizontal: false, vertical: true)
                        Image(systemName: "xmark").font(.caption2).foregroundStyle(Theme.faint)
                    }
                    .padding(.horizontal, 14).padding(.vertical, 10)
                    .orbGlass(RoundedRectangle(cornerRadius: 14, style: .continuous))
                }
                .buttonStyle(.plain)
            }
        }
    }
}

/// 软键盘上面的一排特殊键：Esc、Tab、Ctrl、Alt、Shift、Win（Mac 上是 ⌘）、方向键、Home / End、PgUp / PgDn、Del、F1–F12
struct KeyBar: View {
    let state: KeyboardState
    let os: OsKind
    let hide: () -> Void

    private let keys: [String] = ["Escape", "Tab", "MOD:ControlLeft", "MOD:AltLeft", "MOD:ShiftLeft", "MOD:MetaLeft",
                                  "ArrowLeft", "ArrowUp", "ArrowDown", "ArrowRight", "Home", "End", "PageUp", "PageDown", "Delete"]
        + (1...12).map { "F\($0)" }

    var body: some View {
        VStack(spacing: 0) {
            if !state.composing.isEmpty {
                Text(state.composing).font(.callout).foregroundStyle(.white)
                    .padding(.horizontal, 12).padding(.vertical, 4)
                    .background(Theme.c2.opacity(0.5), in: Capsule())
                    .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 8).padding(.bottom, 4)
            }
            HStack(spacing: 0) {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) {
                        ForEach(keys, id: \.self) { k in
                            if k.hasPrefix("MOD:") {
                                let m = String(k.dropFirst(4))
                                let st = state.state(m)
                                keyButton(KeyMap.label(m, os: os), highlight: st) {
                                    UIImpactFeedbackGenerator(style: .light).impactOccurred()
                                    state.toggle(m)
                                }
                            } else {
                                keyButton(KeyMap.label(k, os: os), highlight: .off) {
                                    UIImpactFeedbackGenerator(style: .light).impactOccurred(intensity: 0.6)
                                    state.press(k)
                                }
                            }
                        }
                    }
                    .padding(.horizontal, 8)
                }
                Button(action: hide) {
                    Image(systemName: "keyboard.chevron.compact.down").font(.system(size: 17, weight: .semibold))
                        .foregroundStyle(.white).frame(width: 46, height: 44)
                }
                .accessibilityLabel(L.t("hide_keyboard"))
            }
            .frame(height: 50)
            .orbGlass(Rectangle())
        }
        .preferredColorScheme(.dark)
    }

    private func keyButton(_ label: String, highlight: KeyboardState.Sticky, _ f: @escaping () -> Void) -> some View {
        Button(action: f) {
            Text(label).font(.system(size: 15, weight: .semibold)).foregroundStyle(.white)
                // 热区取 HIG 的 44×44pt 下限：远程键盘是高频触控区，原来是 42×36 偏小
                .frame(minWidth: 44, minHeight: 44).padding(.horizontal, 6)
                .background(
                    RoundedRectangle(cornerRadius: 9, style: .continuous)
                        .fill(highlight == .off ? Color.white.opacity(0.12) : (highlight == .locked ? Theme.c2 : Theme.c2.opacity(0.55)))
                )
                .overlay(alignment: .bottom) {
                    if highlight == .locked { Capsule().fill(.white).frame(width: 14, height: 2).padding(.bottom, 3) }
                }
        }
        .buttonStyle(.plain)
    }
}

/// 手势说明（第一次进入远程画面时，菜单里也能打开）
struct GestureTips: View {
    let mode: Gestures.Mode
    let os: OsKind
    @Environment(\.dismiss) private var dismiss

    private var rows: [(String, String, String)] {
        switch mode {
        case .trackpad:
            return [("hand.point.up.left", "g_slide", "g_move_pointer"), ("hand.tap", "g_tap", "g_left_click"),
                    ("hand.point.up.braille", "g_long_press", "g_right_click"), ("hand.draw", "g_tap_then_drag", "g_drag"),
                    ("hand.tap.fill", "g_two_tap", "g_right_click"), ("arrow.up.and.down", "g_two_slide", "g_scroll"),
                    ("arrow.up.left.and.arrow.down.right", "g_pinch", "g_zoom"), ("keyboard", "g_three_tap", "g_keyboard"),
                    ("computermouse", "g_mouse", "g_mouse_desc")]
        case .touch:
            return [("hand.tap", "g_tap", "g_click_there"), ("hand.point.up.braille", "g_long_press", "g_right_click_there"),
                    ("hand.draw", "g_slide", "g_drag"), ("hand.tap.fill", "g_two_tap", "g_right_click"),
                    ("arrow.up.and.down", "g_two_slide", "g_scroll"), ("arrow.up.left.and.arrow.down.right", "g_pinch", "g_zoom_pan"),
                    ("keyboard", "g_three_tap", "g_keyboard"), ("computermouse", "g_mouse", "g_mouse_desc")]
        default:
            return [("hand.tap", "g_tap", "g_same_as_phone"), ("hand.draw", "g_slide", "g_same_as_phone"),
                    ("arrow.up.left.and.arrow.down.right", "g_pinch", "g_same_as_phone"), ("keyboard", "g_three_tap", "g_keyboard")]
        }
    }

    private var title: String {
        switch mode {
        case .trackpad: return L.t("tips_trackpad")
        case .touch: return L.t("tips_touch")
        default: return L.t("tips_phone")
        }
    }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    ForEach(rows, id: \.1) { icon, g, what in
                        HStack(spacing: 14) {
                            Image(systemName: icon).font(.title3).foregroundStyle(Theme.c3).frame(width: 34)
                            VStack(alignment: .leading, spacing: 2) {
                                Text(L.t(g)).font(.headline)
                                Text(L.t(what)).font(.subheadline).foregroundStyle(Theme.sub)
                            }
                        }
                        .padding(.vertical, 4)
                    }
                } footer: {
                    Text(L.t("tips_menu"))
                }
            }
            .scrollContentBackground(.hidden)
            .background(Theme.bg)
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button(L.t("done")) { dismiss() } } }
        }
        .preferredColorScheme(.dark)
    }
}

// ───────────────────────────── 横竖屏切换的过场 ─────────────────────────────

/// 横竖屏切换时的过场状态：会话界面在 `viewDidLayoutSubviews` 里发现方向翻了就置 `visible`，
/// 过一会儿再收（见 `SessionController.playTurn`）。
final class TurnState: ObservableObject {
    @Published var visible = false
    /// 转到哪个方向：球中心那颗图标按它换（横屏 / 竖屏）
    @Published var landscape = false
    /// 画面当前的真实尺寸（像素）：只写被控端报上来的值，不拿「宽高互换」之类猜出来的数凑数
    /// （猜出来的数字会让人以为画面真是那个大小）。没有值就整行不显示
    @Published var size: CGSize?
    /// 等得太久（对方迟迟没把新画面送过来）：文案换个说法，别让人以为卡死
    @Published var lingering = false
    /// 这次盖的是「重建画面」而不是转屏：尺寸不变、不显示数字，文案也换成重建
    @Published var rebuild = false
    /// 首次连接（含重连）的过场：这时还没有画面，也没有尺寸可说，球从开始连一直转到第一帧上屏
    @Published var connecting = false
}

/// 转屏过场：远端画面被一层深色玻璃彻底糊掉（玻璃在 UIKit 那边，见 `SessionController.turnVeil`），
/// 正中一颗轨道球，下面是「正在调整屏幕」和切换后的尺寸。
///
/// 和 Android 端的 `TurnOrb`、桌面端的 `.turn-orb` 是同一套观感（三端同一组时长与曲线）。
/// 什么时候收不再按固定时长，而是等被控端按新方向把画面重建出来、新尺寸的第一帧显示出来、
/// 尺寸再稳住之后才收（见 `SessionController.turnTick`）。
struct TurnOverlay: View {
    @ObservedObject var state: TurnState

    var body: some View {
        ZStack {
            if state.visible {
                // 这层只负责压一点重量和吃掉触摸：模糊本身由 UIKit 的玻璃做，图层顺序上玻璃在画面正上方、
                // 这层在玻璃之上，所以手指落在这里就再也到不了画布。
                // 拦不拦由 `SessionController` 切 `turnHost.view.isUserInteractionEnabled`：过场一结束立刻放行。
                Color.black.opacity(0.18)
                    .ignoresSafeArea()
                    .contentShape(Rectangle())
                    .onTapGesture {}
                TurnOrb(landscape: state.landscape, size: state.size, lingering: state.lingering,
                        rebuild: state.rebuild, connecting: state.connecting)
                    .transition(.scale(scale: 0.96).combined(with: .opacity))
            }
        }
        // 进：0.26 秒前段陡的曲线（和玻璃淡入同一组参数）；出：稍慢一点，跟着玻璃一起淡
        .animation(.easeOut(duration: state.visible ? 0.26 : 0.34), value: state.visible)
    }
}

/// 轨道球：外圈一段品牌紫的短弧顺时针转，内圈一段青色的短弧逆时针转，中心是方向图标。
/// 弧度带圆头、只画一小段，转起来像轨道而不是进度圈——和 Android 那颗一样，不代表进度。
struct TurnOrb: View {
    let landscape: Bool
    var size: CGSize? = nil
    var lingering = false
    /// 重建画面：尺寸没变，不显示数字；文案换成「正在重建画面」
    var rebuild = false
    /// 首次连接的过场：画面还没来，没有尺寸可写，文案换成「正在连接」
    var connecting = false
    @State private var outer = false
    @State private var inner = false

    /// 卡片边长（正方形，三端同一个数）：长宽比不跟文案走
    private static let cardSide: CGFloat = 172

    private var sizeText: String? {
        // 首次连接时还没有画面尺寸：这时候写数字只会是一串 0
        guard !connecting, let s = size, s.width >= 2, s.height >= 2 else { return nil }
        return "\(Int(s.width.rounded())) × \(Int(s.height.rounded()))"
    }

    var body: some View {
        VStack(spacing: 12) {
            ZStack {
                Circle()
                    .trim(from: 0, to: 0.24)
                    .stroke(Theme.c1, style: StrokeStyle(lineWidth: 3, lineCap: .round))
                    .frame(width: 62, height: 62)
                    .rotationEffect(.degrees(outer ? 360 : 0))
                    .animation(.linear(duration: 1.05).repeatForever(autoreverses: false), value: outer)
                Circle()
                    .trim(from: 0, to: 0.18)
                    .stroke(Theme.c3, style: StrokeStyle(lineWidth: 3, lineCap: .round))
                    .frame(width: 42, height: 42)
                    .rotationEffect(.degrees(inner ? -360 : 0))
                    .animation(.linear(duration: 1.45).repeatForever(autoreverses: false), value: inner)
                Image(systemName: landscape ? "rectangle.landscape" : "rectangle.portrait")
                    .font(.system(size: 17, weight: .semibold))
                    .foregroundStyle(Theme.text)
            }
            // 尺寸那行和进度那行装进一个固定高度的槽：有没有尺寸、文案换没换，卡片都不跟着改大小
            // （以前"正在连接"是长条、"稍等"是方块，看着像换了个东西）
            VStack(spacing: 4) {
                // 画面尺寸：只显示被控端报来的真值。切换刚开始还没有新尺寸，这一行就是空的
                // （不预先写一个宽高互换猜出来的数，那个数对不上最终建屏尺寸，纯属误导）
                if let sizeText {
                    Text(sizeText)
                        .font(.system(size: 16, weight: .semibold, design: .rounded))
                        .monospacedDigit()
                        .foregroundStyle(Theme.text)
                        .contentTransition(.numericText())
                }
                Text(L.t(connecting ? (lingering ? "turn_connecting_waiting" : "turn_connecting")
                                    : rebuild ? (lingering ? "rebuild_waiting" : "rebuild_fitting")
                                    : (lingering ? "turn_waiting" : "turn_fitting")))
                    .font(.system(size: 12, weight: .medium))
                    .foregroundStyle(Theme.sub)
                    .lineLimit(1)
                    .minimumScaleFactor(0.75)
            }
            .frame(height: 40)
        }
        .padding(.horizontal, 20)
        // 卡片固定成正方形（和 Android 的 `TurnOrb`、桌面端的 `.turn-orb` 同一个尺寸）：
        // 长宽比不再跟着文案和尺寸那行的长短走
        .frame(width: Self.cardSide, height: Self.cardSide)
        // 深色玻璃：material 打底（自带模糊与通透），再压一层薄薄的卡片色，最后一道由亮到暗的描边，
        // 不用纯色块——纯色块就是「廉价感」的来源
        .background(
            RoundedRectangle(cornerRadius: 22, style: .continuous)
                .fill(.ultraThinMaterial)
                .overlay(
                    RoundedRectangle(cornerRadius: 22, style: .continuous)
                        .fill(Theme.cardHi.opacity(0.55))
                )
        )
        .overlay(
            RoundedRectangle(cornerRadius: 22, style: .continuous)
                .stroke(
                    LinearGradient(
                        colors: [Color.white.opacity(0.16), Color.white.opacity(0.04)],
                        startPoint: .top,
                        endPoint: .bottom
                    ),
                    lineWidth: 1
                )
        )
        .shadow(color: .black.opacity(0.45), radius: 24, x: 0, y: 12)
        .onAppear { outer = true; inner = true }
        .preferredColorScheme(.dark)
    }
}
