import SwiftUI

/// 设置：服务器、本机、远程控制的默认值、数据、关于
struct SettingsView: View {
    @Bindable var app: AppModel
    @Environment(\.dismiss) private var dismiss
    @State private var server = ""
    @State private var fingerprint = ""
    @State private var name = ""
    @State private var confirmNewCode = false
    @State private var confirmForget = false
    @State private var confirmClear = false
    @State private var showTips = false
    @State private var confirmUnlockClear = false
    /// 本机记着几条解锁密码：0 条时「清除已存的解锁密码」置灰
    @State private var savedUnlocks = UnlockSecrets.count()
    @State private var hostCode = SavedHostCode.load()
    @State private var paired = PairingFile.pairedCount

    private var serverError: String? {
        let s = server.trimmingCharacters(in: .whitespaces)
        if s.isEmpty { return nil }
        guard let i = s.lastIndex(of: ":"), let port = Int(s[s.index(after: i)...]), port > 0, port < 65536, i != s.startIndex else {
            return L.t("server_address_invalid")
        }
        return nil
    }

    private var fpError: String? {
        let f = fingerprint.trimmingCharacters(in: .whitespaces)
        return f.isEmpty ? nil : (Native.checkFingerprint(f) == nil ? nil : L.t("fingerprint_invalid"))
    }

    private var dirty: Bool {
        server.trimmingCharacters(in: .whitespaces) != app.settings.server || fingerprint.trimmingCharacters(in: .whitespaces) != app.settings.fingerprint
            || name.trimmingCharacters(in: .whitespaces) != app.settings.deviceName
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    VStack(alignment: .leading, spacing: 4) {
                        TextField(L.t("server_address"), text: $server, prompt: Text("relay.example.com:4433"))
                            .textInputAutocapitalization(.never).autocorrectionDisabled().keyboardType(.URL)
                        if let e = serverError { Text(e).font(.caption).foregroundStyle(Theme.bad) }
                    }
                    VStack(alignment: .leading, spacing: 4) {
                        TextField(L.t("server_fingerprint"), text: $fingerprint, prompt: Text(L.t("server_fingerprint")), axis: .vertical)
                            .textInputAutocapitalization(.never).autocorrectionDisabled().font(.callout.monospaced())
                        if let e = fpError {
                            Text(e).font(.caption).foregroundStyle(Theme.bad)
                        } else if fingerprint.isEmpty {
                            Text(app.settings.trustFp.map { L.t("fingerprint_learned", String($0.prefix(12))) } ?? L.t("fingerprint_none"))
                                .font(.caption).foregroundStyle(Theme.sub)
                        }
                    }
                } header: {
                    Text(L.t("settings_server"))
                } footer: {
                    Text(L.t("fingerprint_hint"))
                }

