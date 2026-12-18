//! 老版本的"记住的解锁密码"存在系统凭据库里（macOS 钥匙串、Windows 凭据管理器、
//! Linux 的 Secret Service）。这一版改成自己加密存（见 `super`），这里只做一次性搬家：
//!
//! * [`exists`]：旧库里还有没有这一条（macOS 上只查属性、不取明文，**不会**弹授权框）；
//! * [`read`]：把旧的密码读出来（macOS 上这一次会弹一次授权框，之后就再也不弹了）；
//! * [`forget`]：新库写好了之后把旧条目删掉，免得将来回滚到老版本又弹一次。
//!
//! 搬完就没有任何地方再用凭据库了：这一版铺开一个版本之后，整个文件连同 `Cargo.toml` 里的
//! `keyring`、`security-framework` 依赖都可以删掉。

#[cfg(not(test))]
use tracing::warn;

/// 凭据库里的服务名（macOS 钥匙串里显示成 "airhand" 的那一项）
#[cfg(not(test))]
const SERVICE: &str = "airhand";

#[cfg(not(test))]
fn entry(account: &str) -> Option<keyring::Entry> {
    match keyring::Entry::new(SERVICE, account) {
        Ok(e) => Some(e),
        Err(e) => {
            warn!("could not open the old credential store: {e}");
            None
        }
    }
}

/// 旧库里有没有这一条。macOS 上走 `SecItemCopyMatching` 只取属性、不取加密的密码本体：
/// 钥匙串只在**取明文**时按 ACL 问"要不要允许访问"，所以这个查询不会弹授权框
///（设置面板一打开就会把每台设备问一遍，读明文会每次都弹）。
#[cfg(all(target_os = "macos", not(test)))]
pub(super) fn exists(account: &str) -> bool {
    use security_framework::item::{ItemClass, ItemSearchOptions, SearchResult};

    let mut options = ItemSearchOptions::new();
    options
        .class(ItemClass::generic_password())
        .service(SERVICE)
        .account(account)
        // 只要属性：load_data 打开就会去解密码，等于把明文取出来，授权框跟着来
        .load_attributes(true)
        .load_data(false)
        .load_refs(false)
        .limit(1);
    match options.search() {
        Ok(items) => items.iter().any(|it| matches!(it, SearchResult::Dict(_))),
        // 没有这一项是正常情况（这台设备还没记住过密码）
        Err(e) if e.code() == -25300 => false,
        Err(e) => {
            warn!("could not look up the old saved unlock password: {e}");
            false
        }
    }
}

/// Windows / Linux：凭据库里读一条不弹授权框（凭据管理器与 Secret Service 都不按签名问），
/// 所以存在性判断直接试读一遍
#[cfg(all(not(target_os = "macos"), not(test)))]
pub(super) fn exists(account: &str) -> bool {
    read(account).is_some()
}

/// 把旧库里的密码读出来（`None` = 没有这一条，或者读不了）
#[cfg(not(test))]
pub(super) fn read(account: &str) -> Option<String> {
    let e = entry(account)?;
    match e.get_password() {
        Ok(password) if password.is_empty() => None,
        Ok(password) => Some(password),
        // 没有这一项是正常情况（这台设备还没记住过密码、用户清掉了、换了台机器）
        Err(keyring::Error::NoEntry) => None,
        Err(e) => {
            // 钥匙串被锁着、用户点了"拒绝"之类：这一次拿不到就算了，界面上还可以手输
            warn!("could not read the old saved unlock password: {e}");
            None
        }
    }
}

/// 删掉旧条目。失败只记日志：新的那份已经写好了，留着旧的多半只是将来多弹一次框
#[cfg(not(test))]
pub(super) fn forget(account: &str) {
    let Some(e) = entry(account) else {
        return;
    };
    match e.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => {}
        Err(e) => warn!("could not delete the old saved unlock password: {e}"),
    }
}

// 单测里不碰真正的凭据库（那会读写开发机上的钥匙串），搬家逻辑单独测不到就先不测
#[cfg(test)]
pub(super) fn exists(_account: &str) -> bool {
    false
}

#[cfg(test)]
pub(super) fn read(_account: &str) -> Option<String> {
    None
}

#[cfg(test)]
pub(super) fn forget(_account: &str) {}
