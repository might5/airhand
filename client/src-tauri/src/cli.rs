//! 本机命令行：`airhand status` / `settings` / `devices` / `unlock` / `paths`。
//!
//! 和界面用的是**同一份东西**，不开新端口、不另立配置：
//!
//! * 配置就是 `config.toml`（见 [`crate::config`]），改设置走的是设置面板同一个入口
//!   （[`crate::config::save_one`]），界面正在跑时还让它把改动应用到被控端（见 [`crate::ctl`]）；
//! * 解锁密码就是界面用的那一份（见 [`crate::credentials`]，`credentials.json`），
//!   **只写不读**：命令行只回答"存了没有"，永远不把密码打出来；
//! * 只读诊断优先：`status` / `paths` / `devices` 不改任何东西。
//!
//! 界面没在跑（没有 `ctl.json` 或连不上）时，`status` 给出的只有文件里的设置，
//! 运行时那几项为 `null`：命令行不去猜界面里的内存状态。

use std::io::{BufRead as _, Write as _};

use serde_json::{Value, json};

use crate::{config, ctl, devices};

/// 命令行认得的第一段词。都认不出来、或者带着 `-`（`--install`、`--set-server`
/// 和找虚拟显示器的子进程参数）就返回 `None`，交给原来的启动流程
pub fn dispatch() -> Option<i32> {
    #[cfg(windows)]
    attach_console();
    let mut args = std::env::args().skip(1);
    let cmd = args.next()?;
    let rest: Vec<String> = args.collect();
    // `--help` 也是给命令行的：界面没有这个参数
    let code = match cmd.as_str() {
        "help" | "--help" | "-h" => {
            usage();
            0
        }
        _ if cmd.starts_with('-') => return None,
        "status" => status(&rest),
        "settings" | "config" | "prefs" => settings(&rest),
        "devices" => device_list(&rest),
        "unlock" => unlock(&rest),
        "paths" => paths(&rest),
        "version" | "--version" | "-V" => {
            println!("airhand {}", config::VERSION);
            0
        }
        other => {
            eprintln!("unknown command {other:?}");
            eprintln!();
            usage();
            2
        }
    };
    Some(code)
}

/// Windows 的发布版是窗口程序：从 cmd / PowerShell 里跑时先接到父控制台，不然 println! 到不了屏幕上
#[cfg(windows)]
fn attach_console() {
    use windows::Win32::System::Console::{ATTACH_PARENT_PROCESS, AttachConsole};
    // 父进程没有控制台（从资源管理器双击运行时就是这样）会失败，忽略
    unsafe { _ = AttachConsole(ATTACH_PARENT_PROCESS) };
}

fn usage() {
    println!(
        "\
airhand {} —— 这台电脑上的 Airhand 的命令行（和界面读写同一份配置与凭据）

用法：airhand <命令> [参数] [--json]

  status                 现在是什么模式、被控端 / 控制台连上服务器没有、设置与凭据概况
  settings               全部设置（settings get <键> 读一项）
  settings set <键> <值> 改一项设置（和设置面板同一个入口，界面在跑时立刻生效）
  devices                「我的设备」列表
  unlock has <设备>      给那台设备存的解锁密码还在不在：存在本机，调用时才用（<设备> 可以是公钥、控制码或设备名）
  unlock store <设备>    把密码存进凭据库：密码从标准输入读（`read -s` 或管道），不进命令行历史
  unlock forget <设备>   删掉存着的密码
  paths                  配置文件、凭据文件、本机通道文件在哪
  version                版本号
  help                   这份说明

  --json 时输出机器可读的 JSON（字段名和 config.toml 一样），便于脚本处理。

  <设备> 认三种写法：对方公钥（64 位十六进制）、6 位控制码、设备名或备注名。",
        config::VERSION
    );
}

// ─────────────────────────────── status ───────────────────────────────