                Section(L.t("settings_this_device")) {
                    VStack(alignment: .leading, spacing: 4) {
                        TextField(L.t("device_name"), text: $name, prompt: Text(AppModel.deviceName(AppSettings())))
                        Text(L.t("device_name_hint")).font(.caption).foregroundStyle(Theme.sub)
                    }
                    Button { confirmNewCode = true } label: {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(L.t("share_new_code")).foregroundStyle(Theme.text)
                            Text(currentCode).font(.caption).foregroundStyle(Theme.sub)
                        }
                    }
                    Button { if paired > 0 { confirmForget = true } } label: {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(L.t("settings_paired")).foregroundStyle(Theme.text)
                            Text(paired > 0 ? L.t("settings_paired_count", paired) : L.t("settings_paired_none"))
                                .font(.caption).foregroundStyle(Theme.sub)
                        }
                    }
                }

                if dirty {
                    Section {
                        Button(L.t("save")) { save() }
                            .disabled(serverError != nil || fpError != nil)
                            .frame(maxWidth: .infinity)
                            .font(.headline)
                    } footer: {
                        Text(L.t("server_restart_note"))
                    }
                }

                Section(L.t("settings_remote")) {
                    Picker(L.t("default_quality"), selection: $app.settings.preset) {
                        ForEach(Preset.allCases) { p in
                            Text(L.t("preset_\(p.rawValue)")).tag(p.rawValue)
                        }
                    }
                    Picker(L.t("codec"), selection: $app.settings.codec) {
                        Text(L.t("codec_auto")).tag("")
                        ForEach(VideoDecoder.decodable) { c in Text(c.label).tag(c.wire) }
                    }
                    Picker(L.t("touch_mode"), selection: $app.settings.touchMode) {
                        Text(L.t("mode_auto")).tag("auto")
                        Text(L.t("mode_trackpad")).tag("trackpad")
                        Text(L.t("mode_touch")).tag("touch")
                    }
                    Toggle(isOn: $app.settings.audio) { labeled("play_audio", "play_audio_desc") }
                    Toggle(isOn: $app.settings.avSync) { labeled("av_sync", "av_sync_desc") }
                    Picker(selection: $app.settings.avBufferMs) {
                        ForEach(AvBuffer.levelsMs, id: \.self) { ms in
                            Text(ms == 0 ? L.t("av_buffer_off") : L.t("av_buffer_ms", ms)).tag(ms)
                        }
                    } label: {
                        labeled("av_buffer", "av_buffer_desc")
                    }
                    .disabled(!app.settings.avSync)
                    Toggle(isOn: $app.settings.localCursor) { labeled("local_cursor", "local_cursor_desc") }
                    // 和 Android 设置页同一项：双击悬浮圆钮直接开关键盘（单击仍开菜单）
                    Toggle(isOn: $app.settings.doubleTapKeyboard) { labeled("double_tap_keyboard", "double_tap_keyboard_desc") }
                }

                // 会话里要随手动的几项：原来都是远程画面控制栏上的按钮（锁定鼠标 / 防窥模式 / 游戏按键），
                // 低频又占地方，搬进设置页。连着会话时改这里**立刻作用到当前这次连接**，
                // 不连着就只是记下默认值（下一次连接按它摆好）
                Section {
                    // 连着会话时按会话里的真实状态显示：对方不支持或者被它自己的配置拦下时，
                    // 开关不会停在"已打开"骗人（点了没生效就自己跳回去）
                    Toggle(isOn: Binding(get: { app.session?.mouseLock ?? app.settings.mouseLock },
                                         set: { setMouseLock($0) })) {
                        labeled("menu_mouse_lock", "mouse_lock_desc")
                    }
                    Toggle(isOn: Binding(get: { app.session?.privacyState?.active ?? app.settings.privacyOn },
                                         set: { setPrivacy($0) })) {
                        labeled("privacy_toggle", "privacy_on_desc")
                    }
                    .disabled(app.session?.privacyState.map { !$0.usable } ?? false)
                    // 对方是 macOS 14.2 以上才有这一项（它自己会说）：没有就不显示这一行
                    if let muteLocal = app.session?.muteLocal {
                        Toggle(isOn: Binding(get: { muteLocal }, set: { app.session?.setMuteLocal($0) })) {
                            labeled("mute_local_toggle", "mute_local_desc")
                        }
                    }
                    Button(L.t("show_tips")) { showTips = true }
                } header: {
                    Text(L.t("settings_screen"))
                } footer: {
                    Text(L.t("settings_screen_note"))
                }

                // 游戏按键：开关（只影响还没单独设置过的设备）+ 进会话里那一页挑布局。
                // 布局页要在远程画面上弹，所以交给当前会话去开；没连着会话就没有这一行
                Section {
                    Toggle(isOn: Binding(get: { app.games.defaultOn }, set: { app.games.setDefaultOn($0) })) {
                        labeled("game_show", "game_keys_desc")
                    }
                    if app.session != nil {
                        Button(L.t("game_open")) {
                            // 设置页是 sheet：先收起来再让会话把按键页盖上去，两个一起弹会丢一个
                            dismiss()
                            DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) { app.openGameKeys?() }
                        }
                    }
                } header: {
                    Text(L.t("menu_game"))
                } footer: {
                    Text(L.t("game_tip"))
                }

                // 控制栏：远程画面里那几个低频按钮的开关。原来控制栏上另有一颗齿轮按钮进这一页，
                // 和首页的设置入口重复，现在统一收在这里
                Section {
                    ForEach(ToolbarChips.all) { c in
                        Toggle(isOn: Binding(get: { app.settings.chipShown(c.id) },
                                             set: { app.settings.setChip(c.id, shown: $0) })) {
                            Text(L.t(c.key))
                        }
                    }
                } header: {
                    Text(L.t("menu_toolbar"))
                } footer: {
                    Text(L.t("toolbar_hint"))
                }

                Section {
                    Button { if savedUnlocks > 0 { confirmUnlockClear = true } } label: {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(L.t("unlock_clear")).foregroundStyle(Theme.text)
                            Text(savedUnlocks > 0 ? L.t("unlock_saved_count", savedUnlocks) : L.t("unlock_saved_none"))
                                .font(.caption).foregroundStyle(Theme.sub)
                        }
                    }
                    .disabled(savedUnlocks == 0)
                    Button(role: .destructive) { confirmClear = true } label: {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(L.t("clear_devices"))
                            Text(L.t("clear_devices_desc", app.devices.list.count)).font(.caption).foregroundStyle(Theme.sub)
                        }
                    }
                    .disabled(app.devices.list.isEmpty)
                } header: {
                    Text(L.t("settings_data"))
                } footer: {
                    Text(L.t("data_note"))
                }

                Section(L.t("settings_about")) {
                    LabeledContent(L.t("version"), value: L.t("version_value", AppModel.version, Native.protocolVersion))
                }
            }
            .scrollContentBackground(.hidden)
            .background(Theme.bg.ignoresSafeArea())
            .navigationTitle(L.t("tab_settings"))
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button(L.t("done")) { dismiss() }
                }
            }
        }
        .onAppear(perform: load)
        .confirmationDialog(L.t("share_new_code_title"), isPresented: $confirmNewCode, titleVisibility: .visible) {
            Button(L.t("share_new_code"), role: .destructive) {
                app.newHostCode()
                hostCode = SavedHostCode.load()
                paired = PairingFile.pairedCount
            }
        } message: { Text(L.t("share_new_code_text")) }
        .confirmationDialog(L.t("share_forget_paired_title"), isPresented: $confirmForget, titleVisibility: .visible) {
            Button(L.t("forget"), role: .destructive) {
                app.forgetPaired()
                paired = 0
            }
        } message: { Text(L.t("share_forget_paired_text")) }
        .confirmationDialog(L.t("clear_devices"), isPresented: $confirmClear, titleVisibility: .visible) {
            Button(L.t("delete"), role: .destructive) {
                app.closeSession()
                app.devices.clear()
            }
        } message: { Text(L.t("clear_devices_confirm")) }
        .confirmationDialog(L.t("unlock_clear"), isPresented: $confirmUnlockClear, titleVisibility: .visible) {
            Button(L.t("unlock_clear"), role: .destructive) {
                UnlockSecrets.forgetAll()
                savedUnlocks = UnlockSecrets.count()
                app.show(L.t("unlock_cleared"))
            }
        } message: { Text(L.t("unlock_clear_confirm")) }
        .sheet(isPresented: $showTips) { GestureTips(mode: .trackpad, os: .windows).presentationDetents([.large]) }
    }

    private var currentCode: String {
        if let c = app.hostLive?.code, app.sharing { return L.t("settings_current_code", Code.format(String(c))) }
        if let c = hostCode { return L.t("settings_current_code", Code.format(String(c.code))) }
        return L.t("settings_no_code")
    }

    /// 锁定鼠标：先落设置（下次连上也按它），连着会话时立刻作用到当前这次连接
    private func setMouseLock(_ on: Bool) {
        app.settings.mouseLock = on
        app.session?.mouseLock = on
    }

    /// 防窥模式：同上。对方不支持 / 只看不控时 `setPrivacy` 自己会忽略，设置仍按用户的意愿记着
    private func setPrivacy(_ on: Bool) {
        app.settings.privacyOn = on
        app.session?.setPrivacy(on)
    }

    private func labeled(_ t: String, _ d: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(L.t(t))
            Text(L.t(d)).font(.caption).foregroundStyle(Theme.sub)
        }
    }

    private func load() {
        server = app.settings.server
        fingerprint = app.settings.fingerprint
        name = app.settings.deviceName
        hostCode = SavedHostCode.load()
        paired = PairingFile.pairedCount
        savedUnlocks = UnlockSecrets.count()
    }

    private func save() {
        var s = app.settings
        let newServer = server.trimmingCharacters(in: .whitespaces)
        let newFp = fingerprint.trimmingCharacters(in: .whitespaces)
        if newServer != s.server || newFp != s.fingerprint {
            // 换了服务器或者重新保存了指纹：忘掉第一次连接时记下的证书
            s.trustServer = nil
            s.trustFp = nil
        }
        s.server = newServer
        s.fingerprint = newFp
        s.deviceName = name.trimmingCharacters(in: .whitespaces)
        app.settings = s
        app.closeSession()
        app.controller.restart()
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
    }
}
