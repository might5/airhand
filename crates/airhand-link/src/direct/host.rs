//! 被控端的直连（见 [`super`] 的模块说明）。
//!
//! * [`DirectHub`]：被控端和服务器的一条连接上一个。在连中转的 endpoint 上接受控制端连过来的直连，按控制端证书的指纹
//!   交给那个会话（有会话在发候选地址时才接受：被控端不是一台随便能连的服务器）；`[direct].accept` 开着时也接
//!   没有会话在等的连接（手动地址直连，见 [`super::manual`]：那里把首帧读出来交给 `host` 的主循环起会话）。
//! * [`run`]：每个会话一个任务。会话开始之后发一轮候选地址（[`HostMsg::Direct`]，带着本端证书的指纹），等控制端回答
//!   （带着它的指纹）、打洞、等它连过来（它可能从好几个地址都连上了：用它开了流的那一条，见 [`chosen`]）；
//!   通了之后接到会话的 [`Paths`] 上，每 [`PROBE_EVERY`] 在两条路上各探测一次（`HostDatagram::Probe`），
//!   按 [`Selector`] 换路；断了过一会儿再来一轮。

use std::collections::HashMap;
use std::net::SocketAddr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use airhand_proto::SessionLane;
use airhand_proto::handshake::RoutePolicy;
use airhand_proto::session::{DirectOffer, HostDatagram, HostMsg, PathReport, PathState};
use anyhow::{Context, Result, anyhow};
use quinn::{Connection, Endpoint, RecvStream};
use tokio::sync::{Notify, OwnedSemaphorePermit, Semaphore, mpsc};
use tokio::task::JoinSet;
use tokio::time::Instant;
use tracing::{debug, info, warn};

use super::select::{PROBE_EVERY, Selector, Switch};
use super::tls::{self, Cert};
use super::{Punch, Via, candidates, manual, usable};
use crate::clock::now_us;
use crate::host::{Acks, Outbox, Request};
use crate::lanes::{Feed, accept_direct, open_lane};
use crate::paths::{DatagramSender, Paths};
use crate::tasks::OwnedTask;

/// 同时最多这么多条还没交给会话的直连（握手中、等控制端的回答到）
const MAX_ARRIVING: usize = 8;
/// 发了候选地址之后最多等控制端的回答这么久
const ANSWER_TIMEOUT: Duration = Duration::from_secs(10);
/// 收到控制端的回答之后最多等它连过来这么久；连过来的连接最多等它的回答这么久（回答和连接谁先到都可能）
const CONNECT_TIMEOUT: Duration = Duration::from_secs(8);
/// 直连断了之后过这么久再来一轮
const RETRY_AFTER_LOSS: Duration = Duration::from_secs(2);
/// 打不通（例如对称 NAT）：再试几次，间隔越来越长，之后这个会话不再试
const RETRY_AFTER_FAILURE: [Duration; 2] = [Duration::from_secs(10), Duration::from_secs(30)];

#[derive(Default)]
struct HubState {
    /// 正在发候选地址的会话有几个：只有这时才接受直连
    offering: usize,
    /// 控制端的证书指纹 → 等它连过来的会话
    expecting: HashMap<[u8; 32], mpsc::Sender<Connection>>,
}

/// 被控端和服务器的一条连接上的直连（见模块说明）
pub struct DirectHub {
    endpoint: Endpoint,
    punch: Punch,
    relay: Connection,
    cert: Cert,
    state: Mutex<HubState>,
    /// 有会话开始等控制端了
    expected: Notify,
    /// 允许手动地址直连（配置里的 `[direct].accept`）：没有会话在等的入站连接也接
    manual: ManualAccept,
}

/// 手动地址直连的入站（配置里的 `[direct].accept`，见 [`super::manual`]）。
///
/// 关着时和没有手动直连之前完全一样：一个入站连接都不接。开着时同一时间只接一条——没有服务器在中间
/// 撮合，来的是谁也不知道，接两条也不会有两个会话在等它们。
pub struct ManualAccept {
    /// 接不接：开关改了马上生效（`[direct].accept`，见 [`DirectHub::set_manual`]），不用重启被控端
    enabled: Arc<AtomicBool>,
    /// 名额：手动直连的会话结束才放（挂在 [`manual::Arrival`] 上，跟着会话走）
    permits: Arc<Semaphore>,
    /// 接到了（握手的第一条消息读出来了）交给谁：`host` 的主循环，由它起会话
    arrivals: mpsc::Sender<manual::Arrival>,
    /// 没认成功的连接退避、连错太多次锁一会儿
    gate: Arc<manual::ManualGate>,
}

