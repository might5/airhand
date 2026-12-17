//! 虚拟显示器（Windows）：被控端的显示器关了电源也能远程控制；防窥模式。macOS 上补屏（合上盖子、
//! 没接显示器时，见 [`mac`]），防窥模式不用虚拟显示器（见 [`curtain`]），状态和 Windows 一样在这里管。
//!
//! # 显示器关了电源
//!
//! 很多显示器（尤其是 DP 接口的）关了电源，线上的热插拔信号也就断了，Windows 把它从桌面上移走。一个显示器都不剩时
//! 没有桌面可以采集，控制端看到的是"没有显示器"、"屏幕采集失败"。有会话、本机却没有显示器在桌面上时，这里启用一块
//! 虚拟显示器补上（"补屏"）；显示器回来了就停用它。会话开始时没有显示器的话，会话等它出来再开始
//! （见 `host::session`）。
//!
//! # 防窥模式
//!
//! 控制端打开防窥模式时（见 `airhand_proto::session` 的"防窥模式"），启用虚拟显示器，只留它在桌面上、撤下本机所有的
//! 显示器（显示器没有信号，什么也看不到：开始菜单、UAC 确认框、锁屏、鼠标指针都在虚拟显示器上），挡住本机的键盘
//! 鼠标（[`block`]）。控制端看到、操作的是虚拟显示器。macOS 上控制端看到、操作的还是本机的显示器，本机的显示器
//! 调黑、盖上采集时去掉的黑窗口，挡住本机的键盘鼠标（见 [`curtain`]）。
//!
//! * 整台被控端一份：哪个控制端打开的都一样，哪一个都能关；
//! * 打开它的控制端都走了：接着开着，远程控制结束了才关掉（[`release_privacy`]，见 `host::ending`）——
//!   控制端断开了马上关（一个会话都不剩的话先锁屏），断线了等它重连一会儿（重连时在介绍里带着它，接着开着，
//!   本机屏幕不会在重连的间隙里露出来）。控制端断线之后本机有人按键、点鼠标（或者按了之后不久控制端
//!   断线了：手机上划掉了应用）就不等它重连，马上锁屏、关掉防窥（[`block`]、[`curtain`] 告诉 `host::ending`）。
//!   本机的人想结束还连着的控制端开的防窥：断开网络，过一会儿会话断了，再按一下键（锁着屏）；或者重启电脑；
//! * 关掉时停用虚拟显示器，按 Windows 记着的设置恢复本机的显示器（改设置时从不存进 Windows 的显示设置数据库，
//!   见 [`topology`]）。进程意外退出、断电重启之后，下次启动时恢复（[`recover`]）。macOS 上进程退出时系统自己
//!   恢复（gamma 表、窗口、事件监听都是这个进程的）；
//! * 被控端的 `config.toml` 里 `privacy_mode = false` 时不允许（[`PrivacyState::NotAllowed`]）。
//!
//! # 驱动
//!
//! 用的是 MttVDD（Virtual Display Driver），随安装包带着，为所有用户安装时问用户要不要装（见 [`device`]）。
//! 没装、或者 Airhand 不是为所有用户安装的（没有权限启用、停用设备）时都用不了：补屏不做，防窥是
//! [`PrivacyState::Unavailable`]。macOS 用系统自带的（私有的）`CGVirtualDisplay`，不用装什么；macOS 的防窥
//! 要"辅助功能"权限（挡住本机的键盘鼠标），没有时是 [`PrivacyState::Unavailable`]。Linux 没有防窥（不发防窥的
//! 状态，控制端不显示这个开关）。
//!
//! 别的地方用的是 [`join`] 得到的 [`Lease`]：每个会话一个，会话结束时丢掉。

#[cfg(windows)]
mod block;
#[cfg(target_os = "macos")]
mod curtain;
#[cfg(windows)]
pub(crate) mod device;
#[cfg(target_os = "macos")]
mod mac;
#[cfg(windows)]
mod manager;
#[cfg_attr(not(windows), allow(dead_code))]
mod plan;
#[cfg(windows)]
mod topology;

use std::collections::{HashMap, HashSet};
use std::sync::{Condvar, LazyLock, Mutex};
use std::time::{Duration, Instant};

use airhand_proto::session::PrivacyState;
use tokio::sync::watch;

/// 这个平台有防窥模式（告诉控制端它的状态，控制端才显示这个开关）
const HAS_PRIVACY: bool = cfg!(any(windows, target_os = "macos"));

/// 打开防窥的控制端都走了之后，防窥最多再开这么久。平时不到这么久就关了（[`release_privacy`]），这是兜底：
/// 万一没人叫它，本机的显示器也不会一直黑着、键盘鼠标一直不能用
const PRIVACY_HOLD_MAX: Duration = Duration::from_secs(90);
/// 最后一个会话结束之后，补屏的虚拟显示器再留这么久（等断线重连）
#[cfg(any(windows, target_os = "macos"))]
const SESSION_LINGER: Duration = Duration::from_secs(30);
/// 会话开始时没有显示器：最多等虚拟显示器这么久
pub const APPEAR_WAIT: Duration = Duration::from_secs(15);
/// 自适应分辨率：控制端报的尺寸要稳定这么久才照着建 / 重建（窗口拖动、旋转屏幕时尺寸一直在变，
/// 每变一次就重建一遍虚拟显示器的话桌面会一直闪）。
///
/// 一秒钟：控制端在两档之间来回微调（键盘弹出、状态栏伸缩、滚动条一收一放，像素级差几个点）时，
/// 800 ms 的窗口刚好每过一次就被打回重等，实际效果是"每秒真的热切一次"——每次热切都是一整套显示器
/// 重配置（WindowServer 要重提交、合成器和图层树全部重算，日志里一次能刷出十几条
/// `kCGSDisplayDisplaySystemStateChanged`），一天下来上千次，WebKit 的 GPU 进程正是这样被耗死的。
/// 稳一秒钟再动，来回抖的尺寸在这一秒里合到一起。
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
const SIZE_SETTLE: Duration = Duration::from_millis(1000);