fn status(rest: &[String]) -> i32 {
    let json_out = flag(rest);
    // 界面在跑就问它（运行时状态只在它内存里），没在跑就只报文件里的东西
    let live = ctl::ask(json!({"cmd": "status"})).and_then(|reply| {
        (reply.get("ok").and_then(Value::as_bool) == Some(true))
            .then(|| reply.get("status").cloned().unwrap_or(Value::Null))
    });
    let settings = serde_json::to_value(config::snapshot()).unwrap_or(Value::Null);
    let list = devices::load();
    let doc = json!({
        "version": config::VERSION,
        "configPath": path_text(config::path().as_deref()),
        "credentialsPath": path_text(credentials_path().as_deref()),
        "running": live.is_some(),
        "runtime": live,
        "settings": settings,
        "deviceCount": list.len(),
    });
    if json_out {
        print_json(&doc);
        return 0;
    }
    println!("airhand {}", config::VERSION);
    match &doc["runtime"] {
        Value::Null => println!("运行: 未运行（只有配置文件里的设置）"),
        rt => {
            let pid = rt.get("pid").map(|v| v.to_string()).unwrap_or_default();
            println!("运行: 是（pid {pid}）");
            let host = &rt["host"];
            println!(
                "模式: {}",
                match rt.get("mode").and_then(Value::as_str) {
                    Some("controller") => "控制端（控制台开着，本机照常能被控制）",
                    Some("host") => "被控端（控制台没开）",
                    other => other.unwrap_or("—"),
                }
            );
            println!("被控端: {}", server_text(&host["server"]));
            if let Some(code) = host["code"].as_u64().and_then(|c| u32::try_from(c).ok()) {
                println!("控制码: {}", airhand_proto::format_code(code));
            }
            if let Some(pairing) = host["pairing"].as_str() {
                println!(
                    "配对码: {}{}",
                    airhand_proto::format_pairing(pairing),
                    if host["pairing_locked"].as_bool().unwrap_or(false) {
                        "（多次输错，已暂停）"
                    } else {
                        ""
                    }
                );
            }
            println!(
                "允许解锁: {}",
                match host["auto_unlock"].as_bool() {
                    Some(true) => "开（控制端可以远程解锁本机屏幕）",
                    Some(false) => "关（控制端解锁不了本机屏幕）",
                    None => "—（这个平台做不到，或者被控端还没起来）",
                }
            );
            if let Some(list) = host["controllers"].as_array().filter(|a| !a.is_empty()) {
                println!("正在被控制: {} 台", list.len());
            }
            println!("控制台: {}", server_text(&rt["controller"]));
        }
    }
    println!("配置: {}", doc["configPath"].as_str().unwrap_or("—"));
    println!("凭据: {}", doc["credentialsPath"].as_str().unwrap_or("—"));
    println!("设备: {} 台", doc["deviceCount"]);
    if let Some(map) = doc["settings"].as_object() {
        for (k, v) in map {
            println!("{k}: {}", text_or(v, "—"));
        }
    }
    0
}

/// 被控端 / 控制台的连接状态：`{"state": "connected"}` 这种说成中文，别的原因按 JSON 写
fn server_text(v: &Value) -> String {
    match v.get("state").and_then(Value::as_str) {
        Some("connected") => "已连接".into(),
        Some("connecting") => "正在连接".into(),
        Some("disconnected") => match v.get("reason") {
            Some(reason) => format!("断开了（{}）", reason_text(reason)),
            None => "断开了".into(),
        },
        _ => match v {
            Value::String(s) => s.clone(),
            Value::Null => "—".into(),
            v => v.to_string(),
        },
    }
}

/// 断开的原因：`{"ServerUnreachable": {"detail": "…"}}` 读成 `ServerUnreachable: …`
fn reason_text(v: &Value) -> String {
    let Some((kind, body)) = v.as_object().and_then(|o| o.iter().next()) else {
        return v.to_string();
    };
    match body.get("detail").and_then(Value::as_str) {
        Some(detail) => format!("{kind}: {detail}"),
        None => kind.clone(),
    }
}

fn text_or(v: &Value, fallback: &str) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Null => fallback.into(),
        v => v.to_string(),
    }
}

// ─────────────────────────────── settings ───────────────────────────────

fn settings(rest: &[String]) -> i32 {
    let json_out = flag(rest);
    let words: Vec<&str> = rest
        .iter()
        .map(String::as_str)
        .filter(|w| !w.starts_with("--"))
        .collect();
    let current = || serde_json::to_value(config::snapshot()).unwrap_or(Value::Null);
    match words.as_slice() {
        [] | ["get"] => {
            let all = current();
            if json_out {
                print_json(&all);
            } else if let Some(map) = all.as_object() {
                for (k, v) in map {
                    println!("{k} = {}", text_or(v, "—"));
                }
            }
            0
        }
        ["get", key] => {
            let all = current();
            let Some(value) = all.get(*key) else {
                eprintln!("没有这一项设置：{key}（用 `airhand settings` 看全部）");
                return 2;
            };
            if json_out {
                print_json(value);
            } else {
                println!("{key} = {}", text_or(value, "—"));
            }
            0
        }
        ["set", key, value] => set(key, parse_value(value), json_out),
        _ => {
            eprintln!("用法：airhand settings [get [键]] | settings set <键> <值>");
            2
        }
    }
}