impl ManualAccept {
    /// 收手动直连（`on` 是配置里现在的值，之后用 [`ManualAccept::set_enabled`] 改）
    pub fn new(
        arrivals: mpsc::Sender<manual::Arrival>,
        gate: Arc<manual::ManualGate>,
        on: bool,
    ) -> Self {
        Self {
            enabled: Arc::new(AtomicBool::new(on)),
            permits: Arc::new(Semaphore::new(1)),
            arrivals,
            gate,
        }
    }

    /// 不收（`[direct].accept` 关着，而且这个平台上没有这一项：Android 走中转）
    pub fn off() -> Self {
        // 收端已经丢掉：真有人发也只会失败（关着时一个连接都不会走到那一步）
        let (arrivals, _) = mpsc::channel(1);
        Self {
            enabled: Arc::new(AtomicBool::new(false)),
            permits: Arc::new(Semaphore::new(0)),
            arrivals,
            gate: Arc::new(manual::ManualGate::new()),
        }
    }

    /// 接不接手动直连：设置面板里一改就调这里，已经在监听的端口马上开始接（不用重启被控端）
    pub fn set_enabled(&self, on: bool) {
        self.enabled.store(on, Ordering::Relaxed);
    }

    /// 现在接不接
    pub fn enabled(&self) -> bool {
        self.enabled.load(Ordering::Relaxed)
    }
}

/// 交给每个会话的直连（[`crate::host::Incoming::direct`]）
#[derive(Clone)]
pub struct HostLink {
    pub hub: Arc<DirectHub>,
    /// 服务器看到的本机地址（`ServerMsg::Incoming::observed`）
    pub observed: SocketAddr,
}

/// 一个会话在发候选地址（[`DirectHub::offering`]），丢掉时不再算
struct Offering(Arc<DirectHub>);

impl Drop for Offering {
    fn drop(&mut self) {
        self.0.state.lock().unwrap().offering -= 1;
    }
}

/// 一个会话在等证书指纹是这个的控制端连过来（[`DirectHub::expect`]），丢掉时不再等
struct Expecting(Arc<DirectHub>, [u8; 32]);

impl Drop for Expecting {
    fn drop(&mut self) {
        self.0.state.lock().unwrap().expecting.remove(&self.1);
    }
}

impl DirectHub {
    /// 在被控端和服务器的连接上开始接受直连（`endpoint`、`punch`、`relay` 是 [`crate::net::Signal`] 里的）。
    /// `manual`：也让没人在等的连接进来（手动地址直连，见 [`super::manual`]）。返回的任务丢掉时停止
    pub fn start(
        endpoint: &Endpoint,
        punch: &Punch,
        relay: &Connection,
        manual: ManualAccept,
    ) -> Result<(Arc<Self>, OwnedTask<()>)> {
        let cert = Cert::generate()?;
        endpoint.set_server_config(Some(tls::server_config(&cert)?));
        let hub = Arc::new(Self {
            endpoint: endpoint.clone(),
            punch: punch.clone(),
            relay: relay.clone(),
            cert,
            state: Mutex::default(),
            expected: Notify::new(),
            manual,
        });
        let task = OwnedTask(tokio::spawn(hub.clone().accept()));
        Ok((hub, task))
    }

    /// 手动地址直连开着时，对方该填的地址（本机活动网卡的 IPv4 + 这个 endpoint 的端口）。
    ///
    /// 端口每次启动都可能不同（endpoint 是临时的），所以只能从 `local_addr` 现取；
    /// 关着 `[direct].accept` 时给空：开着端口也没人接，界面上不写出来免得让人白填
    pub fn manual_addrs(&self) -> Vec<SocketAddr> {
        if !self.manual.enabled() {
            return Vec::new();
        }
        let Ok(local) = self.endpoint.local_addr() else {
            return Vec::new();
        };
        super::interfaces::manual(local.port())
    }