/// 自适应分辨率的死区已经不要了：尺寸按像素严格比（差一个点也是真的换了桌面，按容差放过会显示不清晰）。
/// 抑制抖动只靠 [`SIZE_SETTLE`] 的稳定窗口 + [`SIZE_COOLDOWN`] 的冷却窗，不再放宽"算不算变了"的判据。
///
/// 真的热切过一次之后，这么久之内不再切：连续几次上报（用户拖完窗口又转屏、或者在两个档位间反复点）
/// 在这一段里合并成一次。显示器配置是同步的重活，切完立刻再切一次是最容易把 WindowServer 队列堵死的用法。
///
/// 一点五秒：稳定窗口只负责"等它停下来"，挡不住用户连着调几下，所以切完还得冷一小会儿；
/// 但十秒太长——控制端第一版按默认尺寸建的屏要换成真实视口、或者用户拖完窗口再微调一次，
/// 都得白等到冷却过期才跟手，看起来就是"尺寸卡住不动"。来回抖的那几次由 [`SIZE_SETTLE`] 的稳定窗口合并，
/// 冷却只兜"刚切完立刻又切"。手点「适配屏幕」的那一下不受它限制（见 [`Lease::want_size`]：
/// 手点直接改在用的尺寸，管理线程下一轮就照着切）。
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
const SIZE_COOLDOWN: Duration = Duration::from_millis(1500);
/// 会话刚连上、还没建屏时的等待上限：控制端连上就报视口尺寸（见 `client/src/lib/session.ts` 的
/// `VIEWPORT_FIRST_MS`），等它到了直接按它建屏，不要先按默认 1920×1080 建一块再撤掉重来
/// （见 [`wait_first_size`]）。超过这么久还没报（关着自适应的老控制端），照默认的建
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
const FIRST_SIZE_WAIT: Duration = Duration::from_millis(1200);
/// 自适应分辨率建出来的桌面：短边不小于这个、长边不大于 [`SIZE_MAX`]（控制端报来的尺寸照它等比收一下，
/// 免得建出一块系统放不下、或者小到没法用的屏）
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(super) const SIZE_MIN_SHORT: u32 = 720;
/// 长边上限：要装得下手机横屏的整屏像素（iPhone Air 横屏 2622 点宽、3x 上报就是 2622 像素，原来 2560 会
/// 被等比收下来、横屏桌面凭空小一号），再留一点余量给未来的大屏手机
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(super) const SIZE_MAX: u32 = 2880;

/// 一个显示模式：虚拟显示器用和本机主显示器一样的（控制端看到的画面大小不变）
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Mode {
    pub width: u32,
    pub height: u32,
    pub hz: u32,
}

impl Default for Mode {
    fn default() -> Self {
        Self {
            width: 1920,
            height: 1080,
            hz: 60,
        }
    }
}

/// 防窥模式现在怎么样（整台被控端一份，发给每个控制端：`HostMsg::Privacy`）
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Privacy {
    pub state: PrivacyState,
    pub detail: Option<String>,
}

struct Hub {
    wants: Mutex<Wanted>,
    /// 叫醒管理线程（[`Wanted::poked`]）、等它退出
    wake: Condvar,
    privacy: watch::Sender<Privacy>,
    /// 改过显示设置、启用停用过虚拟显示器就加一：会话据此马上重新列出显示器
    displays: watch::Sender<u64>,
}

