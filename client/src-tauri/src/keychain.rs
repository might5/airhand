//! 控制端记住的"此设备的解锁密码"（见 `airhand_proto::session` 的"远程解锁"、
//! `host/unlock.rs` 的被控端一半）。
//!
//! 密码只交给系统的凭据库：macOS 钥匙串、Windows 凭据管理器、Linux 的 Secret Service。
//! 这里不写任何文件——`config.toml` 会被备份、会被贴进问题反馈里。
//!
//! 一项就是一个 `(服务, 账户)`：服务固定 [`SERVICE`]，账户是对方的端到端加密公钥
//!（64 位十六进制，[`airhand_link::SessionInfo::host_key`]）。按公钥而不是控制码或者设备名，
//! 是因为只有公钥能说明"这是同一台机器"：控制码会换、别名会改、两台机器的名字可能一样，
//! 万一记错了对象就是把本机的登录密码交给别人。
//!
//! 界面上"记住此密码"只是让下一次连接时自动取出来发出去，取消勾选就删掉这一项。

use airhand_link::Problem;
use tracing::warn;

/// 凭据库里的服务名（钥匙串里显示成 "airhand"）
const SERVICE: &str = "airhand";

/// 笔误 / 空密码不往凭据库里写：写进去之后本机的人就不知道里面是哪来的东西
const MAX_CHARS: usize = 512;

fn entry(host_key: &str) -> Result<keyring::Entry, Problem> {
    let account = account(host_key).ok_or_else(|| Problem::failed("invalid host key"))?;
    keyring::Entry::new(SERVICE, &account).map_err(|e| Problem::failed(format!("{e}")))
}

/// 凭据库里的账户名：对方的公钥（统一小写）。不是公钥就 `None`
fn account(host_key: &str) -> Option<String> {
    let account = host_key.trim();
    // 只认 64 位十六进制（对方的公钥）。空串或者别的形状说明界面传错了：宁可存不进去，
    // 也不要把密码挂在一个说不清是谁的账户下面
    if account.len() != 64 || !account.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    Some(account.to_ascii_lowercase())
}

/// 记下这台设备的解锁密码（覆盖旧的那次）。`password` 为空就是删掉
#[tauri::command]
pub async fn unlock_store(host_key: String, password: String) -> Result<(), Problem> {
    tauri::async_runtime::spawn_blocking(move || store(&host_key, &password))
        .await
        .map_err(Problem::failed)?
}

/// 这台设备记住的解锁密码；没记住是 `None`
#[tauri::command]
pub async fn unlock_load(host_key: String) -> Result<Option<String>, Problem> {
    tauri::async_runtime::spawn_blocking(move || load(&host_key))
        .await
        .map_err(Problem::failed)?
}

/// 忘掉这台设备的解锁密码（没有也算成功）
#[tauri::command]
pub async fn unlock_forget(host_key: String) -> Result<(), Problem> {
    tauri::async_runtime::spawn_blocking(move || forget(&host_key))
        .await
        .map_err(Problem::failed)?
}

/// 这台设备存过密码没有。**不问钥匙串要明文**——界面只是想显示"已保存"
#[tauri::command]
pub async fn unlock_has(host_key: String) -> Result<bool, Problem> {
    tauri::async_runtime::spawn_blocking(move || has(&host_key))
        .await
        .map_err(Problem::failed)?
}

/// "这一条在不在"。macOS 上走 `SecItemCopyMatching` 只取属性、不取加密的密码本体：
/// 钥匙串只在**取明文**时按 ACL 问"要不要允许访问"，所以这个查询不会弹授权框
///（设置面板一打开就会把每台设备问一遍，用 `load()` 会每次都弹）。
#[cfg(target_os = "macos")]
fn has(host_key: &str) -> Result<bool, Problem> {
    use security_framework::item::{ItemClass, ItemSearchOptions, SearchResult};

    let Some(account) = account(host_key) else {
        return Ok(false);
    };
    let mut options = ItemSearchOptions::new();
    options
        .class(ItemClass::generic_password())
        .service(SERVICE)
        .account(&account)
        // 只要属性：load_data 打开就会去解密码，等于把明文取出来，授权框跟着来
        .load_attributes(true)
        .load_data(false)
        .load_refs(false)
        .limit(1);
    match options.search() {
        Ok(items) => Ok(items.iter().any(|it| matches!(it, SearchResult::Dict(_)))),
        // 没有这一项是正常情况（这台设备还没记住过密码）
        Err(e) if e.code() == -25300 => Ok(false),
        Err(e) => {
            warn!("could not look up the saved unlock password: {e}");
            Err(Problem::failed(format!("{e}")))
        }
    }
}

/// Windows / Linux：凭据库里读一条不弹授权框（凭据管理器与 Secret Service 都不按签名问），
/// 所以存在性判断直接读一遍，取到就是有
#[cfg(not(target_os = "macos"))]
fn has(host_key: &str) -> Result<bool, Problem> {
    Ok(load(host_key)?.is_some())
}

fn store(host_key: &str, password: &str) -> Result<(), Problem> {
    if password.is_empty() {
        return forget(host_key);
    }
    if password.chars().count() > MAX_CHARS {
        return Err(Problem::failed("the password is too long"));
    }
    let e = entry(host_key)?;
    e.set_password(password)
        .map_err(|e| Problem::failed(format!("{e}")))
}

fn load(host_key: &str) -> Result<Option<String>, Problem> {
    let e = entry(host_key)?;
    match e.get_password() {
        Ok(p) => Ok(Some(p)),
        // 没有这一项是正常情况（这台设备还没记住过密码、用户清掉了、换了台机器）
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => {
            // 钥匙串被锁着、用户点了"拒绝"之类：不要当成"没记住"，
            // 否则界面会当成第一次，让用户再输一遍密码
            warn!("could not read the saved unlock password: {e}");
            Err(Problem::failed(format!("{e}")))
        }
    }
}

fn forget(host_key: &str) -> Result<(), Problem> {
    let e = entry(host_key)?;
    match e.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => {
            warn!("could not delete the saved unlock password: {e}");
            Err(Problem::failed(format!("{e}")))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_keys_that_are_not_a_host_key() {
        // 空串、控制码、设备名都不能当账户：这些都不是"同一台机器"的证明
        assert!(account("").is_none());
        assert!(account("123456").is_none());
        assert!(account("MacBook Pro").is_none());
        assert!(account(&"a".repeat(63)).is_none());
        assert!(account(&"a".repeat(65)).is_none());
        assert!(account(&format!("{}z", "a".repeat(63))).is_none());
        // 大写也认，但库里统一小写（设备列表里存的是大写）
        assert_eq!(account(&"A".repeat(64)).unwrap(), "a".repeat(64));
    }
}