fn set(key: &str, value: Value, json_out: bool) -> i32 {
    // 界面在跑：让它改，被控端也立刻换过来（和设置面板里点一下完全相同）
    if let Some(reply) = ctl::ask(json!({"cmd": "settings.set", "key": key, "value": value})) {
        if let Some(err) = reply.get("error").and_then(Value::as_str) {
            eprintln!("改不了：{err}");
            return 1;
        }
        let changed = reply
            .get("changed")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        if json_out {
            print_json(&json!({"key": key, "value": value, "changed": changed}));
        } else if changed {
            println!("{key} = {}（已生效）", text_or(&value, "—"));
        } else {
            println!("{key} = {}（本来就是）", text_or(&value, "—"));
        }
        return 0;
    }
    // 界面没在跑：写文件，下次启动按文件里的来
    match config::save_one(key, &value) {
        Ok(changed) => {
            if json_out {
                print_json(&json!({"key": key, "value": value, "changed": changed}));
            } else if changed {
                println!(
                    "{key} = {}（界面没在跑，下次启动生效）",
                    text_or(&value, "—")
                );
            } else {
                println!("{key} = {}（本来就是）", text_or(&value, "—"));
            }
            0
        }
        Err(e) => {
            eprintln!("改不了：{e:#}");
            1
        }
    }
}

/// `true` / `false` / `on` / `off` / 数字 / 其余当字符串
fn parse_value(text: &str) -> Value {
    match text {
        "true" | "on" => json!(true),
        "false" | "off" => json!(false),
        other => match other.parse::<i64>() {
            Ok(n) => json!(n),
            Err(_) => json!(other),
        },
    }
}

// ─────────────────────────────── devices ───────────────────────────────

fn device_list(rest: &[String]) -> i32 {
    let json_out = flag(rest);
    let list = devices::load();
    if json_out {
        print_json(&serde_json::to_value(&list).unwrap_or(Value::Null));
        return 0;
    }
    if list.is_empty() {
        println!("「我的设备」是空的");
        return 0;
    }
    for d in &list {
        let name = match (&d.alias, d.name.as_str()) {
            (Some(alias), "") => alias.clone(),
            (Some(alias), name) => format!("{alias}（{name}）"),
            (None, name) => name.to_string(),
        };
        println!(
            "{} · {} · {}",
            if name.is_empty() {
                "（没有名字）"
            } else {
                &name
            },
            d.code,
            d.host_key.as_deref().unwrap_or("（没有公钥）")
        );
    }
    0
}

// ─────────────────────────────── unlock ───────────────────────────────

fn unlock(rest: &[String]) -> i32 {
    let json_out = flag(rest);
    let words: Vec<&str> = rest
        .iter()
        .map(String::as_str)
        .filter(|w| !w.starts_with("--"))
        .collect();
    let (action, target) = match words.as_slice() {
        [action, target] => (*action, *target),
        _ => {
            eprintln!(
                "用法：airhand unlock has|store|forget <设备>（设备：对方公钥、6 位控制码或设备名）"
            );
            return 2;
        }
    };
    let Some(host_key) = resolve(target) else {
        eprintln!("找不到这台设备：{target}（用 `airhand devices` 看「我的设备」）");
        return 2;
    };
    match action {
        "has" => match crate::credentials::has(&host_key) {
            Ok(stored) => {
                if json_out {
                    print_json(&json!({"hostKey": host_key, "stored": stored}));
                } else {
                    println!("{}", if stored { "有" } else { "没有" });
                }
                0
            }
            Err(e) => {
                eprintln!("读不了凭据库：{e}");
                1
            }
        },
        "store" => {
            let Some(password) = read_password() else {
                eprintln!("没有从标准输入读到密码");
                return 2;
            };
            match crate::credentials::store(&host_key, &password) {
                Ok(()) => {
                    if json_out {
                        print_json(&json!({"hostKey": host_key, "stored": true}));
                    } else {
                        println!("已存进凭据库：{}", short(&host_key));
                    }
                    0
                }
                Err(e) => {
                    eprintln!("存不了：{e}");
                    1
                }
            }
        }
        "forget" => match crate::credentials::forget(&host_key) {
            Ok(()) => {
                if json_out {
                    print_json(&json!({"hostKey": host_key, "stored": false}));
                } else {
                    println!("已删除（{}）", short(&host_key));
                }
                0
            }
            Err(e) => {
                eprintln!("删不了：{e}");
                1
            }
        },
        other => {
            eprintln!("不认识的 unlock 动作：{other}（has / store / forget）");
            2
        }
    }
}

/// 从标准输入读一行密码：不进命令行（命令行会被记进 shell 历史、`ps` 里也看得见）
fn read_password() -> Option<String> {
    let mut line = String::new();
    std::io::stdin().lock().read_line(&mut line).ok()?;
    let password = line.trim_end_matches(['\r', '\n']).to_string();
    (!password.is_empty()).then_some(password)
}