#[derive(Default)]
struct Wanted {
    /// 有哪些会话
    sessions: HashSet<u64>,
    /// 打开了防窥的会话
    holders: HashSet<u64>,
    /// 打开防窥的会话都结束了：接着开着，直到 [`release_privacy`]（最多到这个时刻，见模块说明）
    linger: Option<Instant>,
    /// 最后一个会话结束的时刻
    idle_since: Option<Instant>,
    /// 被控端在运行、开着"不自动睡眠"（macOS）：没有会话也预备着虚拟显示器（见 `set_ready`）
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    ready: bool,
    /// 上次没能打开防窥的原因（再打开、关掉时清掉）
    failed: Option<String>,
    /// 防窥开着（Windows：只留着虚拟显示器；macOS：调黑了、盖上了，由管理线程设置）
    on: bool,
    /// 能用虚拟显示器（每个会话加入时重新看一次：可能刚装上驱动）
    usable: bool,
    /// macOS 能开防窥：有"辅助功能"权限（会话加入时、管理线程每一轮重新看）
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    curtain: bool,
    /// 有事了，管理线程马上看一眼
    poked: bool,
    /// 会话加入的先后（先加入的在前）：自适应分辨率的尺寸以第一个还连着的控制端为准（见 [`Sizes`]）
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    order: Vec<u64>,
    /// 每个会话报上来的视口尺寸（像素）和它本机屏幕的缩放比例（百分之一，见 [`Lease::want_size`]）
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    sizes: HashMap<u64, Size>,
    /// 在界面上开了自适应分辨率的会话（见 [`Lease::want_adaptive`]）：只有它们报的尺寸算数
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    adaptive: HashSet<u64>,
    /// 关着自适应分辨率、但手点过「适配屏幕」的会话（见 [`Lease::want_size`] 的 `once`）：
    /// 它们**那一次**报的尺寸也算数，之后的窗口变化不再跟着（用户关开关就是不想让窗口牵着远端走）
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    manual: HashSet<u64>,
    /// 自适应分辨率：正在等的尺寸和它是从什么时候起要的（稳定 [`SIZE_SETTLE`] 之后才建）
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    size_pending: Option<(Size, Instant)>,
    /// 自适应分辨率：已经在用的尺寸（`None`：照默认的 1080p 建）
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    size_applied: Option<Size>,
    /// 自适应分辨率：上一次**真的**热切了虚拟显示器的时刻（见 [`SIZE_COOLDOWN`]、[`mark_size_applied`]）
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    size_cool: Option<Instant>,
    /// 自适应分辨率：在用的这块尺寸是不是照控制端报的建的（`false`：默认的 1080p、或者照本机屏那种兜底尺寸）
    ///
    /// 只有"已经跟着控制端走过一次"之后才受 [`SIZE_COOLDOWN`] 管：新一波会话的第一版尺寸要是被上一波留下的
    /// 冷却挡住，用户看到的就是"刚连上不跟着窗口变，干等冷却过去才适配"
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    size_followed: bool,
    /// 这一波会话里建过屏了没有（建好后由管理线程置位，见 [`mark_built`]）：还没建的时候按控制端报的第一版尺寸
    /// 直接建，不等稳定；会话都走了再复位
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    built: bool,
    /// 这波会话是从什么时候起连上的（见 [`wait_first_size`]）：首建等控制端报尺寸的上限从这时算
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    first_since: Option<Instant>,
    /// 明确关掉"自适应分辨率"的会话（见 [`Lease::want_adaptive`]）：它们不会报尺寸，首建不用等它们
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    declined: HashSet<u64>,
    /// 管理线程在运行
    running: bool,
    /// 进程要退出了：管理线程恢复原样之后结束
    stopping: bool,
}

impl Wanted {
    fn privacy(&self, now: Instant) -> bool {
        !self.holders.is_empty() || self.linger.is_some_and(|t| now < t)
    }

    #[cfg(any(windows, target_os = "macos"))]
    fn sessions(&self, now: Instant) -> bool {
        !self.sessions.is_empty() || self.idle_since.is_some_and(|t| now < t + SESSION_LINGER)
    }

    /// 这台被控端现在能开防窥（不管设置允不允许）：Windows 要能用虚拟显示器，macOS 要有"辅助功能"权限
    fn privacy_possible(&self) -> bool {
        if cfg!(windows) {
            self.usable
        } else {
            cfg!(target_os = "macos") && self.curtain
        }
    }

    /// 自适应分辨率该照谁的尺寸建：第一个还连着的控制端报上来的那个（先连的还没报、或者没报得出来时，
    /// 看下一个）。开着自适应的会话、和关着开关但手点过「适配屏幕」的会话，报的尺寸都算。
    /// `None`：谁都没报过，照默认的 1920×1080 建
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    fn size_target(&self) -> Option<Size> {
        self.order
            .iter()
            .filter(|id| self.adaptive.contains(id) || self.manual.contains(id))
            .find_map(|id| self.sizes.get(id).copied())
    }

    fn poke(&mut self) {
        self.poked = true;
        HUB.wake.notify_all();
    }
}

static HUB: LazyLock<Hub> = LazyLock::new(|| Hub {
    wants: Mutex::default(),
    wake: Condvar::new(),
    privacy: watch::Sender::new(Privacy {
        state: PrivacyState::Unavailable,
        detail: None,
    }),
    displays: watch::Sender::new(0),
});

/// 被控端的设置允许防窥模式
fn allowed() -> bool {
    crate::config::settings().privacy_mode
}

/// 一块补屏的尺寸：像素宽、像素高、控制端本机屏幕的缩放比例（百分之一，见 [`Lease::want_size`]）
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
type Size = (u32, u32, u16);

/// 缩放比例按百分之一记：1 倍屏报 [`SCALE_ONE`]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
const SCALE_ONE: u16 = 100;

/// 控制端报来的视口尺寸收成能建的桌面尺寸：等比缩到长边不超过 [`SIZE_MAX`]、短边不小于 [`SIZE_MIN_SHORT`]，
/// 都是偶数（帧缓冲按像素算，奇数的模式系统不一定给）
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn fitted(w: u32, h: u32) -> Option<(u32, u32)> {
    if w < 16 || h < 16 {
        return None;
    }
    let long = w.max(h) as f64;
    let short = w.min(h) as f64;
    // 太大的收下来，太小的放大（控制端在小窗口里看时也建一块够大的桌面：窗口能放大，桌面不能）
    let k = if long > SIZE_MAX as f64 {
        SIZE_MAX as f64 / long
    } else if short < SIZE_MIN_SHORT as f64 {
        SIZE_MIN_SHORT as f64 / short
    } else {
        1.0
    };
    let even = |v: f64| ((v * k).round() as u32) & !1;
    let (w, h) = (even(w as f64).max(2), even(h as f64).max(2));
    Some((w, h))
}

