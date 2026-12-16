//! 手动地址直连（A 档）：控制端直接连到被控端的 `host:port`，不经中转服务器的信令。
//!
//! 中转撮合之外的一条路：用户在控制端填对方屏幕上显示的地址（内网 IP、公网 IP 或者域名），
//! 控制端的 QUIC 直接连过去，端到端握手（见 [`crate::secure`]）照旧在这条连接上跑一遍：
//!
//! * 控制端：拨号（域名和 IP 都吃）+ 首条双向流上跑 `secure::initiate` / `Initiation::finish`；
//! * 被控端：入站连接的首条双向流上跑 `secure::respond`，`session_id` 本地生成
//!   （这条路上没有服务器分配会话号），之后接进现有的会话启动路径。
//!
//! 地址只决定"往哪连"，认证仍然由握手决定：被控端记着的控制端走 [`ManualAuth::Known`]（只认它的公钥，
//! 控制码不参与密码学）；没见过的控制端要用对方屏幕上显示的控制码和配对码一起算密码（[`ManualAuth::Pairing`]）。
//! 两样都得有，缺哪个就说清楚缺哪个（见 [`ManualError::MissingCode`] / [`ManualError::MissingPairing`]）。
//!
//! # 两端各自的入口
//!
//! 地址解析（[`ManualTarget::parse`]）、凭证判断（[`ManualCreds::resolve`]）、被控端的入站节流
//! （[`ManualGate`]）、控制端的拨号（[`manual_connect`]）和被控端的接入点（[`manual_respond`]）
//! 都是真的：控制端连上之后走 [`crate::controller::link::establish`]，被控端走
//! [`crate::host::HostStreams::open`]，和经中转时是同一段握手与会话启动代码。

use std::fmt;
use std::net::{Ipv6Addr, SocketAddr};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use airhand_proto::SessionLane;
use airhand_proto::handshake::{ControllerIntro, MAX_MSG};
use quinn::{Connection, Endpoint};
use tokio::sync::OwnedSemaphorePermit;

use crate::controller::Established;
use crate::controller::establish as establish_link;
use crate::lanes::{Router, first_stream, open_lane};
use crate::net;
use crate::secure::{self, Identity, Initiator, InitiatorParams, STEP_TIMEOUT};
use crate::tasks::OwnedTask;
use crate::wire::{read_packet, write_frame};
use crate::Problem;

/// 这条连接上的会话号。
///
/// 手动直连没有服务器分配会话号，两端都说好了用 1（控制端也按 1 开会话的每条通道）。
pub const SESSION_ID: u64 = 1;

/// 被控端的地址：用户在控制端里填的那一格（`1.2.3.4:4433`、`[::1]:4433`、`example.com:4433`）。
///
/// 只认「host:port」这一种写法：没写端口就报错（不知道该连哪，猜一个默认端口会在错的端口上等 8 秒超时）。
#[derive(Debug, Clone, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ManualTarget {
    /// 主机名或者 IP（IPv6 不带方括号，见 [`ManualTarget::authority`]）
    pub host: String,
    /// 端口（UDP，被控端的直连端口；和服务器一样默认 4433）
    pub port: u16,
}

