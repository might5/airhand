//! 控制端"记住的解锁密码"的四个命令：给界面用的门面。
//!
//! 存哪里、怎么加密、老数据怎么搬，全在 [`super`] 里（和 `config.toml` 同一个目录下的
//! `credentials.json`，本机标识派生密钥 + AES-256-GCM，Windows 用 DPAPI）。
//! 命令名和参数是界面契约（`client/src/lib/unlock.ts`），不要改。

use airhand_link::Problem;

/// 记下这台设备的解锁密码（覆盖旧的那次）。`password` 为空就是删掉
#[tauri::command]
pub async fn unlock_store(host_key: String, password: String) -> Result<(), Problem> {
    tauri::async_runtime::spawn_blocking(move || super::store(&host_key, &password))
        .await
        .map_err(Problem::failed)?
}

/// 这台设备记住的解锁密码；没记住是 `None`
#[tauri::command]
pub async fn unlock_load(host_key: String) -> Result<Option<String>, Problem> {
    tauri::async_runtime::spawn_blocking(move || super::load(&host_key))
        .await
        .map_err(Problem::failed)?
}

/// 忘掉这台设备的解锁密码（没有也算成功）
#[tauri::command]
pub async fn unlock_forget(host_key: String) -> Result<(), Problem> {
    tauri::async_runtime::spawn_blocking(move || super::forget(&host_key))
        .await
        .map_err(Problem::failed)?
}

/// 这台设备存过密码没有。**不取明文**——界面只是想显示"已保存"
#[tauri::command]
pub async fn unlock_has(host_key: String) -> Result<bool, Problem> {
    tauri::async_runtime::spawn_blocking(move || super::has(&host_key))
        .await
        .map_err(Problem::failed)?
}