/// 自适应分辨率现在该建多大的桌面（像素）；`None`：没有控制端开着自适应、或者它没报过，照默认的 1920×1080
///
/// 控制端报的尺寸要稳定 [`SIZE_SETTLE`] 才算数：拖动窗口时尺寸一直在变，等它停下来再重建。
/// 第一个连上来的控制端断开之后，尺寸自然轮到还在的下一个（[`Wanted::size_target`]）
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(super) fn wanted_size(now: Instant) -> Option<Size> {
    let mut w = HUB.wants.lock().unwrap();
    let target = w.size_target();
    // 已经是在用的那个（或者一直没人报得出）：不用等。按像素严格比，差一个点也是真的换了桌面
    if target == w.size_applied {
        w.size_pending = None;
        return w.size_applied;
    }
    // 刚真的切过一次：这一段里不再切，几次上报合并成一次（见 [`SIZE_COOLDOWN`]）。
    // 还没跟着控制端走过（`size_followed == false`）不算：那会儿在用尺寸是兜底的，第一版真尺寸得马上认，
    // 不然连上之后要干等冷却过去才适配
    if w.size_followed
        && w.size_cool
            .is_some_and(|t| now.duration_since(t) < SIZE_COOLDOWN)
    {
        w.size_pending = None;
        return w.size_applied;
    }
    // 这一波会话里还没建过屏：控制端报的第一版就是它的窗口尺寸，直接按它建。等稳定是为了拖动窗口时别一次次重建，
    // 而这时候桌面上还没有那块屏——等下去只会先建一块 1920×1080 再撤掉重来（就是连接时那一下多余建屏）
    if !w.built
        && let Some(t) = target
    {
        tracing::info!(
            w = t.0,
            h = t.1,
            scale = t.2,
            "the first build follows the controller's size"
        );
        w.size_applied = target;
        w.size_followed = true;
        w.size_pending = None;
        return w.size_applied;
    }
    match w.size_pending {
        // 要的还是同一个：稳定够久了就换过去
        Some((t, since)) if Some(t) == target => {
            if now.duration_since(since) >= SIZE_SETTLE {
                tracing::info!(
                    w = t.0,
                    h = t.1,
                    scale = t.2,
                    "the desktop follows the first controller's size"
                );
                w.size_applied = target;
                w.size_followed = true;
                w.size_pending = None;
            }
        }
        // 又变了（或者刚刚才要）：从现在重新等
        _ => w.size_pending = target.map(|t| (t, now)),
    }
    w.size_applied
}

/// 现在该不该先等控制端把它要的尺寸报上来再建屏（管理线程每轮问一次）
///
/// 刚连上的那一下最尴尬：会话已经在了、屏还没建，控制端的视口尺寸还在路上（它连上就报，见
/// `client/src/lib/session.ts` 的 `scheduleViewport`）。这时候照默认的 1920×1080 建，等尺寸到了再撤掉按目标尺寸
/// 重建——连接时多出来的那块中间屏就是这么来的（撤屏、建屏各一次，画面还得再等一次）。所以首建先等一小会儿
/// （最多 [`FIRST_SIZE_WAIT`]）：尺寸到了马上按它建，省掉那一次撤屏 + 建屏。
///
/// 不等的三种情况：这波会话已经建过屏了（往后尺寸变化照旧等稳定）、已经有控制端报了尺寸（那就是照它建）、
/// 控制端明确关掉了自适应分辨率（它不会报尺寸，等到超时也是白等，见 [`Lease::want_adaptive`]）
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(super) fn wait_first_size(now: Instant) -> bool {
    let w = HUB.wants.lock().unwrap();
    if w.built || w.size_target().is_some() {
        return false;
    }
    // 还有没表态的控制端：它可能马上就报
    let undecided = w.order.iter().any(|id| !w.declined.contains(id));
    undecided
        && w.first_since
            .is_some_and(|t| now.duration_since(t) < FIRST_SIZE_WAIT)
}

/// 管理线程建好屏了（见 [`wait_first_size`]）：往后不再为"首建"等尺寸，尺寸变化照旧等稳定
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(super) fn mark_built() {
    let mut w = HUB.wants.lock().unwrap();
    if w.built {
        return;
    }
    w.built = true;
    w.first_since = None;
}

/// 管理线程真的把虚拟显示器换过一次尺寸了（见 `mac.rs` 的 `set_shape`）：从现在起 [`SIZE_COOLDOWN`] 之内
/// 不再切，接连几次上报（拖完窗口又转屏、或者来回报两个档位）合并成一次显示器重配置。
///
/// 只有管理线程真的切成功才调：写在"决定切"的地方会把正常的一次换尺寸也一起吞掉。
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(super) fn mark_size_applied() {
    let now = Instant::now();
    let mut w = HUB.wants.lock().unwrap();
    w.size_cool = Some(now);
    w.size_pending = None;
}