impl ManualTarget {
    /// 解析用户填的地址，支持 `1.2.3.4:4433`、`[::1]:4433`、`example.com:4433`。
    ///
    /// 前后空白不要紧；端口必须是 1..=65535 的数字，IPv6 必须带方括号（不然和端口的 `:` 分不开）。
    pub fn parse(text: &str) -> Result<Self, ManualError> {
        let text = text.trim();
        if text.is_empty() {
            return Err(ManualError::EmptyAddress);
        }
        let (host, port) = match text.strip_prefix('[') {
            // [::1]:4433
            Some(rest) => {
                let (host, rest) = rest.split_once(']').ok_or_else(|| ManualError::BadHost {
                    host: text.to_string(),
                    why: "IPv6 地址要方括号包起来，例如 [::1]:4433",
                })?;
                let port = rest.strip_prefix(':').ok_or(ManualError::MissingPort)?;
                if host.parse::<Ipv6Addr>().is_err() {
                    return Err(ManualError::BadHost {
                        host: host.to_string(),
                        why: "方括号里只能是 IPv6 地址",
                    });
                }
                (host, port)
            }
            None => {
                let (host, port) = text.rsplit_once(':').ok_or(ManualError::MissingPort)?;
                // example.com:1:2 这种、或者没加方括号的 IPv6：分不清哪个是主机名
                if host.contains(':') {
                    return Err(ManualError::BadHost {
                        host: host.to_string(),
                        why: "IPv6 地址要方括号包起来，例如 [::1]:4433",
                    });
                }
                (host, port)
            }
        };
        if host.is_empty() {
            return Err(ManualError::EmptyHost);
        }
        if host
            .chars()
            .any(|c| c.is_whitespace() || c == '/' || c == '@' || c == '?')
        {
            return Err(ManualError::BadHost {
                host: host.to_string(),
                why: "只能是主机名或者 IP 地址",
            });
        }
        let parsed: Option<u16> = port.parse().ok().filter(|p| *p != 0);
        let port = parsed.ok_or_else(|| ManualError::BadPort {
            port: port.to_string(),
        })?;
        Ok(Self {
            host: host.to_string(),
            port,
        })
    }

    /// 拼回 `host:port`（IPv6 加方括号）：交给拨号那一层解析、连接用（`net::resolve` 认这种写法）。
    pub fn authority(&self) -> String {
        if self.host.contains(':') {
            format!("[{}]:{}", self.host, self.port)
        } else {
            format!("{}:{}", self.host, self.port)
        }
    }
}

impl fmt::Display for ManualTarget {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.authority())
    }
}

/// 手动直连时用户手上另外两样东西：控制码（对方屏幕上显示的那 6 位）和配对码（对方"配对"里显示的那一串）。
///
/// 两个都可能有、可能没有：被控端记着这台控制端时两样都不用（[`ManualAuth::Known`]），
/// 没见过时要两样一起算密码。缺哪个说哪个，不要静默失败（见 [`ManualCreds::resolve`]）。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ManualCreds {
    /// 对方的控制码（`u32`，界面上按 3+3 显示）
    pub code: Option<u32>,
    /// 对方屏幕上显示的配对码
    pub pairing: Option<String>,
}

impl ManualCreds {
    /// 判断这条手动直连用哪种认证方式。`known`：被控端记着这台控制端（本机存着对方的公钥）。
    pub fn resolve(&self, known: bool) -> Result<ManualAuth, ManualError> {
        // 对方记着这台控制端：只认它的公钥，控制码不参与密码学
        if known {
            return Ok(ManualAuth::Known);
        }
        let Some(code) = self.code else {
            return Err(ManualError::MissingCode);
        };
        let pairing = self.pairing.as_deref().map(str::trim).unwrap_or("");
        if pairing.is_empty() {
            return Err(ManualError::MissingPairing);
        }
        Ok(ManualAuth::Pairing {
            code,
            pairing: pairing.to_string(),
        })
    }
}

/// 手动直连的认证方式，由 [`ManualCreds::resolve`] 决定。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ManualAuth {
    /// 被控端记着这台控制端：握手只认它的公钥（`Pattern::Known`），控制码不参与密码学
    Known,
    /// 被控端还不认识这台控制端：控制码和配对码一起算密码（`Pattern::Pairing`）
    Pairing { code: u32, pairing: String },
}

/// 手动直连出错的原因：每条都能直接显示给用户（说清楚是地址写错了还是缺了哪个码）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ManualError {
    /// 地址是空的
    EmptyAddress,
    /// 地址里没有端口
    MissingPort,
    /// 端口不是 1..=65535 的数字
    BadPort { port: String },
    /// 端口前面没有主机名
    EmptyHost,
    /// 主机名或者 IP 写得不对
    BadHost { host: String, why: &'static str },
    /// 被控端还不认识这台控制端，又没填对方的控制码
    MissingCode,
    /// 被控端还不认识这台控制端，又没填对方的配对码
    MissingPairing,
    /// 刚有几次连接没认成功，被控端暂时不再接（`retry_after`：还要等几秒）
    Locked { retry_after: u64 },
    /// 地址解析不了（域名查不到，或者写成了查不到的名字）——多半是地址写错了
    ResolveFailed { why: String },
    /// 连不上（网络不通、对端没在监听这个端口、防火墙、TLS 没谈成，8 秒还没连上也算）
    Unreachable { why: String },
    /// 连上了，但握手的开头没读完：流没开、超时或者对端断开
    HandshakeFailed { why: String },
}

