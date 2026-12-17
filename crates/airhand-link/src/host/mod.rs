//! 被控端：与服务器的连接（注册、取回控制码、断开所有控制端、更换控制码），以及每个会话。
//!
//! 桌面版（`client/src-tauri/src/host/`）和 Android（`android/native/src/host/`）共用这里，协议层的事只有这一份；
//! 采集、编码、注入输入这些各平台不同的事情由它们实现 [`Platform`]：
//!
//! * [`run`]：一直连着服务器（掉线自动重连，取回原来的控制码），每来一个控制端就调用 `session` 开始一个会话；
//!   发生了什么通过 [`HostEvents`] 告诉外面（托盘、Android 的界面）；
//! * [`serve`]（[`session`]）：一个会话从端到端握手到结束：失联检测、踢人时发 Bye、画质设置的校验，
//!   控制端的请求换成 [`Request`] 交给 [`Platform`]；
//! * [`HostStreams`]：会话的链路（写任务在 `write`）。先回答端到端握手（[`crate::secure::respond`]，控制端的第一条消息在
//!   [`Incoming::init`] 里）：让不让这个控制端进来由平台给的 [`Gate`] 决定（配对过的、输对配对码的），
//!   发出决定就开始，控制端确认了才显示它（重放的握手消息走不到这一步）。
//!   配对码、配对过的控制端、未成功尝试的预算在 [`pairing`]（桌面版和 Android 共用，保存在哪里由平台决定）。
//!   过时的输入在读任务里就换成了"释放所有按键"（见 [`InputClock`]）；
//!   Ping（控制数据报）在读任务里回 Pong，画面确认在读任务里交给平台的 [`Acks`]，控制端麦克风的声音交给平台的
//!   [`MicSink`]，都不等会话的主循环；
//! * [`Outbox`]（[`queue`]）：发给控制端的消息。按消息挑通道（大的走大块通道），只关心最新值的状态
//!   （显示器列表、光标可见性）只留最新的一个、排在前面；
//! * [`CursorCache`]：控制端缓存了哪些光标形状；
//! * 每条服务器连接一个 [`Router`]（控制端的通道、数据报按会话 ID 交给会话）和一个 [`DirectHub`]
//!   （接受控制端连过来的直连），每个会话一个直连任务（在 [`HostStreams`] 里，见 [`crate::direct`]）。

mod clock;
mod cursor;
pub mod pairing;
pub mod queue;
pub mod session;
mod streams;
mod write;

use std::collections::HashMap;
use std::future::Future;
use std::sync::Arc;
use std::time::Duration;

use airhand_proto::MAX_SIGNAL_MSG;
use airhand_proto::Role;
use airhand_proto::session::ByeReason;
use airhand_proto::signal::{ClientMsg, Peer, Reclaim, ServerMsg};
use anyhow::{Result, anyhow, bail};
use quinn::Connection;
use tokio::sync::{mpsc, watch};
use tokio::task::JoinSet;
use tracing::{info, warn};

use crate::ServerState;
pub use crate::direct::{DirectHub, HostLink};
use crate::direct::{host::ManualAccept, manual};
pub use crate::lanes::Router;
use crate::net::{self, LinkConfig, Reconnect, Report};
use crate::tasks::OwnedTask;
use crate::wire::{read_msg, write_msg};

pub use crate::secure::{Admission, Gate};
pub use clock::InputClock;
pub use cursor::CursorCache;
pub use pairing::{Paired, Pairing, PairingState, PairingStore};
pub use queue::{Encoded, Outbox, SendError};
pub use session::{
    Acks, Flows, MicSink, PEER_TIMEOUT, Platform, Request, Senders, Start, UnlockRequest,
    resolve_view, serve,
};
pub use streams::{Admitted, ControllerReceiver, HostStreams, Writer};

/// 本机用户的命令（托盘菜单、Android 的界面、控制台的设置面板）
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HostCmd {
    /// 断开所有正在控制本机的控制端
    KickAll,
    /// 只断开这一个控制端（设置面板「被控行为」里逐个断开），别的控制端不受影响
    KickSession(u64),
    /// 断开所有控制端并更换控制码（旧控制码立即失效）
    NewCode,
}