/// 按现在想要的、管理线程报告的，更新发给控制端的状态
fn publish(w: &Wanted) {
    let now = Instant::now();
    let (state, detail) = if !w.privacy_possible() {
        (PrivacyState::Unavailable, None)
    } else if !allowed() {
        (PrivacyState::NotAllowed, None)
    } else if w.privacy(now) {
        (
            if w.on {
                PrivacyState::On
            } else {
                PrivacyState::Starting
            },
            None,
        )
    } else if let Some(d) = &w.failed {
        (PrivacyState::Failed, Some(d.clone()))
    } else {
        (PrivacyState::Off, None)
    };
    let p = Privacy { state, detail };
    HUB.privacy.send_if_modified(|old| {
        let changed = *old != p;
        *old = p;
        changed
    });
}

/// 防窥没能打开（由管理线程调用）：不再要它，告诉控制端为什么
#[cfg(any(windows, target_os = "macos"))]
fn fail(detail: String) {
    tracing::warn!("privacy mode failed: {detail}");
    let mut w = HUB.wants.lock().unwrap();
    w.holders.clear();
    w.linger = None;
    w.failed = Some(detail);
    publish(&w);
}

/// 一个会话对虚拟显示器的需要（见模块说明）。丢掉时离开
pub struct Lease {
    session_id: u64,
}

/// 会话开始：有会话就要有显示器可看（补屏）
pub fn join(session_id: u64) -> Lease {
    #[cfg(windows)]
    let usable = device::usable();
    #[cfg(target_os = "macos")]
    let usable = mac::usable();
    #[cfg(not(any(windows, target_os = "macos")))]
    let usable = false;
    #[cfg(target_os = "macos")]
    let privacy = curtain::usable();
    let mut w = HUB.wants.lock().unwrap();
    w.sessions.insert(session_id);
    // 自适应分辨率照第一个连上来的控制端建（见 [`wanted_size`]）：连上来的顺序就是这里的顺序
    w.order.push(session_id);
    w.sizes.remove(&session_id);
    w.declined.remove(&session_id);
    w.idle_since = None;
    // 新的一波会话（之前的都走了）：这一波还没建屏，首建等它报尺寸（见 [`wait_first_size`]）。
    // `size_applied` 留着：上一波用得着的尺寸比默认的 1080p 靠谱，真要等超时了照它建
    if w.sessions.len() == 1 {
        w.built = false;
        w.first_since = Some(Instant::now());
        w.size_pending = None;
        // 上一波留下的冷却也清掉：那时切的是上一波要的尺寸，这一波的第一版尺寸跟它没关系。
        // 留着的话（上一个控制端断开 30 秒内重连就是这个情形）新连上来的尺寸要等冷却过去才生效，
        // 用户看到的是"刚连上一直不跟着窗口走，冷却过去了才跳一下"
        w.size_cool = None;
        w.size_followed = false;
    }
    w.usable = usable;
    #[cfg(target_os = "macos")]
    {
        w.curtain = privacy;
    }
    #[cfg(windows)]
    if usable && !w.running {
        w.running = true;
        w.stopping = false;
        manager::spawn();
    }
    // 补屏、防窥都在 mac 的管理线程上
    #[cfg(target_os = "macos")]
    if (usable || privacy) && !w.running {
        w.running = true;
        w.stopping = false;
        mac::spawn();
    }
    publish(&w);
    w.poke();
    Lease { session_id }
}

impl Lease {
    /// 控制端打开 / 关闭防窥模式。不能用、不允许时什么也不做（状态里已经说了为什么）
    pub fn set_privacy(&self, on: bool) {
        let mut w = HUB.wants.lock().unwrap();
        if !w.privacy_possible() || !allowed() || !w.sessions.contains(&self.session_id) {
            return;
        }
        w.failed = None;
        w.linger = None;
        if on {
            w.holders.insert(self.session_id);
        } else {
            w.holders.clear();
        }
        tracing::info!(
            session_id = self.session_id,
            on,
            "the controller switched privacy mode"
        );
        publish(&w);
        w.poke();
    }

    /// 防窥模式的状态；这个平台没有防窥模式时为 `None`（不告诉控制端，它就不显示这个开关）
    pub fn privacy(&self) -> Option<Privacy> {
        HAS_PRIVACY.then(|| HUB.privacy.borrow().clone())
    }

    /// 防窥模式的状态变了
    pub fn privacy_changes(&self) -> watch::Receiver<Privacy> {
        HUB.privacy.subscribe()
    }

    /// 改过显示设置了（会话马上重新列出显示器）
    pub fn display_changes(&self) -> watch::Receiver<u64> {
        HUB.displays.subscribe()
    }

    /// 能补一块虚拟显示器（会话开始时没有显示器的话值得等它，见 [`APPEAR_WAIT`]）
    pub fn can_fill_in(&self) -> bool {
        HUB.wants.lock().unwrap().usable
    }