impl fmt::Display for ManualError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::EmptyAddress => f.write_str("请填对方的地址，格式 host:port，例如 192.168.1.10:4433"),
            Self::MissingPort => f.write_str("地址里没有端口，格式 host:port，例如 192.168.1.10:4433"),
            Self::BadPort { port } => {
                write!(f, "端口 {port} 不对：要 1 到 65535 之间的数字")
            }
            Self::EmptyHost => f.write_str("地址里没有主机名，格式 host:port，例如 192.168.1.10:4433"),
            Self::BadHost { host, why } => write!(f, "地址 {host} 不能用：{why}"),
            Self::MissingCode => f.write_str("对方还不认识这台控制端：请填对方屏幕上显示的控制码"),
            Self::MissingPairing => {
                f.write_str("对方还不认识这台控制端：请填对方配对里显示的那一串配对码")
            }
            Self::Locked { retry_after } => {
                write!(f, "刚有几次连接没认成功：请等 {retry_after} 秒后再连")
            }
            Self::ResolveFailed { why } => write!(f, "地址解析不了：{why}"),
            Self::Unreachable { why } => {
                write!(f, "连不上这个地址：对方没开手动直连、端口不对，或者不在同一个网络里（{why}）")
            }
            Self::HandshakeFailed { why } => write!(f, "握手的开头没读完：{why}"),
        }
    }
}

impl std::error::Error for ManualError {}

/// 连错这么多次之后锁 [`LOCK`]（配对码只有 6 位，没有退避的话在线穷举是可行的）
pub const LOCK_AFTER: u32 = 5;
/// 锁多久
const LOCK: Duration = Duration::from_secs(60);

/// 被控端的入站节流：手动直连的端口在哪都能连，没认成功的连接一次一次退避，连错太多次锁一会儿。
///
/// 挡的是"同一台被控端被同一个来源反复试"：配对码的预算在 [`crate::host::pairing`] 里按控制端算，
/// 这里按连接算，两者互不代替（这一层不需要知道是谁在连）。
#[derive(Debug, Default)]
pub struct ManualGate {
    state: Mutex<GateState>,
}

#[derive(Debug, Default)]
struct GateState {
    /// 连续没成功的次数（握手的第一条消息没读到，或者没交给会话）
    failures: u32,
    /// 到什么时候之前不再接新的
    locked_until: Option<Instant>,
}

impl ManualGate {
    pub fn new() -> Self {
        Self::default()
    }

    /// 接不接这条连接：锁着时返回还要等几秒（被控端据此关连接并写明原因，让控制端知道不是地址写错了）
    pub fn begin(&self) -> Result<(), ManualError> {
        self.begin_at(Instant::now())
    }

    /// 这次没成功：记一次，接下来一段时间不再接
    pub fn fail(&self) {
        self.fail_at(Instant::now());
    }

    /// 这次成了（握手的第一条消息读到了，会话交给主循环了）：从头算
    pub fn ok(&self) {
        *self.state.lock().unwrap() = GateState::default();
    }

    fn begin_at(&self, now: Instant) -> Result<(), ManualError> {
        let mut st = self.state.lock().unwrap();
        match st.locked_until {
            Some(until) if until > now => {
                let left = until - now;
                // 向上取整：还剩 0.3 秒时说"等 1 秒"，说"等 0 秒"等于叫它马上再试
                let secs = left.as_secs() + u64::from(left.subsec_nanos() > 0);
                Err(ManualError::Locked { retry_after: secs })
            }
            Some(_) => {
                // 锁过去了：从头算（失败次数不清零，好让下一次失败接着往后退）
                st.locked_until = None;
                Ok(())
            }
            None => Ok(()),
        }
    }

