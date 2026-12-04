import SwiftUI
import UIKit

/// 首页（远程）：输入 6 位控制码，或者从“我的设备”里点一下就连
struct ConnectView: View {
    @Bindable var app: AppModel
    @State private var digits = ""
    @FocusState private var focused: Bool
    @State private var renaming: SavedDevice?
    @State private var newName = ""
    @State private var deleting: SavedDevice?

    var body: some View {
        NavigationStack {
            // 首页三块玻璃（右上状态药丸、控制码卡里的粘贴胶囊、底部 dock）放进同一个
            // `GlassEffectContainer`：Liquid Glass 规范要求同屏相邻玻璃统一容器采样，
            // 由系统合并成一批合成，而不是每块各自对背景采样一遍（也省掉多份常驻离屏缓冲）。
            GlassGroup(spacing: 20) {
                ScrollView {
                    // 区块间距 20 → 28、卡片内 padding 与行距同步放大：首页原来上下挤在一起，
                    // 卡片之间几乎贴边；这里统一放宽一档，不是只动一两处
                    VStack(alignment: .leading, spacing: 28) {
                        header
                        if app.settings.server.trimmingCharacters(in: .whitespaces).isEmpty {
                            setupCard
                        }
                        if let s = app.session, s.phase == .live, !app.showingSession {
                            liveCard(s)
                        }
                        codeSection
                        devices
                    }
                    .padding(.horizontal, 20)
                    .padding(.top, 4)
                    .padding(.bottom, 84)    // 给底部液态玻璃 dock 留出位置（装饰胶囊约 40pt + 4pt 底距 + 余量）
                    .frame(maxWidth: 640)
                    .frame(maxWidth: .infinity)
                }
                .scrollDismissesKeyboard(.interactively)
                .background(background)
                // dock 浮在内容之上（不是 safeAreaInset）：滚动时玻璃底下的内容会跟着动，才是 dock 的观感
                .overlay(alignment: .bottom) { dock }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .toolbar(.hidden, for: .navigationBar)
        }
        .alert(L.t("rename"), isPresented: Binding(get: { renaming != nil }, set: { if !$0 { renaming = nil } })) {
            TextField(L.t("device_name_placeholder"), text: $newName)
            Button(L.t("save")) {
                if let d = renaming { app.devices.rename(d.code, to: newName) }
                renaming = nil
            }
            Button(L.t("cancel"), role: .cancel) { renaming = nil }
        }
        .confirmationDialog(L.t("device_delete_title"), isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }),
                            titleVisibility: .visible, presenting: deleting) { d in
            Button(L.t("delete"), role: .destructive) { delete(d) }
        } message: { d in
            Text(L.t("device_delete_text", d.title))
        }

    }

    /// 底色仍是定稿的 #1C1C1C，但补一层**极淡**的径向提亮。
    ///
    /// 苹果 Dock 的玻璃之所以看得出磨砂，是因为底下有壁纸/内容可被采样。纯平色上
    /// 系统 `Glass.regular` 采样不到任何层次，玻璃就等于隐形——上一版就是拿白色 tint
    /// 去补这个缺口，那是用染色替玻璃撑场面，不符合规范。
    /// 现在把层次还给背景（浓度 0.07，肉眼几乎不成渐变），玻璃得以恢复不染色的标准形态。
    private var background: some View {
        ZStack {
            Home.bg
            RadialGradient(colors: [Color.white.opacity(0.07), Color.white.opacity(0)],
                           center: UnitPoint(x: 0.5, y: 0.94),
                           startRadius: 0, endRadius: 430)
        }
        .ignoresSafeArea()
    }

    private var header: some View {
        HStack(alignment: .center) {
            HStack(spacing: 10) {
                // 左上角就是 App 自己的图标（真实资源），不再自绘一套
                AppMark(size: 34)
                Text("Airhand").font(.system(size: 28, weight: .bold, design: .rounded)).foregroundStyle(Home.text)
            }
            Spacer(minLength: 8)
            // 状态与设置合成同一颗药丸（左状态点 + 文字 + 右齿轮），齿轮不再单独占一颗圆形按钮
            ServerPill(app: app)
        }
        .padding(.top, 8)
    }

    private var setupCard: some View {
        Card(padding: 20, fill: Home.cardFill, line: Home.edge) {
            VStack(alignment: .leading, spacing: 14) {
                Label(L.t("setup_server_title"), systemImage: "server.rack").font(.headline).foregroundStyle(Home.text)
                Text(L.t("setup_server_body")).font(.subheadline).foregroundStyle(Home.text2)
                Button(L.t("go_settings")) { app.showSettings = true }.buttonStyle(SecondaryButtonStyle(tint: Home.text, fill: Home.soft, line: Home.edge))
            }
        }
    }

    /// 会话刚接上时 hostOs 可能还是空的（对端还没回 grant），这时用“我的设备”里存过的系统兜底，
    /// 否则同一台机器会在上面显示中性图标、在下面显示它的真实机身，看起来像两台
    private func liveOs(_ s: RemoteSession) -> OsKind {
        if s.os != .unknown { return s.os }
        return app.devices.list.first { $0.code == s.code }?.os ?? .unknown
    }

    private func liveCard(_ s: RemoteSession) -> some View {
        Button { app.showingSession = true } label: {
            HStack(spacing: 13) {
                // 和下面“我的设备”共用同一枚拟物图标（DeviceThumb）：同一台机器在两处长得一样，
                // 不再用 SF Symbol 的扁平方框，靠机身轮廓区分系统
                DeviceThumb(os: liveOs(s), size: 46)
                VStack(alignment: .leading, spacing: 4) {
                    Text(s.hostName).font(.headline).foregroundStyle(Home.text)
                    HStack(spacing: 6) {
                        Circle().fill(Home.good).frame(width: 6, height: 6)
                        Text(L.t("session_live_card")).font(.caption).foregroundStyle(Home.text2)
                    }
                }
                Spacer(minLength: 8)
                Image(systemName: "arrow.up.left.and.arrow.down.right")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(Home.text3)
            }
            .padding(16)
            .background {
                // 高亮：会话还在跑，这张卡要压过下面的普通设备行——底色叠一层品牌渐变，
                // 外圈一圈品牌描边，再加一层同色柔光，不是只把文字调亮
                RoundedRectangle(cornerRadius: 18, style: .continuous)
                    .fill(Home.item)
                    .overlay {
                        RoundedRectangle(cornerRadius: 18, style: .continuous)
                            .fill(LinearGradient(colors: [Home.brand1.opacity(0.18), Home.brand3.opacity(0.10)],
                                                 startPoint: .topLeading, endPoint: .bottomTrailing))
                    }
            }
            .overlay {
                RoundedRectangle(cornerRadius: 18, style: .continuous)
                    .strokeBorder(LinearGradient(colors: [Home.brand1.opacity(0.85), Home.brand3.opacity(0.55)],
                                                 startPoint: .topLeading, endPoint: .bottomTrailing),
                                  lineWidth: 1.2)
            }
            .shadow(color: Home.brand1.opacity(0.26), radius: 14, y: 4)
        }
        .buttonStyle(.plain)
    }

    // ── 控制码 ──

    private var connecting: Bool { app.connectingCode != nil && app.connectingCode == Code.parse(digits) }

    /// 标题在卡片外、左对齐；卡片里只留 6 个格子和下面的粘贴 / 连接
    private var codeSection: some View {
        VStack(alignment: .leading, spacing: 14) {
            VStack(alignment: .leading, spacing: 6) {
                Text(L.t("connect_title")).font(.title3.weight(.bold)).foregroundStyle(Home.text)
                Text(L.t("connect_hint")).font(.caption).foregroundStyle(Home.text3)
            }
            .padding(.leading, 4)
            codeCard
        }
    }

    private var codeCard: some View {
        Card(padding: 22, fill: Home.cardFill, line: Home.edge) {
            VStack(alignment: .leading, spacing: 18) {
                CodeBoxes(digits: digits, focused: focused, error: app.connectError != nil)
                    .contentShape(Rectangle())
                    .onTapGesture { focused = true }
                    .overlay {
                        TextField("", text: $digits)
                            .keyboardType(.numberPad)
                            .textContentType(.oneTimeCode)
                            .focused($focused)
                            .opacity(0.01)
                            .onChange(of: digits) { _, v in onDigits(v) }
                    }
                if let e = app.connectError {
                    Label(e, systemImage: "exclamationmark.circle.fill")
                        .font(.footnote).foregroundStyle(Home.errorText)
                        .fixedSize(horizontal: false, vertical: true)
                        .transition(.opacity)
                }
                HStack(spacing: 10) {
                    pastePill
                    Button {
                        if connecting { app.closeSession() } else { submit() }
                    } label: {
                        HStack(spacing: 8) {
                            if connecting { ProgressView().tint(Home.brandText) }
                            Text(connecting ? L.t("connecting") : L.t("connect"))
                        }
                    }
                    .buttonStyle(PrimaryButtonStyle(enabled: Code.parse(digits) != nil, fill: Home.brand, text: Home.brandText))
                    .disabled(Code.parse(digits) == nil)
                }
            }
        }
        .animation(.easeInOut(duration: 0.2), value: app.connectError)
    }

    /// 粘贴：药丸形状的液态玻璃，和状态胶囊 / 工具栏同一套玻璃衬底。
    ///
    /// 系统 `PasteButton` 只能改 tint 和圆角形状，画不出玻璃，所以这里自己画外观：
    /// 一层胶囊玻璃 + 图标文字，`PasteButton` 只作为透明点击载体铺满整颗药丸。
    private var pastePill: some View {
        HStack(spacing: 6) {
            Image(systemName: "doc.on.clipboard").font(.system(size: 15, weight: .medium))
            Text(L.t("connect_paste")).font(.subheadline.weight(.semibold))
        }
        .foregroundStyle(Home.text)
        .padding(.horizontal, 18)
        .frame(height: 44)
        // 严格按苹果 Dock 的标准：整块是**不染色的**系统 `Glass.regular`，边缘折光由系统给，
        // 不再手写描边、不垫衬底。整颗药丸都可点（PasteButton 铺满），所以带 `interactive()`，
        // 按压时由系统出高光与形变，和 Dock 里按图标同一套反馈。
        .background { OrbGlassSurface(shape: Capsule(), interactive: true) }
        .overlay {
            PasteButton(payloadType: String.self) { strings in
                guard let code = strings.lazy.compactMap({ Code.find($0) }).first else {
                    DispatchQueue.main.async { app.show(L.t("connect_no_code_in_clipboard")) }
                    return
                }
                DispatchQueue.main.async { digits = code }
            }
            .labelStyle(.titleAndIcon)
            .buttonBorderShape(.capsule)
            .tint(.clear)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .opacity(0.02)   // 只留点击：外观由上面的胶囊玻璃负责
        }
        .contentShape(Capsule())
    }

    private func onDigits(_ v: String) {
        let clean = String(v.filter { $0.isASCII && $0.isNumber }.prefix(6))
        if clean != v { digits = clean; return }
        if app.connectError != nil { app.connectError = nil }
        if clean.count == 6 { submit() }
    }

    private func submit() {
        guard let code = Code.parse(digits) else {
            if digits.count == 6 { app.connectError = L.t("problem_invalid_code") }
            return
        }
        focused = false
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        app.connect(code: code)
    }

    // ── 我的设备 ──

    private var devices: some View {
        VStack(alignment: .leading, spacing: 14) {
            SectionTitle(text: L.t("my_devices"), color: Home.text2)
            if app.devices.list.isEmpty {
                Card(fill: Home.cardFill, line: Home.edge) {
                    HStack(spacing: 12) {
                        Image(systemName: "sparkles.tv").font(.title2).foregroundStyle(Home.text3)
                        Text(L.t("my_devices_empty")).font(.subheadline).foregroundStyle(Home.text2)
                    }
                }
            } else {
                ForEach(app.devices.list) { d in
                    DeviceRow(app: app, device: d)
                        .contextMenu {
                            Button { newName = d.title; renaming = d } label: { Label(L.t("rename"), systemImage: "pencil") }
                            Button {
                                UIPasteboard.general.string = Code.format(d.code)
                                app.show(L.t("copied"))
                            } label: { Label(L.t("copy_code"), systemImage: "doc.on.doc") }
                            Button(role: .destructive) { deleting = d } label: { Label(L.t("delete"), systemImage: "trash") }
                        }
                }
            }
        }
    }

    // ── 底部 dock（纯装饰）──

    /// iOS 底部液态玻璃 dock：一颗悬浮的胶囊，只做装饰，不承担任何导航或切换作用。
    /// 首页现在**只剩这一处**液态玻璃（另外两颗药丸已改实色）：它浮在滚动内容之上，
    /// 是唯一「底下真有东西可透」的位置，玻璃用在这里才是它该用的地方。
    /// 内容只有一行：心电图（脉波）图标 + 一句标语。
    private var dock: some View {
        HStack(spacing: 8) {
            // 心电图只做装饰，跟着旁边的文字一起用文字色（Home.text2），
            // 不再走品牌紫→蓝→青渐变——dock 上唯一的彩色留给「当前这一步」的控制码焦点格。
            PulseLine()
                .stroke(Home.text2, style: StrokeStyle(lineWidth: 1.6, lineCap: .round, lineJoin: .round))
                .frame(width: 22, height: 14)
            Text(L.t("home_tagline"))
                .font(.system(size: 12.5, weight: .medium))
                .kerning(0.3)
                .foregroundStyle(Home.text2)
                .fixedSize()
        }
        .padding(.horizontal, 18)
        .padding(.vertical, 12)
        .background {
            // 严格按苹果 Dock 的标准：不染色的系统 `Glass.regular`，边缘折光与高光全由系统给，
            // 不手写描边、不垫任何衬底（Dock 就是一块纯系统玻璃承载内容）。
            OrbGlassSurface(shape: Capsule())
        }
        .padding(.bottom, 4)
        .allowsHitTesting(false)     // 纯装饰：不拦滚动和点击
        .accessibilityHidden(true)
    }

    private func delete(_ d: SavedDevice) {
        if app.session?.code == d.code { app.closeSession() }
        app.devices.remove(d.code)
        app.show(L.t("device_deleted", d.title), action: L.t("undo")) { app.devices.restore(d) }
    }
}