    /// 控制端报来它的视口尺寸（像素，见 `airhand_proto::session` 的 `ControllerMsg::Viewport`）：自适应分辨率开着时，
    /// 第一个还连着的控制端的尺寸就是补屏那块虚拟显示器的大小（见 [`wanted_size`]）。报 0 表示报不出可靠的尺寸，
    /// 当作没报
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    ///
    /// `once`：这一报是用户手点「适配屏幕」发出来的（见 `airhand_proto::session` 的 `ControllerMsg::Viewport`）。
    /// 自适应分辨率关着时它就只算这一次，马上按它建，不等 [`SIZE_SETTLE`]；开关开着时和普通的一报没区别
    pub fn want_size(&self, width: u32, height: u32, scale: Option<u16>, once: bool) {
        let mut w = HUB.wants.lock().unwrap();
        // 已经走了的会话：不算数（尺寸自然的轮到下一个）
        if !w.sessions.contains(&self.session_id) {
            return;
        }
        match fitted(width, height) {
            Some(size) => {
                let scale = scale.filter(|s| *s >= 1).unwrap_or(SCALE_ONE);
                tracing::info!(
                    session_id = self.session_id,
                    w = size.0,
                    h = size.1,
                    scale,
                    "the controller reported its viewport size"
                );
                w.sizes.insert(self.session_id, (size.0, size.1, scale));
                if once {
                    // 手点的那一下：这个会话算"手动适配过"，并且马上按它建（用户就在等这一下）
                    w.manual.insert(self.session_id);
                    w.size_pending = None;
                    w.size_applied = w.size_target();
                    w.size_followed = w.size_applied.is_some();
                }
            }
            None => {
                w.sizes.remove(&self.session_id);
                w.manual.remove(&self.session_id);
            }
        }
        w.poke();
    }

    /// 控制端打开 / 关掉自适应分辨率（`on`，见 `airhand_proto::session` 的 `ControllerMsg::Adaptive`）：
    /// 开着时它报的视口尺寸才决定补屏那块虚拟显示器的大小，关掉就回到默认的 1920×1080
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    pub fn want_adaptive(&self, on: bool) {
        let mut w = HUB.wants.lock().unwrap();
        if !w.sessions.contains(&self.session_id) {
            return;
        }
        let mut declined = false;
        let changed = if on {
            // 答应了"按我的尺寸建"：首建值得等它报（见 [`wait_first_size`]）
            w.declined.remove(&self.session_id);
            w.adaptive.insert(self.session_id)
        } else {
            // 关掉开关就是"别让远端跟着我走了"：连之前手点「适配屏幕」留下的那一次也一起清掉，回到默认尺寸。
            // 之后用户再点「适配屏幕」时按新的那一下重建（见 `want_size`）
            w.manual.remove(&self.session_id);
            // 它不会报尺寸了：首建别为它白等（见 [`wait_first_size`]）
            declined = w.declined.insert(self.session_id);
            w.adaptive.remove(&self.session_id)
        };
        if !changed {
            // 开关没变，但"这个控制端不会报尺寸"是新知道的：管理线程照着建屏，不用等那一段
            if declined {
                w.poke();
            }
            return;
        }
        tracing::info!(
            session_id = self.session_id,
            on,
            "the controller switched adaptive resolution"
        );
        // 换回默认尺寸、或者改按另一个控制端的尺寸：不用等稳定，马上按新的算
        w.size_pending = None;
        w.size_applied = w.size_target();
        w.size_followed = w.size_applied.is_some();
        w.poke();
    }
}

impl Drop for Lease {
    fn drop(&mut self) {
        let now = Instant::now();
        let mut w = HUB.wants.lock().unwrap();
        w.sessions.remove(&self.session_id);
        // 它报的尺寸也不算了：自适应分辨率接着照还在的第一个控制端（见 [`wanted_size`]）
        w.order.retain(|&id| id != self.session_id);
        w.sizes.remove(&self.session_id);
        w.adaptive.remove(&self.session_id);
        w.manual.remove(&self.session_id);
        w.declined.remove(&self.session_id);
        if w.holders.remove(&self.session_id) && w.holders.is_empty() {
            // 打开防窥的都走了：接着开着，远程控制结束了才关（先锁屏，或者给断线的重连的时间，见 host::ending）
            w.linger = Some(now + PRIVACY_HOLD_MAX);
        }
        if w.sessions.is_empty() {
            w.idle_since = Some(now);
            // 下一波会话重新算"还没建屏"（见 [`wait_first_size`]）：重连之后同样直接按新尺寸建
            w.built = false;
            w.first_since = None;
        }
        publish(&w);
        w.poke();
    }
}

/// 远程控制结束了（或者打开防窥的控制端走了、不会回来了，见 `host::ending`）：打开防窥的会话都不在的话，
/// 防窥马上关掉。还有会话开着它（例如断线的控制端带着它重连上了）时什么也不做
pub fn release_privacy() {
    let mut w = HUB.wants.lock().unwrap();
    if !w.holders.is_empty() || w.linger.is_none() {
        return;
    }
    w.linger = None;
    tracing::info!("privacy mode ends with the remote control");
    publish(&w);
    w.poke();
}

/// 被控端在运行、开着"不自动睡眠"（macOS，见 `power`）：合盖时把管理线程留着（电源断言照旧，合盖也不睡）。
///
/// 不再顺手预备一块镜像的虚拟显示器：补屏改成按需建（有会话才建，见 [`mac`] 的"有会话才建屏"），苹果自己的屏幕共享
/// （`com.apple.screensharing.agent`）也是这么做的。受控实验证明这个来回不会让系统的投递进程出问题：基线屏出帧 181，
/// 断开后屏消失，重连建新屏出帧 189，`replayd` 报错 0 次。`ready` 还留着给管理线程的退出条件用
#[cfg(target_os = "macos")]
pub fn set_ready(on: bool) {
    let mut w = HUB.wants.lock().unwrap();
    if w.ready == on {
        return;
    }
    w.ready = on;
    if on && !w.running && crate::host::macos::lid_state().is_some() && mac::usable() {
        w.running = true;
        w.stopping = false;
        mac::spawn();
    }
    w.poke();
}

