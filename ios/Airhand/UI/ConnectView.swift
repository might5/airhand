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
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    header
                    if app.settings.server.trimmingCharacters(in: .whitespaces).isEmpty {
                        setupCard
                    }
                    if let s = app.session, s.phase == .live, !app.showingSession {
                        liveCard(s)
                    }
                    codeCard
                    devices
                }
                .padding(.horizontal, 20)
                .padding(.bottom, 32)
                .frame(maxWidth: 640)
                .frame(maxWidth: .infinity)
            }
            .scrollDismissesKeyboard(.interactively)
            .background(background)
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

    /// 和桌面端 .app 同一套底色：深蓝灰 #171b26 打底，顶部一道极淡的中性白光，不带彩色
    private var background: some View {
        ZStack(alignment: .top) {
            Home.bg.ignoresSafeArea()
            RadialGradient(colors: [Color.white.opacity(0.04), .clear],
                           center: UnitPoint(x: 0.5, y: -0.02), startRadius: 0, endRadius: 420)
                .ignoresSafeArea()
        }
    }

    private var header: some View {
        HStack(alignment: .center) {
            HStack(spacing: 10) {
                Image("Logo").resizable().frame(width: 34, height: 34).clipShape(RoundedRectangle(cornerRadius: 9, style: .continuous))
                Text("Airhand").font(.system(size: 28, weight: .bold, design: .rounded)).foregroundStyle(Home.text)
            }
            Spacer()
            HStack(spacing: 10) {
                ServerPill(app: app)
                Button { app.showSettings = true } label: {
                    Image(systemName: "gearshape")
                        .font(.system(size: 15, weight: .semibold))
                        .foregroundStyle(Home.text)
                        .frame(width: 34, height: 34)
                        // 和工具栏、状态胶囊同一套液态玻璃，不再是纯色圆底
                        .background { GlassSurface(Circle()) }
                }
                .buttonStyle(.plain)
                .accessibilityLabel(L.t("tab_settings"))
            }
        }
        .padding(.top, 12)
    }

    private var setupCard: some View {
        Card(fill: Home.card, line: Home.edge) {
            VStack(alignment: .leading, spacing: 10) {
                Label(L.t("setup_server_title"), systemImage: "server.rack").font(.headline).foregroundStyle(Home.text)
                Text(L.t("setup_server_body")).font(.subheadline).foregroundStyle(Home.text2)
                Button(L.t("go_settings")) { app.showSettings = true }.buttonStyle(SecondaryButtonStyle(tint: Home.text, fill: Home.soft, line: Home.edge))
            }
        }
    }

    private func liveCard(_ s: RemoteSession) -> some View {
        Button { app.showingSession = true } label: {
            HStack(spacing: 12) {
                DeviceIcon(os: s.os, size: 40, solid: Home.avatarFill, lineColor: Home.edge2, iconTint: Home.text)
                VStack(alignment: .leading, spacing: 2) {
                    Text(s.hostName).font(.headline).foregroundStyle(Home.text)
                    Text(L.t("session_live_card")).font(.caption).foregroundStyle(Home.text2)
                }
                Spacer()
                Image(systemName: "arrow.up.left.and.arrow.down.right").foregroundStyle(Home.text3)
            }
            .padding(14)
            .background(Home.hero, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
        }
        .buttonStyle(.plain)
    }

    // ── 控制码 ──

    private var connecting: Bool { app.connectingCode != nil && app.connectingCode == Code.parse(digits) }

    private var codeCard: some View {
        Card(padding: 20, fill: Home.card, line: Home.edge) {
            VStack(alignment: .leading, spacing: 16) {
                VStack(alignment: .leading, spacing: 4) {
                    Text(L.t("connect_title")).font(.title3.weight(.bold)).foregroundStyle(Home.text)
                    Text(L.t("connect_hint")).font(.subheadline).foregroundStyle(Home.text2)
                }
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
                    PasteButton(payloadType: String.self) { strings in
                        guard let code = strings.lazy.compactMap({ Code.find($0) }).first else {
                            DispatchQueue.main.async { app.show(L.t("connect_no_code_in_clipboard")) }
                            return
                        }
                        DispatchQueue.main.async { digits = code }
                    }
                    .labelStyle(.titleAndIcon)
                    .buttonBorderShape(.roundedRectangle(radius: 12))
                    .tint(Home.soft)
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
        VStack(alignment: .leading, spacing: 10) {
            SectionTitle(text: L.t("my_devices"), color: Home.text2)
            if app.devices.list.isEmpty {
                Card(fill: Home.card, line: Home.edge) {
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

    private func delete(_ d: SavedDevice) {
        if app.session?.code == d.code { app.closeSession() }
        app.devices.remove(d.code)
        app.show(L.t("device_deleted", d.title), action: L.t("undo")) { app.devices.restore(d) }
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
                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                        .stroke(error ? Home.bad.opacity(0.8) : (active ? Home.accent : Home.edge), lineWidth: active || error ? 2 : 1)
                    Text(ch).font(.system(size: 26, weight: .semibold, design: .rounded)).monospacedDigit().foregroundStyle(Home.text)
                    if active && ch.isEmpty {
                        RoundedRectangle(cornerRadius: 1).fill(Home.accent).frame(width: 2, height: 24)
                            .modifier(Blink())
                    }
                }
                .frame(height: 58)
                if i == 2 { Spacer().frame(width: 6) }
            }
        }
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

/// 与服务器的连接状态
struct ServerPill: View {
    let app: AppModel

    var body: some View {
        switch app.controller.server {
        case .connected: StatusPill(color: Home.good, text: L.t("server_online"), fill: Home.soft, line: Home.edge, textColor: Home.text2)
        case .connecting: StatusPill(color: Home.warn, text: L.t("server_connecting"), spinning: true, fill: Home.soft, line: Home.edge, textColor: Home.text2)
        case .disconnected: StatusPill(color: Home.bad, text: L.t("server_offline"), fill: Home.soft, line: Home.edge, textColor: Home.text2)
        }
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

    var body: some View {
        Button {
            if waiting { return }
            app.connect(code: device.code)
        } label: {
            HStack(spacing: 14) {
                DeviceIcon(os: device.os, solid: Home.avatarFill, lineColor: Home.edge2, iconTint: Home.text)
                VStack(alignment: .leading, spacing: 3) {
                    Text(device.title).font(.headline).foregroundStyle(Home.text).lineLimit(1)
                    if waiting {
                        Text(L.t("device_waiting")).font(.caption).foregroundStyle(Home.warn)
                    } else {
                        Text([Code.format(device.code), device.hostOs, relativeTime(device.lastConnected)]
                            .filter { !$0.isEmpty }.joined(separator: " · "))
                            .font(.caption).foregroundStyle(Home.text2).lineLimit(1)
                    }
                }
                Spacer(minLength: 8)
                if connecting {
                    ProgressView().tint(Home.accent)
                } else if waiting {
                    Button(L.t("cancel")) { app.closeSession() }.buttonStyle(SecondaryButtonStyle(tint: Home.text2, fill: Home.soft, line: Home.edge))
                } else {
                    Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(Home.text3)
                }
            }
            .padding(14)
            .background(Home.card, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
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