/// 参考稿风格的心电图（脉波）线：一线平走、两道小起伏、中间一记尖峰加回落，纯装饰。
/// 只画线，颜色/线宽由调用方的 `stroke` 决定。
struct PulseLine: Shape {
    func path(in rect: CGRect) -> Path {
        let sx = rect.width / 22, sy = rect.height / 14
        func p(_ x: CGFloat, _ y: CGFloat) -> CGPoint {
            CGPoint(x: rect.minX + x * sx, y: rect.midY + (y - 7) * sy)
        }
        var path = Path()
        path.move(to: p(0, 7))
        path.addLine(to: p(3.2, 7))
        path.addLine(to: p(5.0, 4.6))
        path.addLine(to: p(6.8, 7))
        path.addLine(to: p(9.2, 7))
        path.addLine(to: p(10.9, 0.8))
        path.addLine(to: p(12.6, 13.2))
        path.addLine(to: p(14.3, 7))
        path.addLine(to: p(16.8, 7))
        path.addLine(to: p(18.3, 5.1))
        path.addLine(to: p(19.8, 7))
        path.addLine(to: p(22, 7))
        return path
    }
}

/// 6 个数字格子
struct CodeBoxes: View {
    let digits: String
    let focused: Bool
    let error: Bool

    var body: some View {
        HStack(spacing: 8) {
            ForEach(0..<6, id: \.self) { i in
                let ch = i < digits.count ? String(digits[digits.index(digits.startIndex, offsetBy: i)]) : ""
                let active = focused && i == min(digits.count, 5)
                ZStack {
                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                        .fill(Home.well)
                    // 焦点格只在描边上做文章：2pt 品牌渐变描边 + 外发光，格子里不铺填充。
                    // 以前这里叠过一层 Home.focusWell，整格发蓝，看着像被选中高亮的按钮，去掉。
                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                        .strokeBorder(boxLine(active: active), lineWidth: active || error ? 2 : 1)
                    Text(ch).font(.system(size: 26, weight: .semibold, design: .rounded)).monospacedDigit().foregroundStyle(Home.text)
                    if active && ch.isEmpty {
                        // 光标也用同一道渐变，聚焦的这一格从框到光标是一整套颜色
                        RoundedRectangle(cornerRadius: 1).fill(Home.focusLine).frame(width: 2, height: 24)
                            .modifier(Blink())
                    }
                }
                .frame(height: 58)
                .shadow(color: active ? Home.focusGlow.opacity(0.45) : .clear, radius: 10)
                if i == 2 { Spacer().frame(width: 6) }
            }
        }
    }