impl HostCmd {
    /// 告诉被断开的控制端的原因
    pub fn reason(self) -> ByeReason {
        match self {
            // 只断开一个也是"本机用户断开了你"：对那个控制端来说，原因和断开所有没有区别
            HostCmd::KickAll | HostCmd::KickSession(_) => ByeReason::Kicked,
            HostCmd::NewCode => ByeReason::CodeChanged,
        }
    }
}

/// 被控端服务发生的事（桌面版写进托盘的状态，Android 变成给 Kotlin 的事件）
pub trait HostEvents: Send + Sync + 'static {
    /// 与服务器的连接状态（注册成功之后才算 `Connected`）
    fn server(&self, state: ServerState);
    /// 注册成功（每次连上服务器都会），或者服务器换了密钥（本机用户断开所有控制端之后）。
    /// `changed`：和带去的不一样（第一次注册、原来的控制码取不回来了、换了密钥），要保存下来，下次启动时带上
    fn registered(&self, code: Reclaim, changed: bool) -> impl Future<Output = ()> + Send;
    /// 放弃了控制码（更换控制码）：保存的控制码也要忘掉，之后重新注册
    fn released(&self) -> impl Future<Output = ()> + Send;
    /// 会话结束了
    fn ended(&self, session_id: u64);
    /// 与服务器的连接断了（所有会话随之结束）
    fn offline(&self);
    /// 「允许按地址直连」（`[direct].accept`）开着时本机的直连地址（`192.168.1.10:4433` 这样，对方照着填），
    /// 端口每次连上服务器都可能是新的，所以在每次连上时给一遍；关着、或者直连建不起来时是空的。
    /// 界面上「本机直连地址」就是它
    fn direct_addrs(&self, _addrs: Vec<std::net::SocketAddr>) {}
    /// 本机用户断开了所有控制端（包括更换控制码），会话正在结束
    fn kicked(&self, _cmd: HostCmd) {}
}

/// 有控制端要连进来（交给 `run` 的 `session`）
pub struct Incoming {
    pub conn: Connection,
    /// 这条服务器连接上的会话的通道、数据报从这里来
    pub router: Arc<Router>,
    pub session_id: u64,
    /// 控制端的端到端握手的第一条消息（`ServerMsg::Incoming::init`）
    pub init: Vec<u8>,
    /// 本机现在的控制码（配对时要用）
    pub code: u32,
    /// 服务器看到的控制端（名称是控制端自己报的，IP 是服务器看到的）
    pub peer: Peer,
    /// 本机用户断开所有控制端时收到原因：会话应发 Bye 然后结束
    pub kick: watch::Receiver<ByeReason>,
    /// 直连（见 [`crate::direct`]）：这条服务器连接上的 [`DirectHub`] 和服务器看到的本机地址；`None`：不建直连
    pub direct: Option<HostLink>,
    /// 一次粘贴经中转最多传多少（剪贴板里的文件，服务器在版本握手里说的，见 `airhand_proto::files`）：`None` 不限
    pub file_limit: Option<u64>,
}

/// 被控端服务：一直连着服务器，直到 future 被丢掉（丢掉时依次释放会话、QUIC 连接）。
///
/// * `keep`：让服务器一直为本机保留控制码（被控端会保存控制码，见 `airhand_proto::signal` 的"固定控制码"）；
/// * `reclaim`：上次保存的控制码，第一次连接就取回它；
/// * `manual`：让没人在等的手动地址直连进来（配置里的 `[direct].accept`，默认关，见 [`crate::direct::manual`]）：
///   开着时进来的连接在这里起会话，`session_id` 是 [`crate::direct::manual::SESSION_ID`]，`direct` 是 `None`
///   （它的中转路就是这条直连本身）；
/// * `session`：开始一个会话（[`serve`]）。
pub async fn run<E, S, F>(
    link: Arc<LinkConfig>,
    keep: bool,
    reclaim: Option<Reclaim>,
    events: Arc<E>,
    session: S,
    mut cmds: mpsc::UnboundedReceiver<HostCmd>,
    mut direct: watch::Receiver<bool>,
) where
    E: HostEvents,
    S: Fn(Incoming) -> F + Send + Sync + 'static,
    F: Future<Output = ()> + Send + 'static,
{
    let report: Report = {
        let e = events.clone();
        Arc::new(move |s| e.server(s))
    };
    let mut reconnect = Reconnect::new(report);
    let mut id = Identity {
        reclaim,
        rekey: false,
    };
    loop {
        reconnect.begin();
        let result = connect_once(
            &link,
            keep,
            &mut id,
            &*events,
            &session,
            &mut cmds,
            &mut direct,
        )
        .await;
        // 这条连接上的直连都跟着断了：本机直连地址也就没了（界面上不能再让人照着它填）
        events.direct_addrs(Vec::new());
        events.offline();
        reconnect.end("host", result).await;
    }
}

