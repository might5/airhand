import Foundation
import Security

/// 远程解锁屏幕的一次失败原因（会话事件 `unlockResult` 的 `reason`，见 `airhand_proto::session`）。
/// 不认识的（对方版本新增的）当 `.denied`：界面提示"对方不允许"，不会自己乱重试
enum UnlockFailure: String, Equatable {
    case notLocked, unsupported, denied, timeout

    static func fromWire(_ s: String?) -> UnlockFailure {
        switch s {
        case "notLocked": return .notLocked
        case "unsupported": return .unsupported
        case "timeout": return .timeout
        default: return .denied
        }
    }

    /// 可以再试（密码打错、密码框没接住键击）
    var retriable: Bool { self == .denied || self == .timeout }

    /// 界面上的说法
    var text: String {
        switch self {
        case .notLocked: return L.t("unlock_not_locked")
        case .unsupported: return L.t("unlock_unsupported")
        case .denied: return L.t("unlock_denied")
        case .timeout: return L.t("unlock_timeout")
        }
    }
}

/// 解锁这件事现在到哪一步了（和 Android 的 `UnlockState` 一样）
enum UnlockState: Equatable {
    /// 没在解锁，屏幕上也没什么要说的
    case idle
    /// 要用户输一次密码；`reason` 是上一次失败的原因（第一次要密码时为 nil）
    case asking(UnlockFailure?)
    /// 投出去了，等对方回结果
    case sending
    /// 没解开
    case failed(UnlockFailure)
    /// 解开了（界面显示一会儿就淡出）
    case done
}

/// 这台手机上记着的解锁密码：系统钥匙串，条目按对方的公钥指纹分区（换一台被控端不会拿错密码）。
/// 和桌面端的 `keychain.rs`、Android 的 `UnlockStore` 是同一套做法：只认 64 位十六进制的指纹
enum UnlockSecrets {
    /// 钥匙串里的服务名（和 App 存的私钥等分开）
    private static let service = "app.airhand.unlock"

    private static func account(_ hostKey: String?) -> String? {
        guard let k = hostKey?.lowercased(), k.count == 64, k.allSatisfy({ $0.isHexDigit }) else { return nil }
        return k
    }

    static func load(_ hostKey: String?) -> String? {
        guard let a = account(hostKey) else { return nil }
        let q: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: a,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var out: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let d = out as? Data else { return nil }
        return String(data: d, encoding: .utf8)
    }

    /// 存下来；空密码等于忘掉
    static func save(_ hostKey: String?, _ password: String) {
        let pw = password.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !pw.isEmpty else { return forget(hostKey) }
        guard let a = account(hostKey) else { return }
        forget(hostKey)
        let attrs: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: a,
            kSecValueData as String: Data(pw.utf8),
            // 解锁屏幕时应用多半在后台、手机可能锁着：用 AfterFirstUnlock，不跟着 iCloud 走
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
        ]
        SecItemAdd(attrs as CFDictionary, nil)
    }

    static func forget(_ hostKey: String?) {
        guard let a = account(hostKey) else { return }
        let q: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: a,
        ]
        SecItemDelete(q as CFDictionary)
    }

    static func has(_ hostKey: String?) -> Bool { load(hostKey) != nil }

    /// 本机记着几条解锁密码（设置页里显示在「清除已存的解锁密码」下面）
    static func count() -> Int {
        let q: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecReturnAttributes as String: true,
            kSecMatchLimit as String: kSecMatchLimitAll,
        ]
        var out: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess else { return 0 }
        return (out as? [[String: Any]])?.count ?? 0
    }

    /// 一次清掉本机存的所有解锁密码（设置页里的「清除已存的解锁密码」）：
    /// 会话里的那颗「清除」按钮只清当前这台设备，这里是把记过的都清了
    static func forgetAll() {
        let q: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecReturnAttributes as String: true,
            kSecMatchLimit as String: kSecMatchLimitAll,
        ]
        var out: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess,
              let items = out as? [[String: Any]] else { return }
        for i in items {
            guard let a = i[kSecAttrAccount as String] as? String else { continue }
            let d: [String: Any] = [
                kSecClass as String: kSecClassGenericPassword,
                kSecAttrService as String: service,
                kSecAttrAccount as String: a,
            ]
            SecItemDelete(d as CFDictionary)
        }
    }
}
