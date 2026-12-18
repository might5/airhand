//! 这台电脑的标识：用来把保存下来的解锁密码绑在**这台机器**上，和代码签名无关。
//!
//! 只在本机派生的密钥里当输入用，不写进任何文件、也不发给服务器。
//! 取不到时（极少见）调用方按失败处理：宁可不存密码，也不要用一个"谁都能算出来"的常量当密钥。

/// 取机器标识。macOS 用硬件 UUID（`kern.uuid`，重装系统也不会变），
/// Linux 用 `/etc/machine-id`（没有就退回主机名）。
///
/// 前面加一段用途前缀，将来换用途不会和别的派生撞在一起。
#[cfg(target_os = "macos")]
pub(super) fn identity() -> Option<Vec<u8>> {
    // kern.uuid 就是"关于本机"里那个硬件 UUID：换硬盘、重装系统之后仍然一样，
    // 换一台机器就不一样。没有权限问题，也不需要弹任何框。
    let uuid = sysctl_string(c"kern.uuid")?;
    let uuid = uuid.trim();
    if uuid.is_empty() {
        return None;
    }
    Some(format!("airhand/machine/macos/{uuid}").into_bytes())
}

/// 读一个字符串型的 sysctl（`sysctlbyname` 先问长度、再取值）
#[cfg(target_os = "macos")]
fn sysctl_string(name: &std::ffi::CStr) -> Option<String> {
    let mut len: libc::size_t = 0;
    // SAFETY: name 是有效的 C 字符串；传空指针只是问长度，这是 sysctlbyname 支持的用法
    let rc = unsafe {
        libc::sysctlbyname(
            name.as_ptr(),
            std::ptr::null_mut(),
            &mut len,
            std::ptr::null_mut(),
            0,
        )
    };
    // 长度不合理（0 或者大得离谱）就不要了，免得按这个长度分配内存
    if rc != 0 || len == 0 || len > 256 {
        return None;
    }
    let mut buf = vec![0u8; len];
    // SAFETY: buf 按上面查到的长度分配，sysctlbyname 最多写这么多字节
    let rc = unsafe {
        libc::sysctlbyname(
            name.as_ptr(),
            buf.as_mut_ptr().cast(),
            &mut len,
            std::ptr::null_mut(),
            0,
        )
    };
    if rc != 0 {
        return None;
    }
    buf.truncate(len.min(buf.len()));
    let text = String::from_utf8(buf).ok()?;
    // 值末尾带一个 NUL，去掉
    Some(
        text.trim_matches(|c: char| c == '\0' || c.is_whitespace())
            .to_string(),
    )
}

#[cfg(target_os = "linux")]
pub(super) fn identity() -> Option<Vec<u8>> {
    for path in ["/etc/machine-id", "/var/lib/dbus/machine-id"] {
        if let Ok(text) = std::fs::read_to_string(path) {
            let id = text.trim();
            if !id.is_empty() {
                return Some(format!("airhand/machine/linux/{id}").into_bytes());
            }
        }
    }
    // 兜底：容器里常常没有 machine-id，用主机名（弱一些，但总比没有好）
    let host = std::fs::read_to_string("/proc/sys/kernel/hostname").ok()?;
    let host = host.trim();
    if host.is_empty() {
        return None;
    }
    Some(format!("airhand/machine/hostname/{host}").into_bytes())
}

#[cfg(all(not(target_os = "macos"), not(target_os = "linux")))]
pub(super) fn identity() -> Option<Vec<u8>> {
    // 只在 macOS / Linux 上走这条路（Windows 用 DPAPI，不取机器标识）
    None
}