/// 改补屏那块虚拟显示器的刷新率（macOS）：控制端选的帧率就是这块屏的刷新率（只有 60 / 90 / 120 三档）。
/// 调用点在 `host/pipeline.rs`：管线起来时先报一次（屏还没建的话建屏就按这一档），之后设置变化时再报；
/// `fps` 没变时什么都不做（用户在 系统设置 → 显示器 里自己挑的那一档不被覆盖）
pub fn set_quality(fps: u8) {
    #[cfg(target_os = "macos")]
    mac::set_quality(fps);
    #[cfg(not(target_os = "macos"))]
    let _ = fps;
}

/// 本进程补屏的虚拟显示器的像素大小（macOS，见 [`mac`]）；`id` 不是它时为 `None`
#[cfg(target_os = "macos")]
pub fn pixels(id: u32) -> Option<(u32, u32)> {
    mac::pixels(id)
}

/// 补屏的虚拟显示器的模式变过就加一（macOS，见 [`mac`]）：在这之前打开的、采集它的流要重新打开
#[cfg(target_os = "macos")]
pub fn mode_generation() -> u64 {
    mac::mode_generation()
}

/// 撤掉补屏的虚拟显示器、马上重建一块（macOS，见 [`mac::rebuild`]）。系统对这块屏不再投帧（采集流静默失效）时，
/// 重开采集流没用，只有换一块屏系统才重新出画面
#[cfg(target_os = "macos")]
pub fn rebuild() {
    mac::rebuild();
}

/// macOS：被控端起来看、换补屏的虚拟显示器的模式的子进程（本进程做不了，见 [`mac`]）。不是它的命令行时为 `None`，
/// 否则是退出码
#[cfg(target_os = "macos")]
pub fn cli() -> Option<i32> {
    mac::cli()
}

/// 防窥模式盖在本机显示器上的黑窗口（macOS，窗口编号，见 [`curtain`]）：采集时去掉它们
#[cfg(target_os = "macos")]
pub fn cover_windows() -> Vec<u32> {
    curtain::cover_windows()
}

/// 黑窗口变了就加一（macOS）：在这之前打开的采集要重新打开
#[cfg(target_os = "macos")]
pub fn cover_generation() -> u64 {
    curtain::cover_generation()
}

/// 补屏的虚拟显示器在桌面上的名字（和 `DisplayInfo::name` 一样，例如 `DISPLAY19`）；没在补屏（没有它、开着防窥）时
/// 为 `None`。本机的显示器回到桌面上之后它马上就要停用：会话不再跟着它（见 `host::session`）。要查显示设置，
/// 放在不挡异步任务的线程上调用
pub fn filling_in() -> Option<String> {
    #[cfg(windows)]
    {
        if HUB.wants.lock().unwrap().privacy(Instant::now()) {
            return None;
        }
        topology::virtual_name()
    }
    #[cfg(not(windows))]
    {
        None
    }
}

/// 进程启动时（还没有会话）、卸载时：上次意外退出没恢复的恢复掉（见模块说明）
pub fn recover() {
    #[cfg(windows)]
    if device::usable() {
        manager::recover();
    }
}

/// 进程退出：恢复原样（停用虚拟显示器、放回本机的显示器、放开键盘鼠标；macOS 撤掉补屏的虚拟显示器），最多等几秒
pub fn shutdown() {
    let mut w = HUB.wants.lock().unwrap();
    if !w.running {
        return;
    }
    w.stopping = true;
    w.poke();
    let _ = HUB
        .wake
        .wait_timeout_while(w, Duration::from_secs(5), |w| w.running)
        .unwrap();
}