/// 被控端在服务器上是谁：取回控制码用的控制码和密钥，以及有没有还没换成的密钥
struct Identity {
    reclaim: Option<Reclaim>,
    /// 发了 [`ClientMsg::Rekey`] 还没收到 [`ServerMsg::Rekeyed`]（例如这时断线了）。下次注册时请服务器顺便换密钥
    /// （[`ClientMsg::Register::rekey`]）：服务器可能根本没收到 `Rekey`，或者收到之后还没记下来就重启了，
    /// 手里的旧密钥又成了有效的，被断开的控制端拿着旧凭证就能连回来
    rekey: bool,
}

/// 返回 `Ok(())` 表示需要立即重连（更换控制码），`Err` 表示掉线。
async fn connect_once<E, S, F>(
    link: &LinkConfig,
    keep: bool,
    id: &mut Identity,
    events: &E,
    session: &S,
    cmds: &mut mpsc::UnboundedReceiver<HostCmd>,
    direct_on: &mut watch::Receiver<bool>,
) -> Result<()>
where
    E: HostEvents,
    S: Fn(Incoming) -> F,
    F: Future<Output = ()> + Send + 'static,
{
    // 注册紧跟着版本握手发出去，不等服务器回答 Hello（省一个往返）
    let register = ClientMsg::Register {
        reclaim: id.reclaim,
        keep,
        rekey: id.rekey && id.reclaim.is_some(),
    };
    let mut sig = net::connect_signal(link, Role::Host, Some(&register)).await?;
    let reclaim = &mut id.reclaim;

    // 独立的读任务，保证 select 中的接收是取消安全的
    let (tx, mut rx) = mpsc::channel::<ServerMsg>(16);
    let mut recv = sig.recv;
    let _reader = OwnedTask(tokio::spawn(async move {
        let mut buf = Vec::new();
        while let Ok(Some(m)) = read_msg::<_, ServerMsg>(&mut recv, MAX_SIGNAL_MSG, &mut buf).await
        {
            if tx.send(m).await.is_err() {
                break;
            }
        }
    }));

    let first = tokio::time::timeout(Duration::from_secs(10), rx.recv())
        .await
        .map_err(|_| anyhow!("registration timed out"))?;
    let Some(first) = first else {
        // 例如这个网络短时间内申请了太多新的控制码：服务器关闭连接时写明了原因
        match tokio::time::timeout(Duration::from_secs(2), sig.conn.closed()).await {
            Ok(quinn::ConnectionError::ApplicationClosed(c)) => bail!(
                "the server refused to register: {}",
                String::from_utf8_lossy(&c.reason)
            ),
            Ok(e) => bail!("the server closed the connection before registering: {e}"),
            Err(_) => bail!("the server closed the control stream before registering"),
        }
    };
    let ServerMsg::Registered { code, secret } = first else {
        bail!("registration failed: {first:?}");
    };
    if reclaim.is_some_and(|r| r.code != code) {
        info!("the previous control code isn't available anymore, got a new one");
    }
    let got = Reclaim { code, secret };
    let changed = *reclaim != Some(got);
    if id.rekey {
        info!(
            code,
            "the server changed this host's secret while registering"
        );
    }
    // 带着 rekey 注册成功：要么换了密钥，要么拿到的是新的控制码，旧凭证都作废了
    id.rekey = false;
    *reclaim = Some(got);
    events.registered(got, changed).await;
    info!(code, "host connected to the server");
    events.server(ServerState::Connected);
    // 控制端的通道和数据报按会话交给会话；控制端连过来的直连（见 crate::direct），建不了就只走中转
    let (router, _router) = Router::start(&sig.conn);
    // 手动地址直连（`[direct].accept`）：进来的连接不按指纹找会话，而是从这里起一个新的
    let manual_gate = Arc::new(manual::ManualGate::new());
    let (manual_tx, mut manual_rx) = mpsc::channel::<manual::Arrival>(1);
    // 开关是热生效的：这里用配置里现在的值起，之后改了由下面的 select 改（见 `DirectHub::set_manual`）
    let accept = ManualAccept::new(manual_tx, manual_gate.clone(), *direct_on.borrow_and_update());
    let direct = DirectHub::start(&sig.endpoint, &sig.punch, &sig.conn, accept)
        .inspect_err(|e| warn!("direct paths are unavailable: {e:#}"))
        .ok();
    // 「允许按地址直连」开着时本机的直连地址（界面上要让人照着填）：端口是这次启动才有的，只能现在告诉外面。
    // 关着时是空的；重连也会重报一遍（端口下次不一定一样）
    events.direct_addrs(direct.as_ref().map(|(hub, _)| hub.manual_addrs()).unwrap_or_default());

    let mut sessions: JoinSet<u64> = JoinSet::new();
    // 每条会话一个发送端：本机用户断开某一个（`HostCmd::KickSession`）时只动它，
    // 断开所有（`KickAll` / `NewCode`）时挨个发一遍。会话结束时移除（见下面的 `join_next`）
    let mut kicks: HashMap<u64, watch::Sender<ByeReason>> = HashMap::new();
    // 换钥过程中再次踢人：先保存当前回答，再轮换一次，覆盖两次操作之间发出的凭证。
    let mut rekey_again = false;
    loop {
        tokio::select! {
            msg = rx.recv() => match msg {
                Some(ServerMsg::Incoming { session_id, peer, observed, init }) => {
                    info!(session_id, name = %peer.name, ip = %peer.ip, "controller wants to connect");
                    // 这条会话自己的断开通道（初始值和别人的一样，都不算"被断开"）
                    let (kick_tx, kick) = watch::channel(ByeReason::Kicked);
                    kicks.insert(session_id, kick_tx);
                    let run = session(Incoming {
                        conn: sig.conn.clone(),
                        router: router.clone(),
                        session_id,
                        init,
                        code,
                        peer,
                        kick,
                        direct: direct.as_ref().map(|(hub, _)| HostLink {
                            hub: hub.clone(),
                            observed,
                        }),
                        file_limit: sig.file_limit,
                    });
                    sessions.spawn(async move {
                        run.await;
                        session_id
                    });
                }
                // 服务器换了取回控制码的密钥（断开所有控制端之后，见 HostCmd::KickAll）：保存下来，下次取回用它
                Some(ServerMsg::Rekeyed { secret }) => {
                    let got = Reclaim { code, secret };
                    *reclaim = Some(got);
                    events.registered(got, true).await;
                    id.rekey = std::mem::take(&mut rekey_again);
                    if id.rekey {
                        write_msg(&mut sig.send, &ClientMsg::Rekey { secret }).await?;
                    }
                    info!(code, "the server changed this host's secret, old reconnect tokens are void");
                }
                Some(other) => warn!("ignoring server message: {other:?}"),
                None => match sig.conn.close_reason() {
                    Some(reason) => bail!(reason),
                    None => bail!("the server closed the control stream"),
                },
            },
            // 手动地址直连（`[direct].accept`）：没有服务器撮合，会话号用两端说好的那一个（见 `manual::SESSION_ID`）；
            // 认证和经中转来的会话一样在会话里做（`init` 就是握手的第一条消息）
            Some(a) = manual_rx.recv() => {
                let manual::Arrival { conn, router: arriving, router_task, init, peer_ip, permit } = a;
                let session_id = manual::SESSION_ID;
                info!(session_id, ip = %peer_ip, "a manual direct connection wants to connect");
                let (kick_tx, kick) = watch::channel(ByeReason::Kicked);
                kicks.insert(session_id, kick_tx);
                let run = session(Incoming {
                    conn,
                    router: arriving.clone(),
                    session_id,
                    init,
                    code,
                    peer: Peer { name: "按地址直连".into(), ip: peer_ip.ip() },
                    kick,
                    // 这条直连就是它自己的路：没有中转可回退，也就没有直连 hub 给它
                    direct: None,
                    // 经中转发文件要按服务器说的上限算（那一段走服务器的机器），这条连接上的文件
                    // 直接从控制端传过来，不经过服务器的机器：上限不适用，按不限算
                    file_limit: None,
                });
                sessions.spawn(async move {
                    // 会话结束才放这条连接占的名额（同一时间只接一条手动直连），也才停它的分发
                    let _keep = (arriving, router_task, permit);
                    run.await;
                    session_id
                });
            }
            // 「允许按地址直连」改了（设置面板里拨开关）：马上生效，不用重启被控端、也不用断线重连。
            // 地址列表跟着改：开着才有端口可填，关掉就清掉（免得让人照着填一个没人接的地址）
            Ok(()) = direct_on.changed() => {
                let on = *direct_on.borrow_and_update();
                info!(on, "manual direct connections {}", if on { "enabled" } else { "disabled" });
                if let Some((hub, _)) = direct.as_ref() {
                    hub.set_manual(on);
                    events.direct_addrs(hub.manual_addrs());
                }
            }
            Some(done) = sessions.join_next() => {
                if let Ok(id) = done {
                    // 这条已经不在了：之后再有断开它的命令就当没人可断
                    kicks.remove(&id);
                    events.ended(id);
                }
            }
            Some(cmd) = cmds.recv() => {
                info!(?cmd, "command from the local user");
                if cmd == HostCmd::KickAll {
                    // 先让服务器换密钥（之前发出的重连凭证随之作废），再让会话发 Bye：
                    // 被断开的控制端不能带着凭证马上连回来。更换控制码时旧码直接作废，不用换。
                    // 收到 Rekeyed 之前一直记着：断线了就在下次注册时换（见 Identity::rekey）
                    if id.rekey {
                        rekey_again = true;
                    } else {
                        id.rekey = true;
                        let saved = reclaim.expect("set when registered");
                        write_msg(&mut sig.send, &ClientMsg::Rekey { secret: saved.secret }).await?;
                    }
                }
                if let HostCmd::KickSession(session_id) = cmd {
                    // 只断开这一个：不换密钥，别的控制端照旧连着
                    match kicks.get(&session_id) {
                        Some(kick) => {
                            kick.send_replace(cmd.reason());
                        }
                        // 已经自己断开了（或者号码不对）：什么也不用做
                        None => warn!(session_id, "no such controller to disconnect"),
                    }
                } else {
                    events.kicked(cmd);
                    for kick in kicks.values() {
                        kick.send_replace(cmd.reason());
                    }
                }
                if cmd == HostCmd::NewCode {
                    // 给会话一点时间把 Bye 发出去，然后放弃旧控制码重新注册
                    let _ = tokio::time::timeout(Duration::from_millis(800), async {
                        while sessions.join_next().await.is_some() {}
                    })
                    .await;
                    // 解除服务器上的绑定，并忘掉保存的控制码（万一重新注册之前就退出了，下次启动也不会再用旧码）
                    let release = async {
                        write_msg(&mut sig.send, &ClientMsg::Release).await?;
                        // 服务器处理完 Release 才会读到控制流结束、断开连接
                        let _ = sig.send.finish();
                        sig.conn.closed().await;
                        anyhow::Ok(())
                    };
                    let _ = tokio::time::timeout(Duration::from_secs(2), release).await;
                    *reclaim = None;
                    events.released().await;
                    sig.conn.close(quinn::VarInt::from_u32(0), b"new code");
                    return Ok(());
                }
            }
            reason = sig.conn.closed() => bail!(reason),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 被断开的控制端收到的原因：断开一个和断开所有一样都是"本机用户踢了你"，
    /// 换控制码才说"码变了"（控制端据此提示重新输码，而不是重试）
    #[test]
    fn kick_commands_say_why() {
        assert_eq!(HostCmd::KickAll.reason(), ByeReason::Kicked);
        assert_eq!(HostCmd::KickSession(42).reason(), ByeReason::Kicked);
        assert_eq!(HostCmd::NewCode.reason(), ByeReason::CodeChanged);
    }
}