/// `<设备>` → 对方公钥：公钥原样用，6 位控制码 / 名字去「我的设备」里找
fn resolve(target: &str) -> Option<String> {
    let is_key = target.len() == 64 && target.chars().all(|c| c.is_ascii_hexdigit());
    if is_key {
        return Some(target.to_ascii_lowercase());
    }
    devices::load()
        .into_iter()
        .find(|d| {
            d.code == target
                || d.alias.as_deref() == Some(target)
                || (!d.name.is_empty() && d.name.trim() == target)
        })
        .and_then(|d| d.host_key)
}

// ─────────────────────────────── paths ───────────────────────────────

fn paths(rest: &[String]) -> i32 {
    let config_path = config::path();
    let credentials = credentials_path();
    let ctl = ctl::file();
    if flag(rest) {
        print_json(&json!({
            "config": path_text(config_path.as_deref()),
            "credentials": path_text(credentials.as_deref()),
            "ctl": path_text(ctl.as_deref()),
        }));
        return 0;
    }
    println!("配置: {}", path_text(config_path.as_deref()));
    println!("凭据: {}", path_text(credentials.as_deref()));
    println!("通道: {}", path_text(ctl.as_deref()));
    0
}

/// `credentials.json` 就在 `config.toml` 旁边（见 `credentials` 模块的模块说明）
fn credentials_path() -> Option<std::path::PathBuf> {
    Some(config::path()?.with_file_name("credentials.json"))
}

fn path_text(path: Option<&std::path::Path>) -> String {
    path.map(|p| p.display().to_string())
        .unwrap_or_else(|| "—".into())
}

// ─────────────────────────────── 其它 ───────────────────────────────

fn flag(rest: &[String]) -> bool {
    rest.iter().any(|a| a == "--json")
}

fn print_json(v: &Value) {
    let text = match v {
        Value::Array(_) | Value::Object(_) => serde_json::to_string_pretty(v),
        other => Ok(other.to_string()),
    };
    match text {
        Ok(text) => println!("{text}"),
        Err(_) => println!("null"),
    }
    let _ = std::io::stdout().flush();
}

/// 公钥的前 12 位：报个身份够了，整串太长
fn short(host_key: &str) -> &str {
    &host_key[..host_key.len().min(12)]
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 设置面板里的值只有这几种：开关、数字、字符串
    #[test]
    fn values_are_typed() {
        assert_eq!(parse_value("true"), json!(true));
        assert_eq!(parse_value("on"), json!(true));
        assert_eq!(parse_value("false"), json!(false));
        assert_eq!(parse_value("off"), json!(false));
        assert_eq!(parse_value("30"), json!(30));
        assert_eq!(parse_value("prerelease"), json!("prerelease"));
        // 通道名不能被当成开关
        assert_eq!(parse_value("stable"), json!("stable"));
    }

    /// `--json` 只是开关，不参与参数解析
    #[test]
    fn json_flag_is_not_an_argument() {
        let rest = vec![
            "set".to_string(),
            "auto_unlock".to_string(),
            "false".to_string(),
        ];
        assert!(!flag(&rest));
        let mut with = rest.clone();
        with.push("--json".into());
        assert!(flag(&with));
        let words: Vec<&str> = with
            .iter()
            .map(String::as_str)
            .filter(|w| !w.starts_with("--"))
            .collect();
        assert_eq!(words, ["set", "auto_unlock", "false"]);
    }

    /// 打印公钥只取前 12 位，短了也不能越界
    #[test]
    fn short_never_panics() {
        assert_eq!(short("f559c164c1cbc960"), "f559c164c1cb");
        assert_eq!(short("abc"), "abc");
        assert_eq!(short(""), "");
    }

    /// 状态里的连接状态：字符串原样，`null` 给破折号，对象的按 JSON 写
    #[test]
    fn server_states_read_well() {
        assert_eq!(server_text(&json!({"state": "connected"})), "已连接");
        assert_eq!(server_text(&json!({"state": "connecting"})), "正在连接");
        assert_eq!(
            server_text(&json!({"state": "disconnected", "reason": {"CertMismatch": null}})),
            "断开了（CertMismatch）"
        );
        assert_eq!(
            server_text(&json!({
                "state": "disconnected",
                "reason": {"ServerUnreachable": {"detail": "timed out"}}
            })),
            "断开了（ServerUnreachable: timed out）"
        );
        // 认不出来就照实写，不猜
        assert_eq!(server_text(&json!("connected")), "connected");
        assert_eq!(server_text(&Value::Null), "—");
        assert_eq!(text_or(&json!(true), "—"), "true");
        assert_eq!(text_or(&Value::Null, "—"), "—");
    }
}