    fn fail_at(&self, now: Instant) {
        let mut st = self.state.lock().unwrap();
        st.failures = st.failures.saturating_add(1);
        st.locked_until = Some(now + backoff(st.failures));
    }
}

/// 第 `n` 次失败之后等多久再接受新的：1s、2s、4s…最多 [`LOCK`]
fn backoff(failures: u32) -> Duration {
    if failures >= LOCK_AFTER {
        return LOCK;
    }
    Duration::from_secs(1u64 << failures.saturating_sub(1)).min(LOCK)
}

/// 被控端收到的一条手动直连：握手的第一条消息已经读出来了，等着开始会话（见 [`crate::host::Incoming`]）。
///
/// 会话本身由 `host` 的主循环起：它把这里的东西装进 `Incoming`，之后和经中转来的会话走同一条路
/// （[`crate::host::serve`] 里的端到端握手、显示、输入、文件）。
pub struct Arrival {
    /// 控制端连过来的这条 QUIC 连接：会话的通道、数据报都在这上面
    pub conn: Connection,
    /// 这条连接上的分发：会话按 [`SESSION_ID`] 登记
    pub router: Arc<Router>,
    /// 分发任务：跟着会话走，会话结束才停
    pub router_task: OwnedTask<()>,
    /// 握手的第一条消息（控制端在首条控制通道上送来的，就是 `secure::respond` 的 `init`）
    pub init: Vec<u8>,
    /// 控制端连过来的地址（会话信息里的 IP）
    pub peer_ip: SocketAddr,
    /// 这条连接占的名额（同一时间只接一条手动直连）：会话结束才放
    pub permit: OwnedSemaphorePermit,
}

/// 控制端手动直连要的参数。
pub struct ManualParams<'a> {
    /// 本机的身份密钥（端到端加密，见 [`crate::secure::Identity`]）
    pub me: &'a Identity,
    /// 之前记下的被控端公钥：只认它（`None`：第一次连，记下这次的）
    pub host_key: Option<[u8; 32]>,
    /// 用哪种认证方式（[`ManualCreds::resolve`] 的结果）
    pub auth: &'a ManualAuth,
    /// 介绍：设备名、系统、开始时画质和声音、看哪几个显示器（和经中转时发的同一个）
    pub intro: &'a ControllerIntro,
}

/// 手动直连建好的会话：和经中转建立时同一份 [`Established`]，外加这条连接自己要活到会话结束的东西。
pub struct Connected {
    /// 握手做完、本端通道开好的会话（见 [`crate::controller::link`]）
    pub link: Established,
    /// 连被控端的 endpoint：它一关，这条连接就断了（没有服务在背后替我们留着它）
    pub endpoint: Endpoint,
    /// 这条连接上的分发（见 [`Router::start`]）：会话结束才停
    pub router: OwnedTask<()>,
}

