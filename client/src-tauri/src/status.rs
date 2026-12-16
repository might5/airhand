//! 全局运行状态（模式 / 被控端 / 控制端与服务器的连接），托盘菜单据此刷新。

use std::sync::Arc;

use airhand_link::ServerState;
use airhand_link::net::Report;
use airhand_proto::signal::Peer;
use serde::{Deserialize, Serialize};
use tokio::sync::watch;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    /// 被控端（默认）：控制台没有打开。被控端一直在运行（见 [`HOST_WITH_CONSOLE`]），这里只表示控制台没有打开
    Host,
    /// 控制端（控制台打开着）
    Controller,
}

/// 打开控制台（控制端模式）时被控端照常运行，本机照样能被控制：被控端不管在系统服务里
/// （Windows 为所有用户安装）还是在本进程里（仅为当前用户安装、调试构建、macOS / Linux）都一直运行，
/// 模式只表示控制台开没开。以前 macOS / Linux 上打开控制台会把本进程里的被控端停下，
/// 忘了关控制台本机就从服务器上掉线，也把虚拟显示器一起撤掉了
pub const HOST_WITH_CONSOLE: bool = true;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AppStatus {
    pub mode: Mode,
    /// 被控端
    pub host: HostStatus,
    /// 控制端与服务器的连接（控制端模式）
    pub controller: ServerState,
    /// Windows 安装版：被控端运行在系统服务里（见 [`crate::winsvc`]）；被控端在本进程里运行时为 `None`
    pub service: Option<ServiceStatus>,
    /// Windows 仅为当前用户安装（见 `winsvc::user`）：登录时自动启动打开了没有。
    /// 为所有用户安装、调试构建直接运行时为 `None`
    #[cfg(windows)]
    pub user_autostart: Option<bool>,
    /// macOS：登录时自动启动（见 [`crate::login_item`]）。不是从 App 运行（开发时直接运行可执行文件）、
    /// 或者还没查到时为 `None`
    #[cfg(target_os = "macos")]
    pub(crate) login_item: Option<crate::login_item::State>,
    /// 自动更新（见 [`crate::update`]）：托盘菜单和控制台的设置里显示
    pub update: crate::update::UpdateStatus,
}

impl Default for AppStatus {
    fn default() -> Self {
        Self {
            mode: Mode::Host,
            host: HostStatus::default(),
            controller: ServerState::Connecting,
            service: None,
            #[cfg(windows)]
            user_autostart: None,
            #[cfg(target_os = "macos")]
            login_item: None,
            update: crate::update::UpdateStatus::default(),
        }
    }
}

impl AppStatus {
    /// 托盘要不要显示被控端的状态：被控端一直运行时（Windows）一直显示，否则只在被控端模式显示
    pub fn shows_host(&self) -> bool {
        HOST_WITH_CONSOLE || self.mode == Mode::Host
    }
}

/// 被控端的状态。Windows 安装版由系统服务里的被控端经命名管道发给托盘（见 `winsvc::ipc`）
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HostStatus {
    pub server: ServerState,
    /// 控制码（已连接时有效）
    pub code: Option<u32>,
    /// 正在控制本机的控制端
    pub controllers: Vec<Controller>,
    /// 配对码（6 位数字，见 `airhand_proto::handshake` 的"配对"）。`None`：还不知道（被控端还没启动、托盘还没连上服务里的被控端）
    #[serde(default)]
    pub pairing: Option<String>,
    /// 有人多次输错配对码，配对暂停了：本机用户换一个配对码才恢复
    #[serde(default)]
    pub pairing_locked: bool,
    /// 配对过的控制端有几个
    #[serde(default)]
    pub paired: usize,
    /// 远程控制结束后锁屏（托盘菜单里切换，见 `host::ending`）。`None`：还不知道（被控端还没启动、
    /// 托盘还没连上服务里的被控端、服务里的被控端是旧版本），托盘里不显示这一项
    #[serde(default)]
    pub lock_on_end: Option<bool>,
    /// 不自动睡眠（macOS，菜单栏图标的菜单里切换，见 `host::power`）。`None`：这个平台没有这一项（Windows、Linux）、
    /// 被控端还没启动，菜单里不显示这一项
    #[serde(default)]
    pub prevent_sleep: Option<bool>,
    /// 允许控制端远程解锁本机屏幕（托盘菜单里切换，见 `host::unlock`）。`None`：这个平台做不到
    /// （Linux）、被控端还没启动，菜单里不显示这一项
    #[serde(default)]
    pub auto_unlock: Option<bool>,
    /// 采集声音时本机静音（macOS，菜单栏图标的菜单里切换，见 `host::audio`）。`None`：这个平台做不到
    /// （Windows、Linux）、被控端还没启动，菜单里不显示这一项
    #[serde(default)]
    pub mute_local: Option<bool>,
    /// 本机可以被"按地址直连"的地址（`192.168.1.10:4433` 这样的内网 IP + 直连端口），设置面板显示给对方填。
    /// 空：没开启「允许按地址直连」（见 `config::direct_accept`），或者被控端没在跑
    #[serde(default)]
    pub direct_addrs: Vec<String>,
}

