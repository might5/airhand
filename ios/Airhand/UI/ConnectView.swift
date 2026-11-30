import SwiftUI
import UIKit

/// 首页（远程）：输入 6 位控制码，或者从“我的设备”里点一下就连
///
/// 视觉规格跟桌面端首页（`client/src/components/ConnectView.tsx` + `styles.css` 的 `.newtab` / `.nt-card` /
/// `.code-box` / `.primary-btn` / `.device-item`）对齐：深蓝灰底 + 中上部灰蓝光晕、实色卡片配 1px 细描边、
/// 配色收敛为中性灰白（品牌紫青只留在应用标志上）、中性白金属主按钮、设备行同款浅玻璃行。
/// 只改外观，取码 / 连接 / 配对 / 改名 / 删除的逻辑与交互都没有变动。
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
                VStack(alignment: .leading, spacing: 18) {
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
                .padding(.horizontal, 16)
                .padding(.top, 6)
                .padding(.bottom, 32)
                .frame(maxWidth: 640)
                .frame(maxWidth: .infinity)
            }
            .scrollDismissesKeyboard(.interactively)
            .background(HomeBackground())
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

    private var header: some View {
        HStack(alignment: .center, spacing: 10) {
            HStack(spacing: 10) {
                Image("Logo")
                    .resizable()
                    .frame(width: 32, height: 32)
                    .clipShape(RoundedRectangle(cornerRadius: 9, style: .continuous))
                Text("Airhand")
                    .font(.system(size: 21, weight: .semibold))
                    .foregroundStyle(Home.text)
            }
            Spacer(minLength: 8)
            HStack(spacing: 8) {
                ServerPill(app: app)
                Button { app.showSettings = true } label: {
                    Image(systemName: "gearshape")
                        .font(.system(size: 15, weight: .medium))
                        .foregroundStyle(Home.text2)
                        .frame(width: 32, height: 32)
                        .background(Home.soft, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                        .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(Home.edge))
                }
                .buttonStyle(.plain)
                .accessibilityLabel(L.t("tab_settings"))
            }
        }
        .padding(.top, 8)
        .padding(.horizontal, 2)
    }

    private var setupCard: some View {
        HomeCard {
            VStack(alignment: .leading, spacing: 10) {
                HStack(spacing: 8) {
                    Image(systemName: "server.rack").font(.system(size: 13, weight: .semibold)).foregroundStyle(Home.text2)
                    Text(L.t("setup_server_title")).font(.system(size: 14, weight: .semibold)).foregroundStyle(Home.text)
                }
                Text(L.t("setup_server_body"))
                    .font(.system(size: 13)).foregroundStyle(Home.text2).lineSpacing(2)
                    .fixedSize(horizontal: false, vertical: true)
                Button(L.t("go_settings")) { app.showSettings = true }
                    .buttonStyle(HomeTextButtonStyle())
                    .padding(.top, -2)
            }
        }
    }

    private func liveCard(_ s: RemoteSession) -> some View {
        Button { app.showingSession = true } label: {
            HStack(spacing: 12) {
                HomeAvatar(os: s.os, size: 36)
                VStack(alignment: .leading, spacing: 3) {
                    Text(s.hostName).font(.system(size: 13, weight: .semibold)).foregroundStyle(Home.text).lineLimit(1)
                    Text(L.t("session_live_card")).font(.system(size: 11.5)).foregroundStyle(Home.text3).lineLimit(1)
                }
                Spacer(minLength: 8)
                Image(systemName: "arrow.up.left.and.arrow.down.right")
                    .font(.system(size: 12, weight: .semibold)).foregroundStyle(Home.text3)
            }
            .padding(.leading, 10)
            .padding(.trailing, 12)
            .padding(.vertical, 9)
            .frame(minHeight: 56)
            .background(Home.item, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(Home.good.opacity(0.3)))
        }
        .buttonStyle(.plain)
    }

    // ── 控制码 ──

    private var connecting: Bool { app.connectingCode != nil && app.connectingCode == Code.parse(digits) }

    private var codeCard: some View {
        HomeCard(padding: 20) {
            VStack(alignment: .leading, spacing: 18) {
                VStack(spacing: 12) {
                    heroIcon
                    VStack(spacing: 8) {
                        Text(L.t("connect_title"))
                            .font(.system(size: 21, weight: .semibold))
                            .foregroundStyle(Home.text)
                        Text(L.t("connect_hint"))
                            .font(.system(size: 13))
                            .foregroundStyle(Home.text2)
                            .multilineTextAlignment(.center)
                            .lineSpacing(3)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                .frame(maxWidth: .infinity)
                .padding(.top, 2)

                VStack(alignment: .leading, spacing: 8) {
                    HStack(spacing: 8) {
                        HomeLabel(text: L.t("connect_code_label"))
                        Spacer(minLength: 8)
                        PasteButton(payloadType: String.self) { strings in
                            guard let code = strings.lazy.compactMap({ Code.find($0) }).first else {
                                DispatchQueue.main.async { app.show(L.t("connect_no_code_in_clipboard")) }
                                return
                            }
                            DispatchQueue.main.async { digits = code }
                        }
                        .labelStyle(.titleAndIcon)
                        .buttonBorderShape(.roundedRectangle(radius: 8))
                        .controlSize(.small)
                        .tint(Home.soft)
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
                }

                if let e = app.connectError {
                    errorBox(e).transition(.opacity)
                }

                Button {
                    if connecting { app.closeSession() } else { submit() }
                } label: {
                    HStack(spacing: 8) {
                        if connecting { ProgressView().controlSize(.small).tint(Home.brandText) }
                        Text(connecting ? L.t("connecting") : L.t("connect"))
                    }
                }
                .buttonStyle(HomePrimaryButtonStyle(enabled: Code.parse(digits) != nil))
                .disabled(Code.parse(digits) == nil)
            }
        }
        .animation(.easeInOut(duration: 0.2), value: app.connectError)
    }

    /// 卡片头部的图标（`.hero-icon`）：56 的灰蓝实底方块，不再是品牌渐变
    private var heroIcon: some View {
        let shape = RoundedRectangle(cornerRadius: 17, style: .continuous)
        return ZStack {
            shape.fill(Home.hero)
            shape.strokeBorder(Color.white.opacity(0.09))
            Image(systemName: "desktopcomputer")
                .font(.system(size: 24, weight: .regular))
                .foregroundStyle(Home.text)
        }
        .frame(width: 56, height: 56)
        .shadow(color: .black.opacity(0.45), radius: 12, y: 8)
    }

    /// 行内错误提示（`.error-box`）：淡红底 + 细红边，不再是一行红字
    private func errorBox(_ text: String) -> some View {
        HStack(alignment: .top, spacing: 9) {
            Image(systemName: "exclamationmark.circle.fill")
                .font(.system(size: 13))
                .foregroundStyle(Home.errorText.opacity(0.9))
                .padding(.top, 1)
            Text(text)
                .font(.system(size: 13))
                .foregroundStyle(Home.errorText)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .background(Home.bad.opacity(0.09), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(Home.bad.opacity(0.26)))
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
        VStack(alignment: .leading, spacing: 8) {
            HomeSectionTitle(text: L.t("my_devices"), count: app.devices.list.isEmpty ? nil : app.devices.list.count)
            if app.devices.list.isEmpty {
                HomeCard(padding: 16) {
                    HStack(spacing: 12) {
                        Image(systemName: "sparkles.tv").font(.system(size: 18)).foregroundStyle(Home.text3)
                        Text(L.t("my_devices_empty"))
                            .font(.system(size: 13)).foregroundStyle(Home.text2)
                            .fixedSize(horizontal: false, vertical: true)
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
        .padding(.top, 4)
    }

    private func delete(_ d: SavedDevice) {
        if app.session?.code == d.code { app.closeSession() }
        app.devices.remove(d.code)
        app.show(L.t("device_deleted", d.title), action: L.t("undo")) { app.devices.restore(d) }
    }
}

/// 6 个数字格子（`.code-box`）：深色输入槽 + 细描边，填了的格子描边亮一档，当前格子一圈沙色描边
struct CodeBoxes: View {
    let digits: String
    let focused: Bool
    let error: Bool

    var body: some View {
        HStack(spacing: 8) {
            ForEach(0..<6, id: \.self) { i in
                let ch = i < digits.count ? String(digits[digits.index(digits.startIndex, offsetBy: i)]) : ""
                let active = focused && i == min(digits.count, 5)
                let filled = !ch.isEmpty
                let shape = RoundedRectangle(cornerRadius: 14, style: .continuous)
                ZStack {
                    shape.fill(filled ? Color.white.opacity(0.035) : Home.well)
                    shape.strokeBorder(error ? Home.bad.opacity(0.55)
                                        : (active ? Home.accent.opacity(0.75) : (filled ? Color.white.opacity(0.16) : Home.edge2)))
                    if active {
                        shape.strokeBorder(Home.accent.opacity(0.13), lineWidth: 3)
                    }
                    Text(ch)
                        .font(.system(size: 26, weight: .semibold))
                        .monospacedDigit()
                        .foregroundStyle(Home.text)
                    if active && ch.isEmpty {
                        RoundedRectangle(cornerRadius: 1).fill(Home.accent).frame(width: 2, height: 26)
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
        case .connected: HomeStatusPill(color: Home.good, text: L.t("server_online"))
        case .connecting: HomeStatusPill(color: Home.warn, text: L.t("server_connecting"), spinning: true)
        case .disconnected: HomeStatusPill(color: Home.bad, text: L.t("server_offline"))
        }
    }
}

/// “我的设备”里的一行（`.device-item`）：浅玻璃实底 + 细描边，等待中描边上暖色，远程中描边上绿色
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
            HStack(spacing: 10) {
                HomeAvatar(os: device.os, size: 36)
                VStack(alignment: .leading, spacing: 3) {
                    Text(device.title).font(.system(size: 13, weight: .semibold)).foregroundStyle(Home.text).lineLimit(1)
                    if waiting {
                        Text(L.t("device_waiting")).font(.system(size: 11.5)).foregroundStyle(Home.warn).lineLimit(1)
                    } else {
                        Text([Code.format(device.code), device.hostOs, relativeTime(device.lastConnected)]
                            .filter { !$0.isEmpty }.joined(separator: " · "))
                            .font(.system(size: 11.5)).foregroundStyle(Home.text3).lineLimit(1)
                    }
                }
                Spacer(minLength: 8)
                if connecting {
                    ProgressView().controlSize(.small).tint(Home.text2)
                } else if waiting {
                    Button(L.t("cancel")) { app.closeSession() }
                        .buttonStyle(HomeTextButtonStyle())
                } else {
                    Image(systemName: "chevron.right").font(.system(size: 12, weight: .semibold)).foregroundStyle(Home.text3)
                }
            }
            .padding(.leading, 10)
            .padding(.trailing, 12)
            .padding(.vertical, 9)
            .frame(minHeight: 56)
            .background(Home.item, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous)
                .strokeBorder(waiting ? Home.warn.opacity(0.35) : (session != nil ? Home.good.opacity(0.3) : Home.edge)))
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
                Text(L.t("pairing_title")).font(.system(size: 21, weight: .semibold)).foregroundStyle(Home.text)
                Spacer()
                Button { dismiss() } label: {
                    Image(systemName: "xmark.circle.fill").font(.system(size: 20)).foregroundStyle(Home.text3)
                }
                .buttonStyle(.plain)
            }
            Label(Messages.problem(request.problem), systemImage: request.problem.kind == "hostKeyChanged" ? "exclamationmark.shield.fill" : "lock.shield.fill")
                .font(.system(size: 13))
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
            Text(L.t("pairing_hint")).font(.system(size: 13)).foregroundStyle(Home.text2)
            Button(L.t("connect")) { submit() }
                .buttonStyle(HomePrimaryButtonStyle(enabled: code.count == 6))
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