/// 控制端：直接连到 `target`，在这条连接上做完端到端握手，产出和经中转建立会话时等价的 [`Established`]。
///
/// 顺序和被控端对齐（见 [`manual_respond`]）：先开一条控制通道写进握手的第一条消息（首条双向流那样的一段
/// 前缀帧），发完关掉写的一半；剩下的握手（等被控端的回答、开本端控制流、确认）全交给
/// [`crate::controller::link::establish`]，和经中转时是同一段代码。
///
/// 失败时：拨号阶段的错误是 [`ManualError`]（地址解析不了、连不上），握手阶段的错误是
/// [`crate::Problem`]（对方要配对码、配对码不对、身份变了……），都由界面按类型显示。
pub async fn manual_connect(
    target: &ManualTarget,
    params: ManualParams<'_>,
) -> Result<Connected, Problem> {
    let authority = target.authority();
    // 地址只决定往哪连：域名、IPv4、IPv6 都吃，几个地址同时试（见 `net::connect_any`）
    let (addrs, sni) = net::resolve(&authority).await.map_err(|e| {
        Problem::failed(ManualError::ResolveFailed {
            why: format!("{e:#}"),
        })
    })?;
    // 直连的 TLS 没有可以对照的指纹：这条路的身份靠下面的端到端握手来认（对方记着本机就只认它的公钥，
    // 不认识就靠控制码和配对码）。TLS 这一层出示本端的证书、接受对面的证书（见 `tls::client_config_tofu`），
    // 照样校验握手签名：中间人截得住包也冒充不了两端
    let (endpoint, _punch, conn) = net::connect_any_direct(&authority, addrs, sni)
        .await
        .map_err(|e| {
            Problem::failed(ManualError::Unreachable {
                why: format!("{e:#}"),
            })
        })?;
    // 分发先起来：被控端读完握手的第一条消息就会往回开流，晚一步就漏了
    let (router, router_task) = Router::start(&conn);
    let (initiator, init) = initiate(params)?;
    let mut first = open_lane(&conn, SESSION_ID, SessionLane::Control)
        .await
        .map_err(|e| {
            Problem::failed(ManualError::HandshakeFailed {
                why: format!("{e:#}"),
            })
        })?;
    write_frame(&mut first, &init)
        .await
        .map_err(|e| {
            Problem::failed(ManualError::HandshakeFailed {
                why: format!("{e:#}"),
            })
        })?;
    // 这一条只送握手的第一条消息：关掉写的一半，被控端读完就知道没有下文了
    let _ = first.finish();
    let link = establish_link(&router, &conn, SESSION_ID, initiator)
        .await
        .map_err(|e| Problem::from_error(e, Problem::failed))?;
    Ok(Connected {
        link,
        endpoint,
        router: router_task,
    })
}

/// 按 [`ManualParams`] 起端到端握手，返回握手状态和第一条消息（[`HandshakeInit`] 的 CBOR）。
fn initiate(params: ManualParams<'_>) -> Result<(Initiator, Vec<u8>), Problem> {
    // 控制码只在配对时算进密码（见 `handshake::pake_password`）：对方记着本机时它不参与，
    // 所以 `Known` 传什么都一样，这里给 0
    let (code, pairing, host_key) = match params.auth {
        ManualAuth::Known => (0, None, params.host_key),
        ManualAuth::Pairing { code, pairing } => (*code, Some(pairing.as_str()), params.host_key),
    };
    secure::initiate(InitiatorParams {
        code,
        me: params.me,
        host_key,
        pairing,
        intro: params.intro,
    })
    .map_err(|e| Problem::from_error(e, Problem::failed))
}

