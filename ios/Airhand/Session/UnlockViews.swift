import SwiftUI

/// 解锁状态的一句话：悬浮菜单里那行、画面上方的状态条都用它（和 Android 的 `UnlockText.status` 同一套文案）
enum UnlockText {
    static func status(locked: Bool?, state: UnlockState) -> String {
        switch state {
        case .sending: return L.t("unlock_sending")
        case .done: return L.t("unlock_done")
        case .failed(let r): return L.t("unlock_failed", r.text)
        case .asking(let r): return r.map { L.t("unlock_failed", $0.text) } ?? L.t("unlock_menu_desc")
        case .idle: return locked == true ? L.t("unlock_locked") : L.t("unlock_unlocked")
        }
    }
}

/// 要一次对方的锁屏密码：连上时对方锁着屏、本机又没记着密码会自己弹出来，
/// 也可以在悬浮菜单里点「解锁屏幕」（失败后重试，这时带上上次的原因）。
/// 勾「记住」就存进本机钥匙串（键是被控端的公钥指纹），下次锁屏自动投，不再问
struct UnlockDialog: View {
    let session: RemoteSession
    /// 上一次失败的原因，手动重试时带上；自己弹出来的时候是 nil
    let reason: UnlockFailure?
    /// 关掉之后回调：会话那边要把隐藏的输入框接回去，硬键盘继续直接打到对方
    let done: () -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var password = ""
    @State private var remember = false
    @FocusState private var focused: Bool

    private var ready: Bool { !password.trimmingCharacters(in: .whitespaces).isEmpty }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    SecureField(L.t("unlock_field"), text: $password)
                        .textContentType(.password)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .focused($focused)
                        .submitLabel(.go)
                        .onSubmit(send)
                    Toggle(L.t("unlock_remember"), isOn: $remember)
                } header: {
                    if let r = reason {
                        // 上次失败的原因摆在最上面：多半是密码不对，用户要先知道这个才改得动
                        Text(L.t("unlock_failed", r.text)).foregroundStyle(Theme.warn)
                    }
                } footer: {
                    Text(L.t("unlock_body"))
                }
            }
            .scrollContentBackground(.hidden)
            .background(Theme.bg.ignoresSafeArea())
            .navigationTitle(L.t("unlock_title"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(L.t("cancel")) { close() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(L.t("unlock_send"), action: send).disabled(!ready)
                }
            }
        }
        .presentationDetents([.medium])
        .presentationDragIndicator(.visible)
        .preferredColorScheme(.dark)
        .onAppear {
            // 记着密码的话默认还勾着「记住」：改密码重试时不至于把原来那条丢掉
            remember = session.hasSavedUnlock
            // 重试时默认还是那条存着的密码：不动输入框直接点「解锁」就是用原密码再投一次，
            // 用户主动输入的新密码才覆盖它（清空输入框就是不记密码、手输别的）
            if password.isEmpty, let saved = session.savedUnlock { password = saved }
            focused = true
        }
        .onDisappear {
            // 手指往下一划关掉（没点取消）也算不要这次解锁了
            session.cancelUnlock()
            done()
        }
    }

    private func send() {
        guard ready else { return }
        // 交出去之后立刻把输入框里的清掉：这份明文只在投递那一刻存在
        session.unlock(password, remember: remember)
        password = ""
        dismiss()
    }

    private func close() {
        session.cancelUnlock()
        password = ""
        dismiss()
    }
}