    /// 改「允许按地址直连」（`[direct].accept`）：已经在监听的端口马上开始（或不再）接受没人在等的连接，
    /// 不用重启被控端、也不用断线重连；正在进行的会话不受影响
    pub fn set_manual(&self, on: bool) {
        self.manual.set_enabled(on);
    }

    /// 现在接不接手动地址直连
    pub fn manual_enabled(&self) -> bool {
        self.manual.enabled()
    }

    fn offering(self: &Arc<Self>) -> Offering {
        self.state.lock().unwrap().offering += 1;
        Offering(self.clone())
    }

    fn expect(self: &Arc<Self>, controller: [u8; 32]) -> (mpsc::Receiver<Connection>, Expecting) {
        let (tx, rx) = mpsc::channel(1);
        self.state.lock().unwrap().expecting.insert(controller, tx);
        self.expected.notify_waiters();
        (rx, Expecting(self.clone(), controller))
    }

    async fn accept(self: Arc<Self>) {
        let arriving = Arc::new(Semaphore::new(MAX_ARRIVING));
        while let Some(incoming) = self.endpoint.accept().await {
            let wanted = self.state.lock().unwrap().offering > 0;
            // 手动地址直连来的连接：没有会话在等它，`[direct].accept` 开着才接，同一时间只接一条
            // （关着的时候连名额都不占：不然这里会把没人等的连接当成手动直连接进来）
            let manual = if self.manual.enabled() {
                self.manual.permits.clone().try_acquire_owned().ok()
            } else {
                None
            };
            let busy = self.manual.enabled() && manual.is_none();
            let is_manual = manual.is_some();
            let permit = arriving.clone().try_acquire_owned();
            let (true, Ok(permit)) = (wanted || is_manual, permit) else {
                if busy {
                    // 已经有一条手动直连在进行：拒掉新的，并且算一次没成功（反复连的话会被节流一会儿）
                    self.manual.gate.fail();
                    debug!(
                        from = %incoming.remote_address(),
                        "a manual direct connection is already in progress"
                    );
                }
                incoming.refuse();
                continue;
            };
            let hub = self.clone();
            tokio::spawn(async move {
                let _permit = permit;
                let from = incoming.remote_address();
                match tokio::time::timeout(CONNECT_TIMEOUT, hub.arrive(incoming, manual)).await {
                    Ok(Ok(())) => {}
                    Ok(Err(e)) if is_manual => {
                        debug!(%from, "a manual direct connection failed: {e:#}");
                    }
                    Ok(Err(e)) => debug!(%from, "refused a direct connection: {e:#}"),
                    Err(_) => debug!(%from, "a direct connection isn't expected by any session"),
                }
            });
        }
    }

    /// 控制端连过来：握手，按它证书的指纹交给在等它的会话（会话可能还没收到它的回答：等一会儿）。
    /// `manual`：手动地址直连（[`super::manual`]）来的连接占的名额：没有会话在等，认出来之后交给 `host` 的主循环
    async fn arrive(
        &self,
        incoming: quinn::Incoming,
        manual: Option<OwnedSemaphorePermit>,
    ) -> Result<()> {
        let conn = incoming.accept()?.await?;
        let fp = tls::peer_fingerprint(&conn).context("no client certificate")?;
        if let Some(permit) = manual {
            return self.arrive_manual(conn, permit).await;
        }
        loop {
            let expected = self.expected.notified();
            let to = self.state.lock().unwrap().expecting.get(&fp).cloned();
            if let Some(to) = to {
                return to.send(conn).await.ok().context("the session ended");
            }
            expected.await;
        }
    }