/// 被控端：手动直连进来的这条连接，把握手的第一条消息读出来（`Arrival.init`）。
///
/// 只有这一步在这里：`secure::respond` 要在这条控制通道上写回答、要等控制端的下一条流，
/// 那些都在 [`crate::host::HostStreams::open`] 里做（它把 `Incoming::init` 当作 `respond` 的 `init`）。
/// 再写一份握手会变成两处实现：改了一边忘了另一边，认证和校验就会悄悄不一致。
///
/// 会话号是 [`SESSION_ID`]：这条路上没有服务器分配会话号，控制端也按它开通道。这里先把首条控制通道上
/// 的那一条消息读走；剩下的流（握手用的那条）等会话自己登记之后照常分发。
pub async fn manual_respond(conn: &Connection) -> Result<(Arc<Router>, OwnedTask<()>, Vec<u8>), ManualError> {
    let (router, router_task) = Router::start(conn);
    let (mut inbox, registration) = router.register(SESSION_ID);
    let read = async {
        let mut stream = first_stream(&mut inbox.control, STEP_TIMEOUT)
            .await
            .map_err(|e| ManualError::HandshakeFailed {
                why: format!("{e:#}"),
            })?;
        read_packet(&mut stream, MAX_MSG)
            .await
            .map_err(|e| ManualError::HandshakeFailed {
                why: format!("{e:#}"),
            })
    };
    let init = match tokio::time::timeout(STEP_TIMEOUT, read).await {
        Ok(Ok(Some(init))) => init,
        Ok(Ok(None)) => {
            return Err(ManualError::HandshakeFailed {
                why: "控制端在首条控制通道上没送握手消息就断开了".into(),
            });
        }
        Ok(Err(e)) => return Err(e),
        Err(_) => {
            return Err(ManualError::HandshakeFailed {
                why: "等了 10 秒也没等到首条控制通道".into(),
            });
        }
    };
    // 会话自己会按同一个会话号再登记一次（`HostStreams::open`）：这里这条先撤掉，
    // 否则它登记的那份会被这次登记一起带走（`Registration` 丢掉时按会话号删）
    drop(registration);
    Ok((router, router_task, init))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_ipv4() {
        let t = ManualTarget::parse("1.2.3.4:4433").unwrap();
        assert_eq!(t.host, "1.2.3.4");
        assert_eq!(t.port, 4433);
        assert_eq!(t.authority(), "1.2.3.4:4433");
        // 前后空白不要紧
        assert_eq!(ManualTarget::parse("  1.2.3.4:4433 ").unwrap(), t);
    }

    #[test]
    fn parses_ipv6_with_brackets() {
        let t = ManualTarget::parse("[::1]:4433").unwrap();
        assert_eq!(t.host, "::1");
        assert_eq!(t.port, 4433);
        // 拨号那一层（net::resolve）认带方括号的写法
        assert_eq!(t.authority(), "[::1]:4433");
    }

    #[test]
    fn parses_host_name() {
        let t = ManualTarget::parse("example.com:4433").unwrap();
        assert_eq!(t.host, "example.com");
        assert_eq!(t.port, 4433);
        assert_eq!(t.to_string(), "example.com:4433");
    }

    #[test]
    fn rejects_bad_addresses() {
        assert_eq!(ManualTarget::parse(""), Err(ManualError::EmptyAddress));
        assert_eq!(
            ManualTarget::parse("1.2.3.4"),
            Err(ManualError::MissingPort)
        );
        assert_eq!(ManualTarget::parse(":4433"), Err(ManualError::EmptyHost));
        assert_eq!(
            ManualTarget::parse("1.2.3.4:0"),
            Err(ManualError::BadPort { port: "0".into() })
        );
        assert_eq!(
            ManualTarget::parse("1.2.3.4:70000"),
            Err(ManualError::BadPort {
                port: "70000".into()
            })
        );
        // 没加方括号的 IPv6 和端口的 : 分不开
        assert!(matches!(
            ManualTarget::parse("::1:4433"),
            Err(ManualError::BadHost { .. })
        ));
        // 方括号里不是 IPv6
        assert!(matches!(
            ManualTarget::parse("[example.com]:4433"),
            Err(ManualError::BadHost { .. })
        ));
        // 少了 ]
        assert!(matches!(
            ManualTarget::parse("[::1:4433"),
            Err(ManualError::BadHost { .. })
        ));
    }

    #[test]
    fn resolve_known_needs_no_codes() {
        let creds = ManualCreds::default();
        assert_eq!(creds.resolve(true), Ok(ManualAuth::Known));
    }

    #[test]
    fn resolve_misses_one_code_at_a_time() {
        // 对方不认识这台控制端：控制码和配对码都要，缺哪个说哪个
        assert_eq!(
            ManualCreds::default().resolve(false),
            Err(ManualError::MissingCode)
        );
        assert_eq!(
            ManualCreds {
                code: Some(123456),
                pairing: None,
            }
            .resolve(false),
            Err(ManualError::MissingPairing)
        );
        // 配对码只有空白也算没填
        assert_eq!(
            ManualCreds {
                code: Some(123456),
                pairing: Some("   ".into()),
            }
            .resolve(false),
            Err(ManualError::MissingPairing)
        );
        assert_eq!(
            ManualCreds {
                code: Some(123456),
                pairing: Some(" ab-cd-ef ".into()),
            }
            .resolve(false),
            Ok(ManualAuth::Pairing {
                code: 123456,
                pairing: "ab-cd-ef".into(),
            })
        );
    }

    #[test]
    fn connect_options_have_no_direct_target_by_default() {
        let opts = crate::controller::ConnectOptions::default();
        assert_eq!(opts.direct, None);
    }
}

#[cfg(test)]
mod gate_tests {
    use super::*;