    /// 描边：出错优先红，其次是焦点格的品牌渐变，其余保持中性描边
    private func boxLine(active: Bool) -> AnyShapeStyle {
        if error { return AnyShapeStyle(Home.bad.opacity(0.8)) }
        if active { return AnyShapeStyle(Home.focusLine) }
        return AnyShapeStyle(Home.edge)
    }
}

private struct Blink: ViewModifier {
    @State private var on = true
    func body(content: Content) -> some View {
        content.opacity(on ? 1 : 0).onAppear {
            withAnimation(.easeInOut(duration: 0.55).repeatForever()) { on = false }
        }
    }
}

/// 与服务器的连接状态 + 设置入口：**一颗**药丸。
///
/// 以前是「状态胶囊 + 旁边一颗独立齿轮圆钮」两个控件，占位宽、看着是两件东西；
/// 参照定稿截图收成一整颗胶囊：左状态点 + 文案 + 右齿轮，同一块液态玻璃、同一道描边，
/// 齿轮只是胶囊里的右半段（点击仍打开设置），不再自带圆形底。
struct ServerPill: View {
    let app: AppModel

    /// 三种连接状态各自的点色 / 文案 / 是否在转
    private var state: (color: Color, text: String, spinning: Bool) {
        switch app.controller.server {
        case .connected: return (Home.good, L.t("server_online"), false)
        case .connecting: return (Home.warn, L.t("server_connecting"), true)
        case .disconnected: return (Home.bad, L.t("server_offline"), false)
        }
    }