    /// 手动地址直连进来的一条连接：把握手的第一条消息读出来，交给 `host` 的主循环起会话。
    ///
    /// 认不认它由会话里的端到端握手决定（认证不在这一层，这里只有 TLS 的通道）：所以这里只做
    /// "读第一帧 + 限流"，剩下的和经中转来的会话走同一条路（见 [`crate::host::Incoming`]）。
    async fn arrive_manual(&self, conn: Connection, permit: OwnedSemaphorePermit) -> Result<()> {
        let from = conn.remote_address();
        self.manual.gate.begin().map_err(anyhow::Error::new)?;
        let (router, router_task, init) =
            manual::manual_respond(&conn).await.map_err(anyhow::Error::new)?;
        info!(ip = %from, "a manual direct connection is ready: starting a session");
        let arrival = manual::Arrival {
            conn,
            router,
            router_task,
            init,
            peer_ip: from,
            permit,
        };
        self.manual
            .arrivals
            .send(arrival)
            .await
            .map_err(|_| anyhow!("the host isn't taking manual direct connections"))?;
        // 会话交给主循环了：退避从头算（之后被控制端拒绝是会话自己的事，见 `host::session`）
        self.manual.gate.ok();
        Ok(())
    }
}

/// 会话的直连任务要的东西（[`crate::host::HostStreams`] 给）
pub(crate) struct Session {
    pub policy: RoutePolicy,
    pub link: HostLink,
    pub session_id: u64,
    /// 会话的两条路：直连通了接上去、断了拿下来，画面、声音走哪条由这里决定
    pub paths: Paths,
    /// 发探测（控制数据报，每条路各一个）
    pub datagrams: DatagramSender,
    /// 弹回来的探测：从哪条路来、发出的时刻（`ControllerDatagram::Echo`，读任务转过来的）
    pub echoes: mpsc::Receiver<(Via, u64)>,
    /// 直连上来的流、数据报交给会话
    pub feed: Feed,
    /// 发 [`HostMsg::Direct`]
    pub out: Outbox,
    /// 控制端的回答（[`airhand_proto::session::ControllerMsg::Direct`]，读任务转过来的）
    pub answers: mpsc::Receiver<DirectOffer>,
    /// 画面的确认交给谁（平台的，会话开始时才有）：换路时告诉它
    pub acks: Arc<OnceLock<Arc<dyn Acks>>>,
    /// 直连断了要一个关键帧：交给会话
    pub keyframe: mpsc::WeakSender<Request>,
    /// 会话开始了（发了 Hello）才开始：之前不把本机的地址告诉控制端
    pub started: Arc<Notify>,
}

/// 会话的直连任务（见模块说明）。会话结束时被丢掉
pub(crate) async fn run(mut s: Session) {
    s.started.notified().await;
    let mut round = 0;
    let mut failures = 0;
    loop {
        round += 1;
        let hub = s.link.hub.clone();
        let (ours, families) = candidates(
            &hub.endpoint,
            &hub.punch,
            &hub.relay,
            s.link.observed,
            round,
        )
        .await;
        debug!(
            session_id = s.session_id,
            round,
            ?ours,
            "offering a direct path"
        );
        // 先开始接受再发：控制端一收到就会连过来
        let offering = hub.offering();
        let token = rand::random();
        let offer = DirectOffer {
            round,
            addrs: ours,
            cert: hub.cert.fingerprint,
            punch: Some(token),
            observed: Some(families),
        };
        if s.out.send(&HostMsg::Direct(offer)).is_err() {
            return;
        }
        let conn = establish(&mut s, round, token).await;
        drop(offering);
        let used = match conn {
            Ok((conn, first)) => {
                info!(
                    session_id = s.session_id,
                    peer = %conn.remote_address(),
                    "direct connection established, media path not yet selected"
                );
                serve(&mut s, round, conn, first).await
            }
            Err(state) => {
                info!(
                    session_id = s.session_id,
                    round,
                    ?state,
                    "direct path attempt failed"
                );
                let _ = s.out.send(&HostMsg::PathReport(PathReport {
                    round,
                    state,
                    relay_us: None,
                    direct_us: None,
                }));
                false
            }
        };
        if used {
            failures = 0;
            tokio::time::sleep(RETRY_AFTER_LOSS).await;
            continue;
        }
        // 没连上，或者连上了却用不了：都算没打通，间隔越来越长（不能每轮都当成"通过又断了"，那样会一直重来）
        let Some(wait) = RETRY_AFTER_FAILURE.get(failures) else {
            info!(
                session_id = s.session_id,
                "no direct path, staying on the relay"
            );
            return;
        };
        failures += 1;
        debug!(
            session_id = s.session_id,
            round, "no direct path this round"
        );
        tokio::time::sleep(*wait).await;
    }
}