    #[test]
    fn failures_back_off_and_lock_after_five() {
        let gate = ManualGate::new();
        let t0 = Instant::now();
        // 第一次失败等 1 秒，第二次 2 秒，第三次 4 秒
        for (n, wait) in [(1u32, 1u64), (2, 2), (3, 4)] {
            gate.fail_at(t0);
            assert_eq!(
                gate.begin_at(t0),
                Err(ManualError::Locked { retry_after: wait }),
                "{n} 次失败之后"
            );
            // 等够了就放行，失败次数不清零：下一次失败接着往后退
            assert_eq!(gate.begin_at(t0 + Duration::from_secs(wait)), Ok(()));
        }
        // 第四次 8 秒，第五次起锁满 60 秒（不再往上涨）
        for (n, wait) in [(4u32, 8u64), (5, 60), (6, 60)] {
            gate.fail_at(t0);
            assert_eq!(
                gate.begin_at(t0),
                Err(ManualError::Locked { retry_after: wait }),
                "{n} 次失败之后"
            );
            assert_eq!(gate.begin_at(t0 + Duration::from_secs(wait)), Ok(()));
        }
    }

    #[test]
    fn a_locked_gate_says_how_long_to_wait() {
        let gate = ManualGate::new();
        let t0 = Instant::now();
        for _ in 0..LOCK_AFTER {
            gate.fail_at(t0);
        }
        // 还剩 0.5 秒时说 1 秒：说 0 秒等于叫对方马上再试
        assert_eq!(
            gate.begin_at(t0 + Duration::from_millis(59_500)),
            Err(ManualError::Locked { retry_after: 1 })
        );
        assert_eq!(
            gate.begin_at(t0 + Duration::from_secs(30)),
            Err(ManualError::Locked { retry_after: 30 })
        );
        // 锁过去了就放行
        assert_eq!(gate.begin_at(t0 + LOCK), Ok(()));
    }

    #[test]
    fn a_success_starts_over() {
        let gate = ManualGate::new();
        let t0 = Instant::now();
        gate.fail_at(t0);
        gate.fail_at(t0);
        assert_eq!(
            gate.begin_at(t0),
            Err(ManualError::Locked { retry_after: 2 })
        );
        // 认成功了：之后从头算（不会因为之前错两次就一直被退避）
        gate.ok();
        assert_eq!(gate.begin_at(t0), Ok(()));
        gate.fail_at(t0);
        assert_eq!(
            gate.begin_at(t0),
            Err(ManualError::Locked { retry_after: 1 })
        );
    }
}

#[cfg(test)]
mod loopback_tests {
    use super::*;

    use std::collections::HashSet;
    use std::sync::atomic::{AtomicU32, Ordering};

    use airhand_proto::SESSION_VERSION;
    use airhand_proto::handshake::PublicKey;
    use airhand_proto::session::QualitySettings;

    use crate::direct::tls::{Cert, server_config};
    use crate::secure::{Admission, Gate, PairingAttempt, ResponderParams};

    /// 本机的控制码（配对密码的一半，两端要一样）
    const CODE: u32 = 123_456;

    /// 被控端最小的门：只认一个配对码，配上的控制端记下来，没配上的次数也记下来
    struct TestGate {
        me: Identity,
        code: String,
        failures: AtomicU32,
        known: Mutex<HashSet<PublicKey>>,
    }

    impl TestGate {
        fn new(code: &str) -> Self {
            Self {
                me: Identity::generate(),
                code: code.to_string(),
                failures: AtomicU32::new(0),
                known: Mutex::default(),
            }
        }
    }

