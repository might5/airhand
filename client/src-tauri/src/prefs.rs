//! 控制台自己的本机偏好：「连接默认」里选的帧率 / 画质预设 / 编码格式、界面细节的那几个开关、悬浮球位置……
//!
//! # 为什么不放 localStorage
//!
//! 控制台窗口是隐私模式建的（见 `lib.rs` 的 `.incognito(true)`）：macOS 的 WKWebView（Windows 的 WebView2）
//! 隐私模式不保存网页数据，localStorage 跟着窗口一起没。用户把「连接默认」的帧率改成 60，关掉控制台再打开又是
//! 120——就是这个文件存在的理由。
//!
//! 所以这些值落在 `config.toml` 旁边的一个小 JSON 文件里（见 [`path`]）：
//!
//! * 读：[`all`] 在建窗时读一遍，随初始化脚本注入 `window.__AIRHAND_PREFS__`（见 `lib.rs` 的
//!   `.initialization_script`）：前端照旧同步读，首帧之前就有，不用等一次异步 invoke；
//! * 写：前端改一项就调 [`prefs_set`]（见 `client/src/lib/prefs.ts`），整份文件重写一遍（文件很小）。
//!
//! 键就是前端原来用的那个 localStorage 键（`airhand.conn`、`airhand.chrome`……），值就是它原来存的字符串：
//! 前端那几处不用改格式，只是换了个存的地方（网页版没这条通道，还是 localStorage，见 `lib/prefs.ts`）。

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::Mutex;

use tracing::warn;

/// 文件放在 `config.toml` 旁边（同一个目录、同一套权限），见 [`crate::config::path`]
const FILE_NAME: &str = "prefs.json";

/// 后端只有这一个进程在写它（前端串行调 [`prefs_set`]，但两次 invoke 也可能挨在一起）：整份读改写要串起来
static WRITE: Mutex<()> = Mutex::new(());

fn path() -> Option<PathBuf> {
    Some(crate::config::path()?.with_file_name(FILE_NAME))
}

/// 存着的全部偏好（键 → 前端存的那个字符串）。文件不在、读不出来、内容坏了都是空表：偏好丢了就是回到默认值，
/// 不该连带控制台建不出来
pub fn all() -> BTreeMap<String, String> {
    let Some(p) = path() else {
        return BTreeMap::new();
    };
    let text = match std::fs::read_to_string(&p) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return BTreeMap::new(),
        Err(e) => {
            warn!("can't read {}: {e}", p.display());
            return BTreeMap::new();
        }
    };
    match serde_json::from_str(&text) {
        Ok(map) => map,
        Err(e) => {
            warn!("{}: {e}; ignoring the stored preferences", p.display());
            BTreeMap::new()
        }
    }
}

/// 建窗时要注入的那一句（`lib.rs` 的控制台窗口、`popout.rs` 的弹出窗口都带上它）：
/// 前端 `lib/prefs.ts` 在首帧之前同步读 `window.__AIRHAND_PREFS__`
pub fn boot_script() -> String {
    format!(
        "window.__AIRHAND_PREFS__ = {};",
        serde_json::to_string(&all()).unwrap_or_else(|_| "{}".to_string())
    )
}

fn write(map: &BTreeMap<String, String>) -> std::io::Result<()> {
    let Some(p) = path() else {
        return Ok(());
    };
    if let Some(dir) = p.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let text = serde_json::to_string_pretty(map).unwrap_or_else(|_| "{}".to_string());
    // 直接覆盖写：文件只有几 KB，写到一半断电最多是这份偏好坏了（[`all`] 认出坏内容就回默认值），
    // 换名字再 rename 那一套在 Windows 上还得先删目标文件，不划算
    std::fs::write(&p, text)
}

/// 前端改了一项（`value` 为 `null`：删掉这一项，回到默认值）：
/// 写进文件，下次建窗注入的就是它（见 `client/src/lib/prefs.ts` 的 `write`)
#[tauri::command]
pub fn prefs_set(key: String, value: Option<String>) -> Result<(), String> {
    let _guard = WRITE.lock().unwrap();
    let mut map = all();
    match value {
        Some(value) => {
            map.insert(key, value);
        }
        None => {
            map.remove(&key);
        }
    }
    write(&map).map_err(|e| {
        warn!(
            "can't write {}: {e}",
            path().map_or_else(|| FILE_NAME.into(), |p| p.display().to_string())
        );
        e.to_string()
    })
}