/// 等控制端回答这一轮、打洞、等它连过来。返回它用的那条连接和它在上面开的第一条流（见 [`chosen`]）
async fn establish(
    s: &mut Session,
    round: u32,
    token: [u8; 16],
) -> Result<(Connection, RecvStream), PathState> {
    let answer = tokio::time::timeout(ANSWER_TIMEOUT, async {
        loop {
            let a = s.answers.recv().await?;
            if a.round == round {
                return Some(a);
            }
        }
    })
    .await
    .ok()
    .flatten()
    .ok_or(PathState::NoAnswer)?;
    let hub = s.link.hub.clone();
    let (mut arrived, _expecting) = hub.expect(answer.cert);
    let addrs = usable(&answer.addrs, &hub.endpoint);
    if addrs.is_empty() {
        return Err(PathState::Unavailable);
    }
    debug!(session_id = s.session_id, ?addrs, "punching");
    let mut listening = hub.punch.listen_with(token, &addrs);
    let mut shots = hub.punch.shots(&addrs, answer.punch);
    let pick = chosen(&mut arrived);
    tokio::pin!(pick);
    let result = tokio::time::timeout(CONNECT_TIMEOUT, async {
        loop {
            tokio::select! {
                addr = shots.next(&mut listening.learned) => debug!(%addr, "punching the observed controller port"),
                c = &mut pick => return c,
            }
        }
    })
    .await
    .ok()
    .flatten();
    result.ok_or_else(|| {
        if listening.heard() {
            PathState::HandshakeFailed
        } else {
            PathState::PunchFailed
        }
    })
}

/// 控制端连过来的直连里它用的那一条，和它在上面开的第一条流。
///
/// 它往本端的每个地址都发起连接，好几个地址通到这里时（同一台电脑的不同地址、局域网的 IPv4 和 IPv6……）会连上好几条。
/// 它用它那边先连上的那条，马上在上面开控制通道，其余的关掉；这边要是也拿先连上的那条，两边的"先"不一定是同一条：
/// 这边用着它已经关掉的那条，它用着这边不要的那条，直连通了却用不上。所以这边等的是第一条开了流的连接。
/// 其余的连接随之丢掉（关掉）。`arrived` 没有连接要来了时返回 `None`
async fn chosen(arrived: &mut mpsc::Receiver<Connection>) -> Option<(Connection, RecvStream)> {
    let mut opened = JoinSet::new();
    loop {
        tokio::select! {
            Some(conn) = arrived.recv() => {
                opened.spawn(async move {
                    let first = conn.accept_uni().await;
                    (conn, first)
                });
            }
            // 只匹配 `Some(_)`：没被选中、被关掉的连接不能让这个分支在这一轮 select 里停用（见 lanes 的 Router::run）
            Some(r) = opened.join_next() => {
                if let Ok((conn, Ok(first))) = r {
                    return Some((conn, first));
                }
            }
            else => return None,
        }
    }
}