    var body: some View {
        let s = state
        HStack(spacing: 4) {
            HStack(spacing: 6) {
                if s.spinning {
                    ProgressView().controlSize(.mini).tint(s.color)
                } else {
                    Circle().fill(s.color)
                        .frame(width: 8, height: 8)
                        .shadow(color: s.color.opacity(0.8), radius: 4)
                }
                Text(s.text)
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(Home.text2)
                    .lineLimit(1)
                    .fixedSize()
            }
            .padding(.leading, 14)
            .padding(.trailing, 4)

            Button { app.showSettings = true } label: {
                Image(systemName: "gearshape")
                    .font(.system(size: 19, weight: .medium))
                    .foregroundStyle(Home.text)
                    .frame(width: 34, height: 34)
                    .contentShape(Circle())
            }
            .buttonStyle(DockIconButtonStyle())
            .padding(.trailing, 6)
            .accessibilityLabel(L.t("tab_settings"))
        }
        .frame(height: 44)
        // Dock 标准：整颗药丸一块不染色的系统玻璃，齿轮是**玻璃上的内容**，
        // 不叠第二块玻璃（玻璃套玻璃属违规），按压反馈走内容自身的缩放，和 Dock 图标一致。
        .background { OrbGlassSurface(shape: Capsule()) }
    }
}

