//! 本机命令行（见 [`crate::cli`]）和运行中的界面之间的一条小通道。
//!
//! 命令行和界面是两个进程：命令行读得到 `config.toml`，却读不到界面内存里的东西（现在是被控端还是控制端、
//! 连上中转服务器没有、控制台开着没有），改设置也得让界面里的被控端跟着变（见 [`crate::apply_setting`]）。
//! 所以界面进程起来后在本机回环上开一个小服务：
//!
//! * 只监听 `127.0.0.1`，端口是随机的（不占固定端口，也不监听别的网卡）；
//! * 令牌每次启动重新生成，和端口一起写进 `config.toml` 同目录的 `ctl.json`（Unix 上权限 600），
//!   命令行读到它才连得上：本机的其它程序、浏览器里的网页都拿不到；
//! * 只认两种请求：读状态、改设置（键名与设置面板一样，见 [`crate::config::save_one`]）。
//!
//! 界面没在跑时命令行不走这条路，直接读文件、写文件（见 [`crate::cli`]）。

use std::fs;
use std::io::{Read as _, Write as _};
use std::net::{Ipv4Addr, SocketAddr};
use std::path::{Path, PathBuf};
use std::time::Duration;

use rand::Rng as _;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::{AppHandle, Emitter as _};
use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
use tokio::net::{TcpListener, TcpStream};

use crate::status::StatusHub;

/// 地址和令牌落在哪：`config.toml` 旁边
pub fn file() -> Option<PathBuf> {
    Some(crate::config::path()?.with_file_name("ctl.json"))
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Addr {
    port: u16,
    token: String,
    pid: u32,
}

/// 连一个本机端口：连不上就是界面没在跑，不用等
const CONNECT_TIMEOUT: Duration = Duration::from_millis(600);
/// 一次请求来回的上限：两边的活儿都很轻，慢了就按没在跑处理
const IO_TIMEOUT: Duration = Duration::from_secs(3);
const MAX_REQUEST: usize = 64 * 1024;

/// 界面进程里开这扇门（`setup` 里调一次）
pub fn serve(app: AppHandle, hub: StatusHub) {
    let Some(path) = file() else {
        tracing::warn!("no configuration directory: the command line can't query this instance");
        return;
    };
    let token = token();
    tauri::async_runtime::spawn(async move {
        let listener = match TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await {
            Ok(l) => l,
            Err(e) => {
                tracing::warn!("can't listen for the command line: {e}");
                return;
            }
        };
        let Ok(local) = listener.local_addr() else {
            return;
        };
        let addr = Addr {
            port: local.port(),
            token: token.clone(),
            pid: std::process::id(),
        };
        if let Err(e) = write_addr(&path, &addr) {
            tracing::warn!("can't write {}: {e:#}", path.display());
        }
        loop {
            let Ok((stream, peer)) = listener.accept().await else {
                continue;
            };
            // 只听回环：别的地址的请求不处理（绑定已经保证了，这里再挡一道）
            if !peer.ip().is_loopback() {
                continue;
            }
            let app = app.clone();
            let hub = hub.clone();
            let token = token.clone();
            tauri::async_runtime::spawn(async move { handle(app, hub, token, stream).await });
        }
    });
}

fn write_addr(path: &Path, addr: &Addr) -> std::io::Result<()> {
    let Ok(text) = serde_json::to_string(addr) else {
        return Ok(());
    };
    fs::write(path, text)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt as _;
        fs::set_permissions(path, fs::Permissions::from_mode(0o600))?;
    }
    Ok(())
}

/// 令牌：32 个十六进制字符。只用来认"是本机命令行"，不是加密（回环上的明文就够了）
fn token() -> String {
    let mut rng = rand::rng();
    (0..2)
        .map(|_| format!("{:016x}", rng.random::<u64>()))
        .collect()
}

async fn handle(app: AppHandle, hub: StatusHub, token: String, mut stream: TcpStream) {
    let mut buf = vec![0u8; MAX_REQUEST];
    let n = match tokio::time::timeout(IO_TIMEOUT, stream.read(&mut buf)).await {
        Ok(Ok(n)) => n,
        _ => return,
    };
    let req: Value = match serde_json::from_slice(&buf[..n]) {
        Ok(v) => v,
        Err(_) => return,
    };
    let reply = if req.get("token").and_then(Value::as_str) != Some(token.as_str()) {
        json!({"ok": false, "error": "wrong token"})
    } else {
        let cmd = req.get("cmd").and_then(Value::as_str).unwrap_or_default();
        request(&app, &hub, cmd, &req)
    };
    let _ = stream.write_all(reply.to_string().as_bytes()).await;
    let _ = stream.flush().await;
    let _ = stream.shutdown().await;
}