/// 直连通着的时候：两条路上探测，按 [`Selector`] 换路，直到直连断了。`first`：控制端在它上面开的第一条流。
/// 本端的通道开不了（直连没用上）时返回 false
async fn serve(s: &mut Session, round: u32, conn: Connection, first: RecvStream) -> bool {
    let mut tasks = JoinSet::new();
    tasks.spawn(accept_direct(
        conn.clone(),
        s.session_id,
        s.feed.clone(),
        Some(first),
    ));
    match open_lane(&conn, s.session_id, SessionLane::Control).await {
        Ok(send) => {
            tasks.spawn(s.paths.attach(conn.clone(), send));
        }
        Err(e) => {
            warn!(
                session_id = s.session_id,
                "can't open the direct lanes: {e:#}"
            );
            conn.close(0u32.into(), b"lanes");
            return false;
        }
    }
    let mut sel = Selector::new(s.policy);
    let connected = Instant::now();
    let mut last_report: Option<(PathReport, Instant)> = None;
    // 往这条直连上写画面失败了（之前报告的都是别的直连的）
    let mut broken = s.paths.broken();
    let mut tick = tokio::time::interval(PROBE_EVERY);
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    loop {
        let switch = tokio::select! {
            _ = tick.tick() => {
                // 两条路上各发一个探测，控制端从同一条路弹回来
                let probe = HostDatagram::Probe { t: now_us() };
                s.datagrams.send_on(Via::Relay, &probe);
                s.datagrams.send_on(Via::Direct, &probe);
                sel.decide(Instant::now())
            }
            e = s.echoes.recv() => {
                let Some((via, t)) = e else { break };
                let rtt = now_us().saturating_sub(t) as f64 / 1000.0;
                sel.sample(via, rtt, Instant::now());
                continue;
            }
            r = broken.changed() => {
                if r.is_err() {
                    break;
                }
                Some(sel.broken(Instant::now()))
            }
            e = conn.closed() => {
                info!(session_id = s.session_id, "direct path closed: {e}");
                break;
            }
        };
        if let Some(sw) = switch {
            info!(
                session_id = s.session_id,
                to = ?sw.to,
                lost = sw.lost,
                relay_ms = ?sel.rtt(Via::Relay),
                direct_ms = ?sel.rtt(Via::Direct),
                "video and audio switch paths"
            );
            apply(s, sw);
        }
        let now = Instant::now();
        let mut report = sel.report(round, now);
        if report.state == PathState::Measuring
            && now.duration_since(connected) >= Duration::from_secs(3)
        {
            report.state = PathState::Standby;
        }
        if last_report.is_none_or(|(old, sent)| {
            old.state != report.state
                || (old != report && now.duration_since(sent) >= Duration::from_secs(2))
        }) {
            if last_report.is_none_or(|(old, _)| old.state != report.state) {
                info!(session_id = s.session_id, ?report, "direct path status");
            }
            let _ = s.out.send(&HostMsg::PathReport(report));
            last_report = Some((report, now));
        }
    }
    if sel.media() == Via::Direct {
        apply(
            s,
            Switch {
                to: Via::Relay,
                lost: true,
            },
        );
    }
    s.paths.detach();
    conn.close(0u32.into(), b"closed");
    true
}

/// 换路：画面、声音的写任务下一帧走新的路，告诉平台的码率控制（新的路时延不一样；断了的话在途的帧不会确认了），
/// 断了的话要一个关键帧（接收端不再等断在直连上的帧）
fn apply(s: &Session, sw: Switch) {
    s.paths.set_media(sw.to);
    if let Some(acks) = s.acks.get() {
        acks.path_changed(sw.lost);
    }
    if sw.lost
        && let Some(tx) = s.keyframe.upgrade()
    {
        let _ = tx.try_send(Request::Keyframe(None));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::quic_pair;

    /// 控制端从两个地址都连上了：先到这边的那条它没选（还没来得及关），它在后到的那条上开了控制通道。
    /// 这边要用后那条，而不是先连上的那条（那样两边用的不是同一条，直连通了却用不上）
    #[tokio::test]
    async fn the_host_uses_the_connection_the_controller_chose() {
        let (_ignored, first) = quic_pair().await;
        let (picked, second) = quic_pair().await;
        let want = second.stable_id();
        let (tx, mut arrived) = mpsc::channel(1);
        tokio::spawn(async move {
            tx.send(first).await.unwrap();
            tx.send(second).await.unwrap();
        });
        let controller = async {
            tokio::time::sleep(Duration::from_millis(50)).await;
            let mut lane = picked.open_uni().await.unwrap();
            lane.write_all(b"lane").await.unwrap();
            lane
        };
        let (got, _lane) = tokio::join!(
            tokio::time::timeout(Duration::from_secs(5), chosen(&mut arrived)),
            controller
        );
        let (conn, mut stream) = got.unwrap().unwrap();
        assert_eq!(conn.stable_id(), want);
        let mut b = [0u8; 4];
        stream.read_exact(&mut b).await.unwrap();
        assert_eq!(&b, b"lane");
    }

    /// 一条连接也没来、也不会再来了：不等
    #[tokio::test]
    async fn no_connection_no_choice() {
        let (tx, mut arrived) = mpsc::channel::<Connection>(1);
        drop(tx);
        assert!(chosen(&mut arrived).await.is_none());
    }
}