    impl Gate for TestGate {
        fn identity(&self) -> Identity {
            self.me.clone()
        }
        fn begin_pairing(&self) -> Option<Box<dyn PairingAttempt + '_>> {
            Some(Box::new(TestAttempt {
                gate: self,
                completed: false,
            }))
        }
        fn is_known(&self, key: &PublicKey) -> bool {
            self.known.lock().unwrap().contains(key)
        }
    }

    struct TestAttempt<'a> {
        gate: &'a TestGate,
        completed: bool,
    }

    impl PairingAttempt for TestAttempt<'_> {
        fn code(&self) -> &str {
            &self.gate.code
        }
        fn complete(mut self: Box<Self>, key: PublicKey, _: &str) -> bool {
            self.gate.known.lock().unwrap().insert(key);
            self.completed = true;
            true
        }
    }

    impl Drop for TestAttempt<'_> {
        fn drop(&mut self) {
            if !self.completed {
                self.gate.failures.fetch_add(1, Ordering::Relaxed);
            }
        }
    }

    fn intro() -> ControllerIntro {
        ControllerIntro {
            version: SESSION_VERSION,
            name: "本机".to_string(),
            os: "macOS".to_string(),
            settings: QualitySettings::default(),
            audio: false,
            view: Vec::new(),
            privacy: false,
            route: None,
        }
    }

    /// 本机起一个被控端（真的 QUIC endpoint），控制端用 [`manual_connect`] 连过去，只用握手那一段。
    ///
    /// 返回：控制端的结果（失败时的 `Debug` 文本）、被控端认出来的方式、被控端记下的失败次数。
    async fn handshake(host_code: &str, entered: &str) -> (Option<String>, Option<Admission>, u32) {
        let gate = Arc::new(TestGate::new(host_code));
        let cert = Cert::generate().unwrap();
        let server = Endpoint::server(
            server_config(&cert).unwrap(),
            SocketAddr::from(([127, 0, 0, 1], 0)),
        )
        .unwrap();
        let port = server.local_addr().unwrap().port();
        let host = {
            let gate = gate.clone();
            tokio::spawn(async move {
                let conn = server.accept().await.unwrap().await.unwrap();
                // 和 `host::HostStreams::open` 一样：先把握手的第一条消息读出来，再在自己开的控制通道上回答
                let (router, router_task, init) = manual_respond(&conn).await.unwrap();
                let (mut inbox, registration) = router.register(SESSION_ID);
                let mut control = open_lane(&conn, SESSION_ID, SessionLane::Control)
                    .await
                    .unwrap();
                let answered = secure::respond(
                    &init,
                    &mut control,
                    first_stream(&mut inbox.control, STEP_TIMEOUT),
                    ResponderParams {
                        code: CODE,
                        gate: &*gate,
                    },
                )
                .await;
                let admission = answered.as_ref().ok().map(|(r, _)| r.admission);
                // 会话本身不跑（那是 `host::serve` 的事）。等控制端把这条连接放掉再收摊：
                // 提前丢掉 endpoint 会把连接一起关掉，控制端那边就看不到握手的结果了
                let _keep = (control, registration, router_task);
                conn.closed().await;
                (admission, server)
            })
        };
        let me = Identity::generate();
        let intro = intro();
        let auth = ManualAuth::Pairing {
            code: CODE,
            pairing: entered.to_string(),
        };
        let target = ManualTarget::parse(&format!("127.0.0.1:{port}")).unwrap();
        let result = tokio::time::timeout(
            Duration::from_secs(20),
            manual_connect(
                &target,
                ManualParams {
                    me: &me,
                    host_key: None,
                    auth: &auth,
                    intro: &intro,
                },
            ),
        )
        .await
        .expect("manual_connect 没在 20 秒内结束");
        let error = result.err().map(|e| format!("{e:?}"));
        let (admission, ..) = host.await.unwrap();
        (error, admission, gate.failures.load(Ordering::Relaxed))
    }

    /// 配对码对：端到端握手和经中转时一样走完，被控端认出这是刚配上的控制端
    #[tokio::test]
    async fn the_right_pairing_code_completes_the_handshake() {
        let (error, admission, failures) = handshake("123456", "123456").await;
        assert_eq!(error, None, "控制端应该连上");
        assert_eq!(admission, Some(Admission::Paired));
        assert_eq!(failures, 0, "配上了不算失败");
    }

    /// 配对码错：控制端拿到错误（界面能显示的那种），被控端记下一次失败（`ManualGate` 的退避靠它）
    #[tokio::test]
    async fn a_wrong_pairing_code_fails_and_counts_against_the_host() {
        let (error, admission, failures) = handshake("123456", "654321").await;
        assert!(error.is_some(), "配对码不对不能连上");
        assert_eq!(admission, None);
        assert_eq!(failures, 1, "被控端要记下这一次失败");
    }
}