/// 测试用：现在有哪些会话、各自打开了防窥没有
#[cfg(test)]
fn sessions() -> std::collections::HashMap<u64, bool> {
    let w = HUB.wants.lock().unwrap();
    w.sessions
        .iter()
        .map(|s| (*s, w.holders.contains(s)))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 尺寸那组测试都动同一份全局状态（`HUB` 里的 `size_applied` / `size_cool` / `built`）：并行跑会看见对方
    /// 留在中间的尺寸，所以它们串着来
    static SIZE_TESTS: std::sync::Mutex<()> = std::sync::Mutex::new(());

    /// 拿尺寸那组测试的锁，顺手清掉上一次留下的冷静期（那是真实时钟上的三秒，测试里等不起）
    fn size_tests() -> std::sync::MutexGuard<'static, ()> {
        let guard = SIZE_TESTS.lock().unwrap_or_else(|e| e.into_inner());
        HUB.wants.lock().unwrap().size_cool = None;
        guard
    }

    /// 测完清掉冷静期，别留给下一个测试
    fn clear_cool() {
        HUB.wants.lock().unwrap().size_cool = None;
    }

    /// 开不了防窥（Windows 没装驱动、没有权限，macOS 没有"辅助功能"权限）：开关防窥什么也不做，会话进出照常记着
    #[test]
    fn without_the_driver_nothing_happens() {
        let a = join(9001);
        let b = join(9002);
        if HUB.wants.lock().unwrap().privacy_possible() {
            // 这台电脑装了驱动、测试又有管理员权限（macOS：终端有辅助功能权限）：不在这里黑屏、挡住键盘鼠标
            return;
        }
        a.set_privacy(true);
        assert_eq!(sessions().get(&9001), Some(&false));
        assert_eq!(
            a.privacy().map(|p| p.state),
            HAS_PRIVACY.then_some(PrivacyState::Unavailable)
        );
        drop(a);
        assert!(!sessions().contains_key(&9001));
        assert!(sessions().contains_key(&9002));
        drop(b);
    }

    /// 首次建屏按控制端报的尺寸直接建、不等稳定：以前要等 `SIZE_SETTLE`，等的时候桌面上先照默认的
    /// 1920×1080 建了一块，稳定之后再撤掉重建——连接过程中多出来的那块中间屏、多出来的那次撤屏 + 建屏就是它
    #[test]
    fn the_first_build_follows_the_first_report() {
        let _serial = size_tests();
        let lease = join(9101);
        // 答应了"按控制端的尺寸建"，并把窗口尺寸报上来
        lease.want_adaptive(true);
        lease.want_size(2880, 1800, Some(200), false);
        // 报上来就是它，不用等 SIZE_SETTLE
        assert_eq!(wanted_size(Instant::now()), Some((2880, 1800, 200)));
        // 屏建好之后不再有"首建"这回事：往后的尺寸变化照旧等稳定
        mark_built();
        assert!(!wait_first_size(Instant::now()));
        clear_cool();
        drop(lease);
    }

    /// 尺寸按像素严格比：报来的尺寸差两个像素也算换了桌面（宁可切一次，也不按容差放过、让控制端画面不清晰）。
    /// 抑制抖动靠的是稳定窗口 + 冷却窗，不是放宽"算不算变了"的判据
    #[test]
    fn even_two_pixels_is_a_new_size() {
        let _serial = size_tests();
        let lease = join(9103);
        // 这一波会话已经建过屏了：往后尺寸变化照旧等稳定（首建那条路见上一个测试）
        mark_built();
        lease.want_adaptive(true);
        // 手点「适配屏幕」的那一下立刻生效
        lease.want_size(2400, 1600, Some(200), true);
        let now = Instant::now();
        assert_eq!(wanted_size(now), Some((2400, 1600, 200)));
        // 差两个像素：照样要换，但先等稳定（稳定之前照旧尺寸）
        lease.want_size(2402, 1598, Some(200), false);
        let t0 = now + Duration::from_millis(1);
        assert_eq!(wanted_size(t0), Some((2400, 1600, 200)));
        let t1 = t0 + SIZE_SETTLE + Duration::from_millis(1);
        assert_eq!(wanted_size(t1), Some((2402, 1598, 200)));
        clear_cool();
        drop(lease);
    }

    /// 刚热切过一次：冷却期里不再切（连续几次上报合并成一次显示器重配置），冷却过了才开始等稳定
    #[test]
    fn a_resize_cools_down_before_the_next_one() {
        let _serial = size_tests();
        let lease = join(9104);
        mark_built();
        lease.want_adaptive(true);
        lease.want_size(2400, 1600, Some(200), true);
        let now = Instant::now();
        assert_eq!(wanted_size(now), Some((2400, 1600, 200)));
        // 管理线程真的把显示器换了一次
        mark_size_applied();
        // 紧接着又报一个差得远的尺寸：冷却期里不切
        lease.want_size(1600, 1000, Some(200), false);
        assert_eq!(wanted_size(Instant::now()), Some((2400, 1600, 200)));
        // 冷却过了才开始等稳定
        let t0 = Instant::now() + SIZE_COOLDOWN + Duration::from_millis(10);
        assert_eq!(wanted_size(t0), Some((2400, 1600, 200)));
        // 稳定够了才换
        let t1 = t0 + SIZE_SETTLE + Duration::from_millis(1);
        assert_eq!(wanted_size(t1), Some((1600, 1000, 200)));
        clear_cool();
        drop(lease);
    }

    /// 上一个控制端断开时留下的冷却不该挡住新连上来的第一个尺寸：断开之后补屏还留着（`SESSION_LINGER`），
    /// 30 秒内重连时这块屏还在，以前新一版尺寸会被上一波的冷却压住十秒——用户看到的就是"刚连上不跟着窗口变，
    /// 干等十秒才跳一下适配"
    #[test]
    fn a_new_session_isnt_blocked_by_the_previous_cooldown() {
        let _serial = size_tests();
        let first = join(9105);
        mark_built();
        first.want_adaptive(true);
        first.want_size(2400, 1600, Some(200), true);
        let now = Instant::now();
        assert_eq!(wanted_size(now), Some((2400, 1600, 200)));
        // 管理线程真的把显示器换了一次：冷却期从这里开始
        mark_size_applied();
        drop(first);
        // 马上重连：新的一波会话，报上来的尺寸就是这回要用的
        let second = join(9106);
        second.want_adaptive(true);
        second.want_size(1600, 1000, Some(200), false);
        assert_eq!(
            wanted_size(now + Duration::from_millis(100)),
            Some((1600, 1000, 200))
        );
        clear_cool();
        drop(second);
    }

    /// 控制端明确关掉了自适应分辨率：它不会报尺寸，首建不为它白等（照默认的 1080p 建）
    #[test]
    fn a_controller_without_adaptive_isnt_waited_for() {
        let lease = join(9102);
        lease.want_adaptive(false);
        assert!(!wait_first_size(Instant::now()));
        drop(lease);
    }
}