/// “我的设备”里的一行
struct DeviceRow: View {
    let app: AppModel
    let device: SavedDevice

    private var session: RemoteSession? { app.session?.code == device.code ? app.session : nil }

    private var waiting: Bool {
        if case .waitingHost = session?.phase { return true }
        return false
    }

    private var connecting: Bool { app.connectingCode == device.code }

    /// 会话正在跑：这台设备此刻确定在线
    private var live: Bool { session?.phase == .live }

    /// 第二行的状态词。没探测能力时只报"上次连接"，不假装在线
    private var statusText: String? {
        if live { return L.t("device_online") }
        return nil
    }

    private var statusColor: Color {
        if live { return Home.good }
        if waiting || connecting { return Home.warn }
        return Home.text3
    }

    private var detail: String {
        var parts: [String] = []
        if let s = statusText { parts.append(s) }
        if !device.hostOs.isEmpty { parts.append(device.hostOs) }
        if device.lastConnected > 0 { parts.append(relativeTime(device.lastConnected)) }
        return parts.joined(separator: " · ")
    }

    var body: some View {
        Button {
            if waiting { return }
            app.connect(code: device.code)
        } label: {
            HStack(spacing: 13) {
                DeviceThumb(os: device.os, size: 46)
                VStack(alignment: .leading, spacing: 4) {
                    Text(device.title).font(.headline).foregroundStyle(Home.text).lineLimit(1)
                    if waiting {
                        Text(L.t("device_waiting")).font(.caption).foregroundStyle(Home.warn).lineLimit(1)
                    } else {
                        HStack(spacing: 6) {
                            Circle().fill(statusColor).frame(width: 6, height: 6)
                            Text(detail).font(.caption).foregroundStyle(Home.text2).lineLimit(1)
                        }
                    }
                }
                Spacer(minLength: 8)
                if connecting {
                    ProgressView().tint(Home.brand2)
                } else if waiting {
                    Button(L.t("cancel")) { app.closeSession() }.buttonStyle(SecondaryButtonStyle(tint: Home.text2, fill: Home.soft, line: Home.edge))
                } else {
                    Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(Home.text3)
                }
            }
            .padding(16)
            .background(Home.item, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous).stroke(waiting ? Home.warn.opacity(0.4) : Home.edge))
        }
        .buttonStyle(.plain)
    }
}

