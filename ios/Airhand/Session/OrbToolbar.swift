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
    /// 按钮那一行是否展开：收起只剩一条状态（信息 + 展开箭头），展开多出一行可横向滑动的按钮
    @State private var expanded = true
    /// 「更多（高级）」是否展开：低频的画质三项折在里面，默认收起
    @State private var advancedOpen = false
    /// 画质第 6 档「自定义」是否展开：点一下这颗胶囊就把三项手动设置摊开，不改当前档位
    @State private var customOpen = false
    /// 当前展开的行内说明（键 = 说明文本）。说明不再走顶部提示条：提示条是另一层宿主，面板展开时
    /// 压在面板下面（点了看不见），所以就地摊在那一行下面，也就贴着标题
    @State private var hintOpen: String?
    @Environment(\.verticalSizeClass) private var vSize
    /// 设置 → 辅助功能 → 显示与文字大小 → 增强对比度：开启时文字图标提亮、分隔线与描边加深
    /// 用 `colorSchemeContrast` 读这个开关：`\.accessibilityContrast` 在当前 SDK 下不是合法的
    /// EnvironmentValues keypath（CI 会报 no exact matches in call to initializer / cannot infer
    /// key path type），两者读到的是同一个系统对比度偏好（`.increased` / `.standard`）。
    @Environment(\.colorSchemeContrast) private var contrast
    /// 状态条与二级面板共用的玻璃命名空间：两者在同一容器里，展开 / 收起时由系统做 morph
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

                // 状态条与二级面板是同屏相邻的两块玻璃：放进同一个容器由系统统一采样，
                // 并由 glassEffectID 负责状态条 → 面板的形变过渡（morph）
                GlassGroup(spacing: gap) {
                    VStack(alignment: .center, spacing: gap) {
                        statusBar(width: barWidth(geo))
                        if let p = page {
                            panel(p, width: panelWidth(geo), maxHeight: panelRoom(geo))
                                .transition(.opacity)
                        }
                    }
                }
                // 整条状态条贴屏幕上沿、左右各留 margin：不管竖屏、横屏还是小屏，永远整条在屏幕里
                .frame(maxWidth: .infinity, alignment: .top)
                .padding(.top, anchor.top + 6)
                .padding(.horizontal, margin)
                // 横屏时再让开刘海 / 圆角那一段（同一份安全区，宽度已经在 `barWidth` 里扣过了）
                .padding(.leading, anchor.leading)
                .padding(.trailing, anchor.trailing)
            }
        }
        .ignoresSafeArea()
        // 浮层本身是「退一层」的最后一层：面板 / 下拉开着时，先关的是它们（dismissTop 按层级挑）
        .dismissLayer(DismissStack.Level.bar) {
            actions.close()
            return true
        }
        .preferredColorScheme(.dark)
        .animation(.snappy(duration: 0.26, extraBounce: 0.06), value: page)
        .animation(.snappy(duration: 0.26, extraBounce: 0.06), value: expanded)
    }

    // 状态条最宽 560、两侧留 8：再宽的屏也是居中一条，不会拉成一条横贯全屏的长条
    private let barMax: CGFloat = 560
    private let gap: CGFloat = 8
    private let margin: CGFloat = 8
    private let infoHeight: CGFloat = 40
    private let buttonsHeight: CGFloat = 46
    /// 面板标题行固定占掉的高度：算面板内容预算（`OrbFitScroll.overhead`）时先扣掉它
    private var panelHeaderHeight: CGFloat { panelTitleTop + panelTitleHeight }
    private let panelTitleTop: CGFloat = 5
    private let panelTitleHeight: CGFloat = 18

    // ───────────── 玻璃 / 可读性的可调参数（见 UI/Theme.swift） ─────────────
    // 玻璃参数 `OrbGlass`（染色浓度 / clear 变体）与共享玻璃 `OrbGlassSurface` 都放在 UI/Theme.swift：
    // 状态条、二级面板、悬浮球走同一段渲染代码，改一处三处一起变。

    // ── 跟随系统辅助功能的配色 ──
    private var strong: Bool { contrast == .increased }
    private var ink: Color { strong ? .white : Theme.text }
    private var inkSub: Color { strong ? Theme.text : Theme.sub }
    private var inkFaint: Color { strong ? Theme.sub : Theme.faint }
    private var hairline: Color { strong ? Color.white.opacity(0.28) : Theme.stroke }

    /// 状态条宽度：屏宽减两侧 margin，封顶 560。
    /// 不再给 220 的下限：窗口比 236 还窄时（iPad 分屏 / 台前调度拖到最窄）下限会让整条比屏幕还宽，
    /// 宁可窄一点也必须在屏幕里；正常手机的可用宽度都远大于 220。
    private func barWidth(_ geo: GeometryProxy) -> CGFloat {
        // 横屏时左右两侧还有刘海 / 圆角那一段安全区（`anchor.leading/trailing`）：整条 `.ignoresSafeArea()`，
        // 不扣掉的话胶囊两端会压到刘海底下，设备名第一个字被切掉
        min(barMax, max(0, geo.size.width - margin * 2 - anchor.leading - anchor.trailing))
    }

    /// 窄屏（和 Web 端 `@container addr (max-width: 460px)` 同一个阈值）：窄了先藏码率、直连/中转、
    /// 分辨率、编码格式这些次要项，只留 fps 与延迟，宁可滑动也不许把状态条顶出屏幕
    private func isNarrow(_ width: CGFloat) -> Bool { width < 460 }

    /// 二级面板宽度：跟状态条同宽更好看，屏太窄就跟着收到 `barWidth` 以内
    private func panelWidth(_ geo: GeometryProxy) -> CGFloat {
        min(420, barWidth(geo))
    }

    /// 面板最多能有多高：屏幕高度扣掉状态条和上下安全区，剩下的都给它（内容超高时 `OrbFitScroll` 滚动）
    private func panelRoom(_ geo: GeometryProxy) -> CGFloat {
        // 按钮行收起时那块高度也归面板用
        max(200, geo.size.height - anchor.top - margin - infoHeight - (expanded ? buttonsHeight : 0) - gap * 2 - 16)
    }

    /// 玻璃底：一律**不染色**，明暗只由系统 Liquid Glass 根据下方画面决定。
    /// `id` 是容器内的玻璃标识——状态条与面板在同一个 `GlassGroup` 里，展开时由系统把
    /// 状态条 morp 成面板（`glassEffectID` + 共享 `Namespace`），不自己写 scale / opacity 过渡。
    ///
    /// **玻璃贴在内容视图自身上**（`.orbGlassMorph`），不是塞进 `.background` 当兄弟层：
    /// 后者在 iOS 26 会被合成到内容之上，整条状态条的文字与图标都会被压进玻璃里看不见。

    // ── 状态条 ──

    /// 和桌面控制台专注模式同一条：左边是这台机器的状态，右边一排按钮。
    /// 液态玻璃 + 悬浮胶囊：整条是浮在画面上的一块玻璃，收起时是一颗胶囊，展开时多出按钮行。
    private func statusBar(width: CGFloat) -> some View {
        VStack(spacing: 0) {
            HStack(spacing: 8) {
                Circle()
                    .fill(stateColor)
                    .frame(width: 8, height: 8)
                    .shadow(color: .black.opacity(0.4), radius: 1, y: 0.5)
                Text(displayName)
                    .font(.system(size: 13.5, weight: .semibold))
                    .foregroundStyle(ink)
                    .lineLimit(1)
                    .truncationMode(.middle)
                    // 设备名按内容自适应：短名只占自己的宽度，统计区紧随其后；
                    // 只有长名才在 `nameWidth` 给的上限处截断，把空间让给 fps / 延迟 / 码率 / 编码软硬标识。
                    // 以前是固定 max(72, width*0.46)，名字再短也撑满近半行，统计被推到最右、
                    // 窄屏直接被裁掉（编码软硬标识就是这么丢的）
                    // 状态条上不显示控制码（安全码 / 六位数字码），其余运行信息照旧；整条仍封顶
                    .frame(width: nameWidth(width), alignment: .leading)
                    .layoutPriority(1)
                    .shadow(color: .black.opacity(0.38), radius: 1.2, y: 0.5)

                // 装不下就横着滑：物理条件这类信息宁可滑动也不许把状态条顶出屏幕
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: isNarrow(width) ? 7 : 9) { info(narrow: isNarrow(width)) }
                        .padding(.horizontal, 1)
                }
                .frame(maxWidth: .infinity, alignment: .leading)

                Button {
                    withAnimation(.snappy(duration: 0.26, extraBounce: 0.06)) { expanded.toggle() }
                } label: {
                    Image(systemName: "chevron.down")
                        .font(.system(size: 12, weight: .bold))
                        .foregroundStyle(ink)
                        .rotationEffect(.degrees(expanded ? 0 : -90))
                        .frame(width: 30, height: 30)
                        .contentShape(Rectangle())
                        .shadow(color: .black.opacity(0.38), radius: 1.2, y: 0.5)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(expanded ? L.t("bar_collapse") : L.t("bar_expand"))
            }
            .padding(.horizontal, 12)
            .frame(height: infoHeight)

            if expanded {
                Rectangle()
                    .fill(strong ? Color.white.opacity(0.30) : Color.white.opacity(0.08))
                    .frame(height: 1)
                    .padding(.horizontal, 10)
                // 按钮多了就横着滑，滑不过去看不到也能滑回来；不给它撑宽状态条的机会
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 2) { buttons }
                        .padding(.horizontal, 6)
                        .padding(.vertical, 4)
                }
                .frame(height: buttonsHeight)
            }
        }
        // 一行时圆角 = 高度一半（胶囊）；两行时收成圆角矩形，还是同一块玻璃
        .frame(width: width)
        .orbGlassMorph(RoundedRectangle(cornerRadius: expanded ? 20 : 21, style: .continuous), id: "bar", namespace: glassNS)
    }

    /// 状态条上显示的名字：没有主机名就退回控制码
    private var displayName: String {
        session.hostName.isEmpty ? Code.format(session.code) : session.hostName
    }

    /// 设备名要占的宽度：按内容自适应，只有超长才截断。
    /// 上限取状态条宽的四成（且不小于 64pt），保证 fps / 延迟 / 码率 / 编码软硬标识始终有地方放。
    private func nameWidth(_ width: CGFloat) -> CGFloat {
        let font = UIFont.systemFont(ofSize: 13.5, weight: .semibold)
        let natural = (displayName as NSString).size(withAttributes: [.font: font]).width
        return min((natural + 2).rounded(.up), max(64, width * 0.40))
    }

    /// 状态条上的物理条件，按重要度排序：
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

    // ── 按钮行 ──

    @ViewBuilder
    private var buttons: some View {
        if !session.viewOnly {
            chip("keyboard", L.t("menu_keyboard")) { actions.keyboard() }
        }
        // 声音、麦克风、画质合成一颗「声音与画质」按钮：图标用画质原来那颗 sparkles.tv
        // （桌面端工具栏的同一颗按钮也用这个图标）
        chip("sparkles.tv", L.t("menu_av"), on: page == .audio) { select(.audio) }
        if !session.viewOnly {
            chip("command", L.t("menu_shortcuts"), on: page == .shortcuts) { select(.shortcuts) }
        }
        if session.displays.count > 1 {
            chip("display.2", L.t("menu_displays"), on: page == .displays) { select(.displays) }
        }
        if let r = actions.rotate {
            chip(landscape ? "rectangle.portrait.rotate" : "rectangle.landscape.rotate",
                 landscape ? L.t("menu_to_portrait") : L.t("menu_to_landscape"), action: r)
        }
        moreButtons
        // 断开用的是「离开这台机器」（矩形+向右箭头），和网页端电源菜单里的 IconLogout 同一语义；
        // 电源符号会被当成「关掉这台机器」
        chip("rectangle.portrait.and.arrow.right", L.t("disconnect"), danger: true) { actions.disconnect() }
    }

    /// 状态条上的一个按钮：竖排图标 + 小字，选中时底下垫一层淡淡的玻璃。
    /// 图标下的小字固定 9.5pt 且只留一行：按钮高度统一，按钮行不会被文字撑高。
    private func chip(_ icon: String, _ title: String, on: Bool = false, danger: Bool = false,
                      action: @escaping () -> Void) -> some View {
        Button {
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
            action()
        } label: {
            VStack(spacing: 2) {
                Image(systemName: icon)
                    .font(.system(size: 17, weight: .regular))
                    .frame(height: 19)
                Text(title)
                    .font(.system(size: 9.5, weight: .medium))
                    .lineLimit(1)
                    .minimumScaleFactor(0.8)
            }
            .foregroundStyle(danger ? Theme.bad : ink)
            .frame(minWidth: 46)
            .padding(.horizontal, 6)
            .frame(height: 38)
            .background {
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .fill(on ? Color.white.opacity(strong ? 0.24 : 0.15) : Color.clear)
            }
            .contentShape(Rectangle())
            .shadow(color: .black.opacity(0.38), radius: 1.2, y: 0.5)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(title)
    }

    // ── 二级面板 ──

    /// 点同一个按钮两次就是收起（`select` 本身是 toggle）
    private func select(_ p: OrbPage) {
        page = page == p ? nil : p
    }

    private func show(_ p: OrbPage) {
        withAnimation(.snappy(duration: 0.26, extraBounce: 0.06)) { page = p }
    }

    private func panel(_ p: OrbPage, width: CGFloat, maxHeight: CGFloat) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            // 标题行：只有一行标题，右上角的关闭小叉已去掉（收起走「状态条上再点同一个按钮」或「点球」，
            // `select` 本来就是 toggle，`toggleOrb` 也会整块收起，关闭途径没丢）
            HStack(spacing: 0) {
                Text(title(p)).font(.footnote.weight(.semibold)).foregroundStyle(inkSub)
                    .shadow(color: .black.opacity(0.38), radius: 1.2, y: 0.5)
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 14)
            .frame(height: panelTitleHeight)
            .padding(.top, panelTitleTop)

            // 内容顶着标题行走：顶部不留任何额外空隙，底部只留 2pt 收边
            OrbFitScroll(maxHeight: maxHeight, overhead: panelHeaderHeight) {
                content(p)
                    .padding(.horizontal, 6)
                    .padding(.bottom, 2)
            }
        }
        .frame(width: width)
        // 高度只由内容决定，这里**不能再挂 `.frame(maxHeight:)`**：弹性 frame 会把自身高度
        // 撑到提议给它的大小（横屏时父级 HStack 提议的就是整屏高度），于是卡片高度 = 可用高度、
        // 内容被顶到上部、底下留一大片空白。预算封顶只放在 `OrbFitScroll` 里做（内容真超高才封顶滚动）。
        .orbGlassMorph(RoundedRectangle(cornerRadius: 22, style: .continuous), id: "panel", namespace: glassNS)
        // 二级面板占一层：点空白 / 手势「退一层」时先关它，浮层留着（和桌面端 Esc、Android 返回键同一顺序）
        .dismissLayer(DismissStack.Level.panel) {
            page = nil
            return true
        }
    }

    private func title(_ p: OrbPage) -> String {
        switch p {
        case .audio: return L.t("menu_av")
        case .shortcuts: return L.t("menu_shortcuts")
        case .clipboard: return L.t("menu_clipboard")
        case .displays: return L.t("menu_displays")
        }
    }

    @ViewBuilder
    private func content(_ p: OrbPage) -> some View {
        switch p {
        case .audio: audio
        case .shortcuts: shortcuts
        case .clipboard: clipboard
        case .displays: displays
        }
    }

    // 声音与画质（原来「声音」「麦克风」「画质」三颗按钮合成这一颗）：
    // 三段：声音（播放 / 麦克风 / 音画同步+缓冲）→ 画质（五档预设收成一行分段）→ 编码（自动 + 各格式一行分段）。
    // 面板里不再出现打勾：开关就是开关、互斥就是分段、点一下就执行的就是 ›。长说明一律收进行内 ⓘ（点按弹提示），
    // 只有选中的档位下面留一行摘要（如「1080p · 60 fps · 4 Mbps」）。低频三项（自适应分辨率 / 高分辨率补屏 /
    // 适配当前画面）折进「更多（高级）」，默认收起 —— 和桌面端、安卓端同一套形态与顺序。
    private var audio: some View {
        VStack(spacing: 2) {
            toggleRow(L.t("play_audio"), hint: L.t("play_audio_desc"), on: session.audioOn) {
                session.setAudio(!session.audioOn)
            }
            // 麦克风：把本机的麦克风送给对方（对方不支持、或只看不控时不显示）
            if session.micState != nil, !session.viewOnly {
                toggleRow(L.t("menu_mic"), hint: L.t("mic_row_desc"), on: session.micOn) {
                    session.setMic(!session.micOn)
                }
            }
            toggleRow(L.t("av_sync"), hint: L.t("av_sync_desc"), on: session.avSyncOn) {
                session.setAvSync(!session.avSyncOn)
            }
            if session.avSyncOn { bufferRow }

            groupGap

            // 画质：五档预设 + 第 6 档「自定义」压成一行分段。说明不再是每档两行（五档就是十行），
            // 只给选中的那一档留一行摘要；选中「自定义」（或当前值对不上任何预设）时，
            // 下面摊开分辨率 / 帧率 / 码率三项自己调
            let presetIdx = Preset.allCases.firstIndex { Preset.match(session.quality) == $0 } ?? -1
            presetRow(selected: presetIdx)
            if customOpen || presetIdx < 0 { customLines }

            groupGap

            // 编码：自动 + 各可用格式（原来「自动」和两个格式各占一行、还各带一行说明）
            let usable = session.usableCodecs
            let auto = app.settings.codec.isEmpty || !usable.contains(where: { $0.wire == app.settings.codec })
            let codecLabels = [L.t("codec_auto_value", usable.first?.short ?? "H.264")] + usable.map(\.label)
            let codecSel = auto
                ? 0
                : (usable.firstIndex(where: { $0.wire == session.quality.codec.wire }).map { $0 + 1 } ?? 0)
            titledSegRow(L.t("group_codec"), hint: L.t("codec_desc"), labels: codecLabels, selected: codecSel,
                         columns: min(3, max(1, codecLabels.count))) { k in
                if k == 0 { session.setCodec(nil) } else { session.setCodec(usable[k - 1]) }
            }

            groupGap

            // 手机上一转屏就得用它重报尺寸：常显一颗按钮，不折进「更多」里，
            // 而且它是一段动作、不是一项状态，所以做成整行胶囊（原来那行为带 › 的条目，看着像能点进去第二层）
            if UIDevice.current.userInterfaceIdiom == .phone {
                pillAction(L.t("fit_now")) { session.fitViewport() }
            }

            advancedRow
            if advancedOpen {
                // 控制端的开关（记在设置里，见 AppSettings.adaptiveRes）：对方补屏用的虚拟显示器按本机屏幕大小建
                toggleRow(L.t("adaptive_res"), hint: L.t("adaptive_res_desc"), on: app.settings.adaptiveRes) {
                    app.settings.adaptiveRes.toggle()
                    session.pushAdaptive()
                }
                // 补屏清不清楚由用户定（见 AppSettings.hidpi）：2 倍屏字大又清楚，但不是每块屏都吃得消
                toggleRow(L.t("hidpi"), hint: L.t("hidpi_desc"), on: app.settings.hidpi) {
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
                    .padding(.horizontal, 8)
                    .padding(.top, 4)
            }
        }
    }

    /// 分段之间的分隔：一条细线，替掉原来每段前后的 Divider 与多余留白
    private var groupGap: some View {
        Divider().overlay(hairline).padding(.vertical, 3)
    }

    /// 一行开关：标题 + 紧跟标题的 ⓘ（说明入口），右边系统开关。标题区和开关都能点，语义一致。
    /// ⓘ 不往右推：说明属于这一行标题，贴着标题才好找（右边留给开关）
    private func toggleRow(_ title: String, hint: String? = nil, on: Bool,
                           action: @escaping () -> Void) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 6) {
                Button {
                    UIImpactFeedbackGenerator(style: .light).impactOccurred()
                    action()
                } label: {
                    Text(title)
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(ink)
                        .lineLimit(1)
                        .shadow(color: .black.opacity(0.45), radius: 1, y: 0.5)
                        .padding(.vertical, 8)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(title)
                .accessibilityAddTraits(on ? .isSelected : [])
                if let hint { hintButton(hint) }
                Spacer(minLength: 6)
                Toggle("", isOn: Binding(get: { on }, set: { _ in action() }))
                    .labelsHidden()
                    .controlSize(.mini)
                    .accessibilityLabel(title)
            }
            .frame(height: 38)
            if let hint { hintText(hint) }
        }
        .padding(.horizontal, 8)
    }

    /// 一段动作做成一颗按钮：整行一颗胶囊，按一下就执行，没有选中态、也不带 ›（那不是第二层入口）
    private func pillAction(_ title: String, action: @escaping () -> Void) -> some View {
        Button {
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
            action()
        } label: {
            Text(title)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(ink)
                .lineLimit(1)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 8)
                .background {
                    RoundedRectangle(cornerRadius: 9, style: .continuous)
                        .fill(Color.white.opacity(0.16))
                }
                .overlay {
                    RoundedRectangle(cornerRadius: 9, style: .continuous)
                        .strokeBorder(Color.white.opacity(0.24), lineWidth: 0.5)
                }
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(title)
        .padding(.horizontal, 8)
        .padding(.vertical, 2)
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

    /// 标题 + 整行等宽分段（互斥项都走它）：标题一行小字，下面是胶囊，选中项下面可带一行摘要
    private func titledSegRow(_ title: String, hint: String? = nil, labels: [String],
                              selected: Int, columns: Int, caption: String? = nil,
                              pick: @escaping (Int) -> Void) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                Text(title)
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(ink)
                    .shadow(color: .black.opacity(0.45), radius: 1, y: 0.5)
                if let hint { hintButton(hint) }
                Spacer(minLength: 0)
            }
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
        .padding(.horizontal, 8)
        .padding(.bottom, 2)
    }

    /// 画质那一行：五档预设 + 第 6 档「自定义」。点预设就换档；点「自定义」只摊开三项手动设置，
    /// 不偷偷改当前值（当前值对不上任何预设时这一档本来就是选中态）
    private func presetRow(selected presetIdx: Int) -> some View {
        let names = Preset.allCases.map { L.t("preset_\($0.rawValue)") } + [L.t("quality_custom_short")]
        let sel = presetIdx >= 0 ? presetIdx : Preset.allCases.count
        return VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                Text(L.t("group_picture"))
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(ink)
                    .shadow(color: .black.opacity(0.45), radius: 1, y: 0.5)
                Spacer(minLength: 0)
            }
            segPills(names, selected: sel, columns: names.count) { k in
                guard k < Preset.allCases.count else {
                    // 第 6 档：自定义。只开合三项手动设置，画质等用户真改了才发
                    withAnimation(.snappy(duration: 0.2, extraBounce: 0)) { customOpen.toggle() }
                    return
                }
                let p = Preset.allCases[k]
                // 换预设不动格式的选择方式：手动选的就还是手动选的
                var q = p.quality(session.quality.codec)
                q.manualCodec = session.quality.manualCodec
                session.setQuality(q)
                app.settings.preset = p.rawValue
                if customOpen { withAnimation(.snappy(duration: 0.2, extraBounce: 0)) { customOpen = false } }
            }
            Text(qualityCaption(presetIdx))
                .font(.caption2)
                .foregroundStyle(inkFaint)
                .lineLimit(1)
                .minimumScaleFactor(0.75)
                .shadow(color: .black.opacity(0.34), radius: 1, y: 0.5)
        }
        .padding(.horizontal, 8)
        .padding(.bottom, 2)
    }

    /// 「自定义」展开后的一行分段：标题 + 整行等宽胶囊，当前值不在选项里就不选中
    private func segLine(_ title: String, labels: [String], values: [Int], current: Int,
                         pick: @escaping (Int) -> Void) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            Text(title)
                .font(.caption.weight(.medium))
                .foregroundStyle(inkSub)
            segPills(labels, selected: values.firstIndex(of: current) ?? -1,
                     columns: labels.count) { k in pick(values[k]) }
        }
        .padding(.horizontal, 8)
        .padding(.bottom, 4)
    }

    /// 自定义的三项：分辨率上限 / 帧率 / 码率，改哪项发哪项（其余保持当前值）
    private var customLines: some View {
        VStack(alignment: .leading, spacing: 2) {
            segLine(L.t("quality_res"),
                    labels: ["720p", "1080p", "1440p", L.t("quality_res_original")],
                    values: [720, 1080, 1440, 0], current: session.quality.maxShort) { v in
                applyCustom(maxShort: v)
            }
            segLine(L.t("quality_fps"), labels: ["60", "90", "120"],
                    values: [60, 90, 120], current: session.quality.fps) { v in
                applyCustom(fps: v)
            }
            segLine(L.t("quality_kbps"), labels: ["1.2", "4", "8", "16", "30"],
                    values: [1200, 4000, 8000, 16000, 30000], current: session.quality.kbps) { v in
                applyCustom(kbps: v)
            }
        }
        .padding(.bottom, 2)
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

    /// 「更多（高级）」：低频三项折进来，展开状态这次会话内保持
    private var advancedRow: some View {
        Button {
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
            withAnimation(.snappy(duration: 0.22, extraBounce: 0)) { advancedOpen.toggle() }
        } label: {
            HStack(spacing: 6) {
                Text(L.t("more_advanced"))
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(inkSub)
                Spacer(minLength: 0)
                Image(systemName: "chevron.right")
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(inkSub)
                    .rotationEffect(.degrees(advancedOpen ? 90 : 0))
            }
            .padding(.horizontal, 8)
            .frame(height: 34)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(L.t("more_advanced"))
    }

    /// 同步缓冲档位：打开同步后声音多缓冲这么久（画面跟着推迟同样多，音画仍对齐）。
    /// 四档等宽一行，和桌面端 / 安卓端声音菜单里的分段按钮一致
    private var bufferRow: some View {
        VStack(alignment: .leading, spacing: 5) {
            HStack(spacing: 6) {
                Text(L.t("av_buffer"))
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(ink)
                    .shadow(color: .black.opacity(0.45), radius: 1, y: 0.5)
                hintButton(L.t("av_buffer_desc"))
                Spacer(minLength: 0)
            }
            segPills(AvBuffer.levelsMs.map { $0 == 0 ? L.t("av_buffer_off") : L.t("av_buffer_ms", $0) },
                     selected: AvBuffer.levelsMs.firstIndex(of: session.avBufferMs) ?? 0,
                     columns: AvBuffer.levelsMs.count) { k in
                session.setAvBufferMs(AvBuffer.levelsMs[k])
            }
            hintText(L.t("av_buffer_desc"))
        }
        .padding(.horizontal, 8)
        .padding(.top, 2)
        .padding(.bottom, 5)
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

    /// 状态条上的其余按钮：都在同一行里横着滑，不再有「更多」那层折叠。
    /// 麦克风已并入「声音与画质」面板；锁定鼠标 / 防窥模式 / 游戏按键 / 清除解锁密码
    /// 这些低频开关搬到了设置页（见 SettingsView 的「远程控制」段）
    @ViewBuilder
    private var moreButtons: some View {
        if computer, app.settings.chipShown("restart") {
            chip("arrow.clockwise", L.t("menu_restart_capture")) {
                UIImpactFeedbackGenerator(style: .medium).impactOccurred()
                actions.rebuildCapture()
            }
        }
        // 对方的屏幕锁着但本机没记着密码、自动弹窗被划掉了：这里手动再要一次。
        // 对方没开「允许远程解锁本机屏幕」或者版本旧的时候不显示这个按钮
        if session.unlockable, !session.viewOnly, app.settings.chipShown("unlock") {
            chip("lock.open", L.t("unlock_menu")) { session.askUnlock(nil) }
        }
        if !session.viewOnly, app.settings.chipShown("files") {
            chip("doc.badge.arrow.up", L.t("menu_files")) { actions.files() }
        }
        if app.settings.chipShown("fit") {
            chip("arrow.down.right.and.arrow.up.left", L.t("menu_fit")) { actions.fit() }
        }
        if app.settings.chipShown("tips") {
            chip("hand.raised", L.t("menu_help")) { actions.tips() }
        }
        // 「回到首页」用 house：回首页是回家，断开是离开这台机器（矩形+向右箭头），两者不混
        if app.settings.chipShown("minimize") {
            chip("house", L.t("menu_minimize")) { actions.minimize() }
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
                        // 箭头与左侧行图标同色（都用 ink）：之前用 inkFaint，在玻璃上暗到快看不见
                        .foregroundStyle(ink)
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
    case audio, shortcuts, clipboard, displays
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