impl Default for HostStatus {
    fn default() -> Self {
        Self {
            server: ServerState::Connecting,
            code: None,
            controllers: Vec::new(),
            pairing: None,
            pairing_locked: false,
            paired: 0,
            lock_on_end: None,
            prevent_sleep: None,
            auto_unlock: None,
            mute_local: None,
            direct_addrs: Vec::new(),
        }
    }
}

/// Windows 安装版：系统服务里的被控端
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ServiceStatus {
    /// 托盘连上了服务里的被控端（没连上时 [`AppStatus::host`] 没有意义）
    pub connected: bool,
    /// 服务在运行（没连上的话：被控端正在启动，或者在另一个用户的会话里）
    pub running: bool,
    /// 本会话不是控制台会话：被控端在屏幕前的另一个用户那里运行（快速切换用户、远程桌面）
    pub elsewhere: bool,
    /// 开机自动启动
    pub autostart: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Controller {
    pub session_id: u64,
    pub peer: Peer,
    /// 端到端握手之后才有：安全码（控制端显示的是同一个，见 `airhand_proto::handshake`）
    #[serde(default)]
    pub safety: Option<String>,
}

/// 控制台的设置面板「控制与配对」要显示的那几个码：控制码、配对码。
///
/// 只挑面板用得上的几项，不把整个 [`HostStatus`] 发过去（服务器连接、权限开关这些面板不管，
/// 发过去只会让面板跟着无关的变化重画）。两个码在这里就已经是分好组的写法
/// （`airhand_proto::format_code` / `format_pairing`，都是 3+3），和托盘菜单里显示的一样，
/// 界面不用自己会格式化，也不用担心两边断得不一样。要复制出去的是纯数字，由界面自己去掉空格
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostCodes {
    /// 控制码。`None`：还没连上中转服务器，码还不知道（连上之后才有）
    pub code: Option<String>,
    /// 配对码（第一次连接本机时要输入的 6 位数字）。`None`：还不知道（被控端还没启动）
    pub pairing: Option<String>,
    /// 有人多次输错配对码，配对暂停了
    pub pairing_locked: bool,
    /// 本机能被"按地址直连"的地址（`192.168.1.10:4433`）；空：没开启「允许按地址直连」或者被控端没在跑。
    /// 设置面板把它显示出来，对方照着填
    pub direct_addrs: Vec<String>,
}

impl HostCodes {
    /// 从被控端的状态里挑出设置面板要的几项
    pub fn of(host: &HostStatus) -> Self {
        Self {
            code: host.code.map(airhand_proto::format_code),
            pairing: host.pairing.as_deref().map(airhand_proto::format_pairing),
            pairing_locked: host.pairing_locked,
            direct_addrs: host.direct_addrs.clone(),
        }
    }
}

/// 正在控制本机的控制端：设置面板「被控行为」第一排那一行要显示的。
///
/// 和 [`HostCodes`] 一样只挑界面用得上的几项，而且把 [`Peer`] 拆成了名字和地址两个字符串：
/// 界面要的是能直接写上去的文字，不必知道地址是怎么编码的。`session_id` 是断开某一个时要用的号码
/// （见 lib.rs 的 `host_kick`）
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Controlling {
    /// 端到端握手确认过的计算机名（控制端自己报的，可能为空）
    pub name: String,
    /// 服务器看到的控制端地址
    pub ip: String,
    /// 端到端握手之后才有：安全码（控制端界面上显示的是同一个，`000-000` 的写法）
    pub safety: Option<String>,
    /// 只断开这一个时用它
    pub session_id: u64,
}

impl Controlling {
    /// 现在正在控制本机的控制端，先连上的在前
    pub fn of(host: &HostStatus) -> Vec<Self> {
        host.controllers
            .iter()
            .map(|c| Self {
                name: c.peer.name.clone(),
                ip: peer_ip(c.peer.ip),
                safety: c.safety.clone(),
                session_id: c.session_id,
            })
            .collect()
    }
}

/// 服务器报的控制端地址，写成界面能直接看的文字。
///
/// 服务器那边可能是 IPv6 套接字，IPv4 的控制端在它眼里是 `::ffff:192.168.1.20` 这种映射地址：
/// 照原样写上去没人看得懂，所以映射的一律按 IPv4 写
fn peer_ip(ip: std::net::IpAddr) -> String {
    match ip {
        std::net::IpAddr::V6(v6) => match v6.to_ipv4_mapped() {
            Some(v4) => v4.to_string(),
            None => v6.to_string(),
        },
        v4 => v4.to_string(),
    }
}

pub type StatusHub = Arc<watch::Sender<AppStatus>>;

pub fn new_hub() -> StatusHub {
    Arc::new(watch::Sender::new(AppStatus::default()))
}

/// 把控制端与服务器的连接状态写进 `hub`
pub fn controller_reporter(hub: &StatusHub) -> Report {
    let hub = hub.clone();
    Arc::new(move |s| {
        hub.send_if_modified(|st| {
            let changed = st.controller != s;
            st.controller = s;
            changed
        });
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 设置面板那一行要的就是这些：名字、地址、安全码、号码。顺序跟会话进来的顺序一样
    /// （先连上的在前），地址转成字符串（界面直接写上去），没握手完的会话不在列表里
    #[test]
    fn controlling_lists_the_controllers_in_order() {
        let mut host = HostStatus::default();
        assert!(Controlling::of(&host).is_empty());

        host.controllers = vec![
            Controller {
                session_id: 7,
                peer: Peer {
                    name: "MacBook Pro".into(),
                    ip: "192.168.1.20".parse().unwrap(),
                },
                safety: Some("123-456".into()),
            },
            // 老版本控制端没报名字、也没到安全码那一步
            Controller {
                session_id: 9,
                peer: Peer {
                    name: String::new(),
                    ip: "10.0.0.5".parse().unwrap(),
                },
                safety: None,
            },
        ];

        let list = Controlling::of(&host);
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].name, "MacBook Pro");
        assert_eq!(list[0].ip, "192.168.1.20");
        assert_eq!(list[0].safety.as_deref(), Some("123-456"));
        assert_eq!(list[0].session_id, 7);
        assert_eq!(list[1].name, "");
        assert_eq!(list[1].ip, "10.0.0.5");
        assert_eq!(list[1].safety, None);
        assert_eq!(list[1].session_id, 9);

        // 发到前端的字段名：界面照 camelCase 读（sessionId，不是 session_id）
        let json = serde_json::to_value(&list[0]).unwrap();
        assert_eq!(json["sessionId"], 7);
        assert_eq!(json["name"], "MacBook Pro");
        assert_eq!(json["safety"], "123-456");
    }

    /// 服务器在 IPv6 套接字上看到 IPv4 的控制端：地址是映射写法，界面上要按 IPv4 写
    #[test]
    fn peer_ip_unwraps_ipv4_mapped_addresses() {
        assert_eq!(peer_ip("192.168.1.20".parse().unwrap()), "192.168.1.20");
        assert_eq!(
            peer_ip("::ffff:203.0.113.9".parse().unwrap()),
            "203.0.113.9"
        );
        // 真的 IPv6 照原样
        assert_eq!(peer_ip("2001:db8::1".parse().unwrap()), "2001:db8::1");
    }
}