/// 输入配对码（对方要求配对、或者对方的身份变了）
struct PairingSheet: View {
    let app: AppModel
    let request: AppModel.PairingRequest
    @State private var code = ""
    @FocusState private var focused: Bool
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            HStack {
                Text(L.t("pairing_title")).font(.title2.weight(.bold)).foregroundStyle(Home.text)
                Spacer()
                Button { dismiss() } label: { Image(systemName: "xmark.circle.fill").font(.title2).foregroundStyle(Home.text3) }
            }
            Label(Messages.problem(request.problem), systemImage: request.problem.kind == "hostKeyChanged" ? "exclamationmark.shield.fill" : "lock.shield.fill")
                .font(.subheadline)
                .foregroundStyle(request.problem.kind == "pairingRequired" ? Home.text2 : Home.warn)
                .fixedSize(horizontal: false, vertical: true)
            CodeBoxes(digits: code, focused: focused, error: false)
                .contentShape(Rectangle())
                .onTapGesture { focused = true }
                .overlay {
                    TextField("", text: $code).keyboardType(.numberPad).textContentType(.oneTimeCode).focused($focused).opacity(0.01)
                        .onChange(of: code) { _, v in
                            let c = String(v.filter { $0.isASCII && $0.isNumber }.prefix(6))
                            if c != v { code = c } else if c.count == 6 { submit() }
                        }
                }
            Text(L.t("pairing_hint")).font(.footnote).foregroundStyle(Home.text2)
            Button(L.t("connect")) { submit() }
                .buttonStyle(PrimaryButtonStyle(enabled: code.count == 6, fill: Home.brand, text: Home.brandText))
                .disabled(code.count != 6)
            Spacer()
        }
        .padding(24)
        .background(Home.bg.ignoresSafeArea())
        .onAppear { focused = true }
    }

    private func submit() {
        guard code.count == 6 else { return }
        dismiss()
        app.connect(code: request.code, pairing: code)
    }
}