fn request(app: &AppHandle, hub: &StatusHub, cmd: &str, req: &Value) -> Value {
    match cmd {
        "status" => json!({"ok": true, "status": status(hub)}),
        "settings.set" => {
            let key = req.get("key").and_then(Value::as_str).unwrap_or_default();
            let value = req.get("value").cloned().unwrap_or(Value::Null);
            match crate::config::save_one(key, &value) {
                Ok(changed) => {
                    // 和设置面板里改一项一样：写进文件之后让被控端也换过来（见 `settings_set`）
                    if changed {
                        crate::apply_setting(app, key, &value);
                    }
                    let _ = app.emit(crate::SETTINGS_CHANGED, &crate::config::snapshot());
                    json!({"ok": true, "changed": changed})
                }
                Err(e) => json!({"ok": false, "error": format!("{e:#}")}),
            }
        }
        other => json!({"ok": false, "error": format!("unknown command {other:?}")}),
    }
}

/// 运行状态：模式、被控端、控制台与服务器的连接（和托盘看到的是同一份，见 [`crate::status::AppStatus`]）
fn status(hub: &StatusHub) -> Value {
    let st = hub.borrow();
    json!({
        "pid": std::process::id(),
        "version": crate::config::VERSION,
        "mode": st.mode,
        "host": st.host,
        "controller": st.controller,
    })
}

/// 读回界面写下的地址与令牌：文件不在、写了一半、格式不对都按没在跑处理
fn read_addr(path: &Path) -> Option<Addr> {
    let text = fs::read_to_string(path).ok()?;
    serde_json::from_str(&text).ok()
}

/// 命令行这边：问一次运行中的界面。`None`：没在跑（或版本不对、令牌读过时了）
pub fn ask(body: Value) -> Option<Value> {
    let addr = read_addr(&file()?)?;
    let sock = SocketAddr::from((Ipv4Addr::LOCALHOST, addr.port));
    let mut stream = std::net::TcpStream::connect_timeout(&sock, CONNECT_TIMEOUT).ok()?;
    stream.set_read_timeout(Some(IO_TIMEOUT)).ok()?;
    stream.set_write_timeout(Some(IO_TIMEOUT)).ok()?;
    let Value::Object(mut req) = body else {
        return None;
    };
    req.insert("token".into(), Value::String(addr.token));
    stream
        .write_all(Value::Object(req).to_string().as_bytes())
        .ok()?;
    stream.flush().ok()?;
    let mut out = String::new();
    stream.read_to_string(&mut out).ok()?;
    serde_json::from_str(&out).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn token_is_32_hex_digits() {
        let t = token();
        assert_eq!(t.len(), 32, "{t}");
        assert!(t.chars().all(|c| c.is_ascii_hexdigit()), "{t}");
        // 每次都不一样
        assert_ne!(t, token());
    }

    #[test]
    fn addr_round_trips_through_json() {
        let addr = Addr {
            port: 51234,
            token: token(),
            pid: 4321,
        };
        let text = serde_json::to_string(&addr).unwrap();
        // 键名不带下划线：命令行那边不用猜
        assert!(text.contains("\"port\""), "{text}");
        let back: Addr = serde_json::from_str(&text).unwrap();
        assert_eq!(back.port, 51234);
        assert_eq!(back.token, addr.token);
        assert_eq!(back.pid, 4321);
    }

    /// 只有自己的账户能读到令牌（Unix 上 600）
    #[cfg(unix)]
    #[test]
    fn address_file_is_private() {
        use std::os::unix::fs::PermissionsExt as _;
        let dir = std::env::temp_dir().join(format!("airhand-ctl-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("ctl.json");
        write_addr(
            &path,
            &Addr {
                port: 1,
                token: token(),
                pid: 2,
            },
        )
        .unwrap();
        let mode = std::fs::metadata(&path).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o600, "{mode:o}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// 没有 `ctl.json`（界面从没起过）、文件是空的或者写坏了：都按没在跑处理，不报警、不去连
    #[test]
    fn read_addr_gives_up_quietly() {
        let dir = std::env::temp_dir().join(format!("airhand-ctl-read-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("ctl.json");
        assert!(read_addr(&path).is_none(), "没有文件时");
        std::fs::write(&path, "").unwrap();
        assert!(read_addr(&path).is_none(), "空文件");
        std::fs::write(&path, "{\"port\":1234").unwrap();
        assert!(read_addr(&path).is_none(), "写了一半");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
