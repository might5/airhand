//! 补屏（macOS）：有会话时，合上笔记本的盖子、没接显示器也有显示器可看——一块虚拟显示器（CoreGraphics 没有公开的
//! `CGVirtualDisplay`，见 `mac.m`）。
//!
//! 合上盖子（没接外接显示器）时系统关掉内建的显示器，ScreenCaptureKit 没有东西可以采集，声音采集也没有显示器可挂；
//! 叫醒它也只是在盖子后面亮 10 秒又关掉（见 `power::wake_display`），画面每 10 秒断一次。
//!
//! **要在合上盖子之前就建好**：合上的那一刻 WindowServer 收到 `clamshell state:2`，这时还有别的显示器，就是系统
//! 自己的合盖模式——内建的显示器下去，那块显示器当主显示器，屏幕不睡；一块也没有，屏幕马上睡（`Did Sleep`），
//! 之后再建的虚拟显示器即使叫醒了屏幕（`DesktopMode grace`、`Did Wake`）也不往上画东西，控制端一直黑屏
//! （实测：合盖之后建的，叫醒以后一帧都采不到；合盖之前建好的，合上之后马上换到它上面，画面照常）。所以：
//!
//! * **预备**：开着盖子的笔记本，接着电源（用电池时合上盖子照样睡眠，备着也没用），没接别的显示器（接着的话合上
//!   盖子就是系统本来的合盖模式）时，有会话就建好虚拟显示器；开着“不自动睡眠”（被控端在运行，见 [`super::set_ready`]，
//!   接着电源时合上盖子也不睡）时没有会话也建好，合上盖子之后连上来才有画面。**镜像**内建的显示器：本机看不出来（只在开始时闪一下），
//!   显示器列表里也没有它（镜像的显示器不算，见 `macos::displays`），控制端照样只看到一个显示器。合上盖子时系统
//!   自己把它拿出镜像、当主显示器，窗口都在它上面；打开盖子又自己放回镜像。没放回去的（例如是合着盖子时才建的）
//!   这里放回去；
//! * **补屏**：一个能用的显示器都没有（没接显示器的 Mac mini；没来得及预备就合上了盖子）时也建一块，独立的。
//!   合盖之后才建的照上面说的采集不到画面，至少声音采集有显示器可挂；
//! * 能用的显示器：接着的（[`macos::online_display_ids`]，睡着的也算：叫醒就行），合着盖子时内建的不算；
//! * 虚拟显示器和最近看到的本机主显示器一样大、一样的缩放（HiDPI）和物理尺寸：镜像时内建的显示器分辨率不变，
//!   合上盖子之后控制端看到的画面大小、窗口和文字的大小也不变。一直是同一个身份（厂商、型号、序列号），
//!   macOS 记得窗口放在它上面的位置。样子直接读显示器的显示模式（[`shape_of`]：熄着屏的也读得到，`macos::displays`
//!   只列亮着的），记在进程里（[`SEEN`]，管理线程退出了也记着）；什么都没见过（合着盖子时才启动）就读合着的
//!   内建显示器的，还读不到才用 1080p。预备的读不到内建显示器的样子（没见过，兜底）也照样这么建：有画面（大小
//!   不对）总比合上盖子之后黑屏强；
//! * 建好之后不再改它：本机改了分辨率，它还是原来的大小（合上盖子之后控制端看到的也是），下次建的时候才照着新的。
//!   不撤掉重建：实测撤掉的那一刻系统把内建的显示器换回"只有它自己"时记着的分辨率（macOS 按接着哪些显示器分别记
//!   分辨率，镜像着它时本机改的只记在那一套里），本机刚改的分辨率就被改回去，开着"不自动睡眠"时等于改不了。也不
//!   原地换模式（`applySettings`）：在镜像里换过，内建的显示器会一直撕裂（实测）。同样的原因，撤掉它的时候
//!   （会话结束、用着电池、退出）镜像着它时本机改的分辨率会被系统换回去，和以前一样；
//! * **自己在（合上了盖子、补着屏）的时候看着它的模式**（issue #40）：系统按“接着哪几块显示器”记着每块显示器用的
//!   模式，它的身份一直不变，合上盖子时系统换上的是记着的，不是建它时说的；系统还给它加了别的模式：同样点数的 1x
//!   （HiDPI 的“低分辨率”版）和一串更小的 1x。记着的不对，合上盖子之后画面就糊了：
//!   - 记着的是 1x（例如以前照 1080p 非 HiDPI 建过）：大小没变，只有一半的清晰度（实测：把它设成 1x 之后撤掉重建，
//!     照 HiDPI 建的照样是 1x）；
//!   - 记着的“退出镜像时用的模式”（`UnmirrorInfo`）是坏的 1x1：系统退回它的第一个模式（反馈者的 macOS 15.6 上是
//!     800x520 1x），自己却记着已经是建它时的那个，直接换过去被当成没变、跳过（见 `mac.m` 的 `ah_vd_set_mode`）。
//!
//!   所以它自己在的时候查它的模式（[`ModeWatch`]，子进程做，见下面）：自己在了 [`MODE_FIRST`] 先查一次（系统拿出
//!   镜像、换上记着的模式是一起做的），之后每 [`SETTLE`] 再查，直到自己在了 [`SETTLE`] 以上查到的就是建它时的模式
//!   （系统换完了，换过去的也没被换回来），最多 [`MODE_CHECKS`] 次。不是建它时的就换回去，系统也记住（下次合上盖子
//!   直接就是它）；系统跳过不换的话先绕一下同样点数的另一个模式（窗口不动）；又放回了镜像（刚打开盖子）就不换。
//!   模式变过的话，之前打开的采集重开（[`mode_generation`]：已经打开的 ScreenCaptureKit 流停在旧的缩放比例上，
//!   换回 HiDPI 也照样糊），会话重新列出显示器；换不回去的话显示器列表里照它现在的像素大小（照实际的采集，不放大）。
//!   合着盖子时在系统设置里给它换的分辨率，下次合上盖子也换回去；
//! * 合上、打开盖子，主显示器换了：马上告诉会话，重新列出显示器；
//! * 有虚拟显示器的时候要着 `PreventSystemSleep`（[`power::keep_running`]）：接着外接电源时合着盖子也不睡眠
//!   （有会话期间本来就要着，见 `power`；这个管最后一个会话结束后等重连的那一会儿）；
//! * 最后一个会话结束后再留一会儿（等断线重连，见 `super::SESSION_LINGER`），之后撤掉（开着“不自动睡眠”时
//!   接着预备），没事可做时线程退出。进程退出时系统自己撤掉它，不用恢复什么。
//!
//! 本进程建的虚拟显示器在本进程里读不到、也设不了显示模式（实测只有进程里建的第一块读得到，之后建的
//! `CGDisplayCopyDisplayMode`、`CGDisplayCopyAllDisplayModes` 都是空的，私有的 `CGSGetCurrentDisplayMode` 也一样；
//! 别的进程读得到、设得了）：显示器列表里的像素大小用 [`pixels`]，看、换它的模式由本程序的子进程做（[`cli`]）。
//!
//! 防窥模式（[`super::curtain`]）也由这里的管理线程打开、关掉：它不用虚拟显示器，但状态、什么时候开着
//! 和 Windows 一样由 `super` 管。

use std::ffi::{CStr, c_char, c_int, c_void};
use std::fmt;
use std::process::{Command, Stdio};
use std::ptr::NonNull;
use std::sync::atomic::{AtomicBool, AtomicU8, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use anyhow::{Context, Result, bail};
use objc2_core_graphics::{
    CGBeginDisplayConfiguration, CGCancelDisplayConfiguration, CGCompleteDisplayConfiguration,
    CGConfigureDisplayOrigin, CGConfigureOption, CGDirectDisplayID, CGDisplayBounds,
    CGDisplayConfigRef, CGDisplayCopyDisplayMode, CGDisplayIsMain,
    CGDisplayMirrorsDisplay, CGDisplayMode, CGDisplayScreenSize, CGError, CGMainDisplayID,
};
use tracing::{info, warn};

use super::HUB;
use super::curtain::{self, Curtain};
use crate::host::{macos, power};

/// 有会话的时候多久看一次盖子、显示器、电源
const WATCH: Duration = Duration::from_millis(500);
/// 没有会话、只是预备着（开着"不自动睡眠"）时多久看一次：合盖时系统自己换到虚拟显示器上，不用赶
const WATCH_READY: Duration = Duration::from_secs(2);

/// [`shape_of`] 问到的样子留多久。显示器配置变过（[`macos::display_generation`]）就当场不算数，
/// 这个时限只是防着"模式悄悄变了却没报回调"那种情况
const SHAPE_TTL: Duration = Duration::from_secs(30);
/// 本机的显示器回来了这么久才撤掉虚拟显示器、打开盖子之后这么久还没回到镜像才自己放回去（开盖、合盖的过程中
/// 显示器会来回变）
const SETTLE: Duration = Duration::from_secs(2);
/// 虚拟显示器自己在了这么久之后第一次查它的模式（见 [`ModeWatch`]）：系统拿出镜像、换上记着的模式是一起做的，
/// 不用等它；查早了也没事，之后还会再查
const MODE_FIRST: Duration = Duration::from_millis(500);
/// 虚拟显示器每次自己在的时候最多查这么多次模式（见 [`ModeWatch`]）：一次 0.4 秒左右，换不过去的话每次还要闪一下
const MODE_CHECKS: u32 = 4;
/// 多久看一次用的是不是外接电源
const AC_CHECK: Duration = Duration::from_secs(5);
/// 建不出来的话过这么久再试
const RETRY: Duration = Duration::from_secs(10);
/// 合上盖子、没有别的显示器时把自己换到主位最多试几次（见 [`take_main`]）：系统把它加进配置要一会儿
const MAIN_TRIES: u8 = 8;
/// 建出来之后先等这么久再抢主位：系统自己也有一串配置要做（把它加进来、撤掉内建屏、把内建屏记回主屏再撤掉），
/// 撞在一起它就丢我们的请求（日志里的 `Dropped config API request`）
const MAIN_FIRST: Duration = Duration::from_millis(1200);
/// 内建屏还在显示器列表里（合盖过渡期，系统还没撤掉它）时先不抢主位，最多等这么久
const MAIN_GRACE: Duration = Duration::from_secs(4);
/// 没抢成之后过这么久再试
const MAIN_RETRY: Duration = Duration::from_secs(2);
/// 后台换主位最多等它这么久：系统那边的配置一直没做完就不陪它等了（见 [`take_main_later`]）
const MAIN_TIMEOUT: Duration = Duration::from_secs(6);
/// 抢完主位（成了、没成）之后这么久不查、不换模式：系统还在处理排队的配置变更
const MAIN_QUIET: Duration = Duration::from_secs(3);
/// 打开防窥之后、盖上黑窗口之前多久看一次（盖上了才算开着）
const STARTING: Duration = Duration::from_millis(100);
/// 打开防窥之后这么久黑窗口还没盖上（主线程没处理），就算没能打开
const COVER_WAIT: Duration = Duration::from_secs(5);
/// 虚拟显示器的刷新率档位：只有 60 / 90 / 120 三档，和帧率（`QualitySettings::fps`）一一对应。
/// 全部注册进 `settings.modes`，系统设置 → 显示器 里就能挑（多档才出选单）。合成节拍跟的是
/// **当前选中的那一档**（实测：注册 50/60/75 选中 75 时 ScreenCaptureKit 稳定采到 75.0fps、
/// p99 间隔 13.33ms），控制端选的帧率也落在这一套档位上。换档走
/// [`VirtualDisplay::sync_refresh_rate`]，只替换模式、不重建屏
const HZ_RATES: [f64; 3] = [60.0, 90.0, 120.0];
/// 建屏用的刷新率（[`HzWant::default`] 算出来也是它）：默认取最高档，控制端选了别的档
/// 由 [`set_quality`] 换过去
const HZ: f64 = 120.0;
/// 自动档的刷新率不低于它：屏太慢，控制端操作起来一卡一卡的
const HZ_MIN: f64 = HZ_RATES[0];
/// 虚拟显示器的身份（"AH"、"vd"）：一直一样，macOS 按它记住排列和窗口的位置
const VENDOR: u32 = 0x4148;
const PRODUCT: u32 = 0x7664;
/// 序列号按这块屏的规格派生（见 [`serial_of`]）：macOS 按 vendor/product/serial 记住一块显示器的模式表，
/// 序列号一直不变的话，早先以 1 倍建的那块记住了 1 倍的模式，之后要 HiDPI 也照样给 1 倍
/// （实测：serial=1 要 pt1311x603 只得到 px1311x603；换成没用过的 serial 立刻是 pt1311x603 px2622x1206）

/// 这块屏的序列号：同一规格一直一样（macOS 才能记住排列和窗口的位置），规格变了就换一个
fn serial_of(shape: Shape) -> u32 {
    let mut h = 0x811c_9dc5u32;
    for v in [shape.width, shape.height, shape.hidpi as u32] {
        h ^= v;
        h = h.wrapping_mul(0x0100_0193);
    }
    // 测试与正式各占一段，别撞上本机正在预备的那块
    let base = if cfg!(test) { 0x7e57_0000 } else { 0 };
    base | (h & 0x000f_ffff) | 1
}
/// 看、换虚拟显示器的模式的子进程最多等这么久（实测 0.4 秒左右）
const HELPER_WAIT: Duration = Duration::from_secs(5);
/// 子进程的命令行参数（见 [`cli`]）
const MODE_ARG: &str = "--virtual-display-mode";
/// 子进程报告模式的那一行的开头（见 [`report`]）
const REPORT: &str = "airhand-virtual-display-mode";

unsafe extern "C" {
    fn ah_vd_supported() -> c_int;
    #[allow(clippy::too_many_arguments)]
    fn ah_vd_create(
        width: u32,
        height: u32,
        hidpi: c_int,
        hz: f64,
        mm_w: f64,
        mm_h: f64,
        vendor: u32,
        product: u32,
        serial: u32,
        name: *const c_char,
        display: *mut u32,
        error: *mut c_char,
        len: usize,
    ) -> *mut c_void;
    fn ah_vd_destroy(display: *mut c_void);
    fn ah_vd_set_refresh_rate(
        display: *mut c_void,
        width: u32,
        height: u32,
        hidpi: c_int,
        hz: f64,
        error: *mut c_char,
        len: usize,
    ) -> f64;
    /// 换成另一个尺寸，屏不重建（见 `mac.m` 的 `ah_vd_set_size`）；返回现在用上的刷新率，< 0 表示没切成
    fn ah_vd_set_size(
        display: *mut c_void,
        width: u32,
        height: u32,
        hidpi: c_int,
        hz: f64,
        error: *mut c_char,
        len: usize,
    ) -> f64;
    fn ah_vd_mirror(display: u32, of: u32) -> i32;
    fn ah_vd_mode(display: u32, out: *mut u32) -> c_int;
    fn ah_vd_set_mode(
        display: u32,
        width: u32,
        height: u32,
        pixel_width: u32,
        pixel_height: u32,
    ) -> i32;
}

/// 让 `id` 镜像 `of`（`of` 为 0：拿出镜像）。注意：tracing 的宏里 `display` 是它自己的函数名，参数不叫这个
fn mirror(id: CGDirectDisplayID, of: CGDirectDisplayID) {
    let r = unsafe { ah_vd_mirror(id, of) };
    if r == 0 {
        info!(id, of, "virtual display mirroring");
    } else {
        warn!(id, of, "can't mirror the virtual display: CGError {r}");
    }
}

/// 控制端要的虚拟显示器刷新率：控制端选的帧率（60 / 90 / 120，其余值由协议层吸附）
/// 就是这一档，落在 [`HZ_RATES`] 里最近的一档上：屏上只有注册过的模式能换
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct HzWant {
    /// 控制端要的最大帧率
    fps: u8,
    /// 控制端改过几次：只有它变了才说明"这是控制端新提的要求"，否则屏上的档位听用户的
    /// （用户在 系统设置 → 显示器 里自己挑的那一档，Airhand 不去覆盖）
    epoch: u64,
}

impl Default for HzWant {
    fn default() -> Self {
        Self { fps: 120, epoch: 0 }
    }
}

static HZ_WANT: Mutex<HzWant> = Mutex::new(HzWant { fps: 120, epoch: 0 });

/// 现在该用的刷新率和控制端的要求序号
fn wanted() -> (f64, u64) {
    (wanted_hz(), HZ_WANT.lock().unwrap().epoch)
}

/// 屏上现在真正在跑的那一档（`id` 是别的进程建的也读得出；读不到就是 None）
fn shown_hz(id: CGDirectDisplayID) -> Option<f64> {
    let mode = CGDisplayCopyDisplayMode(id)?;
    let hz = CGDisplayMode::refresh_rate(Some(&mode));
    (hz > 0.0).then_some(hz)
}

/// 现在该用的刷新率
fn wanted_hz() -> f64 {
    let fps = HZ_WANT.lock().unwrap().fps;
    nearest_hz(f64::from(fps).clamp(HZ_MIN, *HZ_RATES.last().unwrap()))
}

/// 注册过的档位里离 `hz` 最近的一档：只有注册过的模式能换，离得远也比没得换好。
/// 正好卡在中间（60 和 90 之间的 75）时取高一档 —— 和协议的 `snap_fps` 同一套分界，两处不能各算一套
fn nearest_hz(hz: f64) -> f64 {
    HZ_RATES
        .iter()
        .copied()
        .min_by(|a, b| {
            (a - hz)
                .abs()
                .total_cmp(&(b - hz).abs())
                .then(b.total_cmp(a))
        })
        .unwrap_or(HZ)
}

/// 改虚拟显示器的刷新率（[`VirtualDisplay::sync_refresh_rate`] 会跟上）。
///
/// 调用点都在 `host/pipeline.rs`：管线起来时先报一次（屏还没建的话建屏就按这一档，见 [`wanted_hz`]），
/// 之后设置变化时再报 —— 控制端在「连接默认」里换了帧率，采集节拍和这块屏的刷新率一起换；
/// `fps` 没变时这里什么也不做（用户可以自己在 系统设置 → 显示器 里挑另一档，Airhand 不覆盖）。
pub(super) fn set_quality(fps: u8) {
    let mut want = HZ_WANT.lock().unwrap();
    if want.fps != fps {
        let epoch = want.epoch.wrapping_add(1);
        *want = HzWant { fps, epoch };
        drop(want);
        // 叫醒管理线程：不用等下一次 WATCH
        HUB.wants.lock().unwrap().poke();
    }
}

/// 这个 macOS 上能建虚拟显示器
pub(super) fn usable() -> bool {
    unsafe { ah_vd_supported() != 0 }
}

/// 现在的虚拟显示器：编号、像素大小
static CURRENT: Mutex<Option<(CGDirectDisplayID, u32, u32)>> = Mutex::new(None);

/// 最近看到的本机主显示器的样子（见模块说明）：管理线程退出了也记着，合着盖子时再启动也照着它建
static SEEN: Mutex<Option<Shape>> = Mutex::new(None);

/// 虚拟显示器的模式变过（子进程换过，或者两次查到的不一样）就加一，见 [`mode_generation`]
static MODE_GEN: AtomicU64 = AtomicU64::new(0);

/// 有人要换一块新的虚拟显示器（见 [`rebuild`]）
static REBUILD: AtomicBool = AtomicBool::new(false);

/// 撤掉现在的虚拟显示器、马上重建一块。
///
/// 系统对这块屏不再投帧时（ScreenCaptureKit 一帧都不交，见 `capture::sck` 的 `Capturer::stalled`；合盖远程时锁屏
/// 之后就是这样），重开采集流救不回来，只有换一块屏系统才重新出画面——实测建/销一块再建之后帧计数立刻开始涨。
/// 没有补屏时不做事：重建出来也没人要，管理线程下一轮会把它撤掉
pub(super) fn rebuild() {
    REBUILD.store(true, Ordering::Release);
    HUB.wake.notify_all();
}

/// 虚拟显示器的模式变过就加一：在这之前打开的、采集它的 ScreenCaptureKit 流停在旧的缩放比例上（例如换回了 HiDPI，
/// 流还是 1x 的糊画面），要重新打开（见 `capture::sck`）。本进程读不到它的模式（见模块说明），只有管理线程知道
pub(super) fn mode_generation() -> u64 {
    MODE_GEN.load(Ordering::Relaxed)
}

/// 本进程现在的虚拟显示器（防窥时不调黑、不盖它，见 [`super::curtain`]）
pub(super) fn current() -> Option<CGDirectDisplayID> {
    CURRENT.lock().unwrap().map(|c| c.0)
}

/// 本进程建的虚拟显示器的像素大小（见模块说明）；不是它时为 `None`
pub fn pixels(id: CGDirectDisplayID) -> Option<(u32, u32)> {
    CURRENT
        .lock()
        .unwrap()
        .filter(|c| c.0 == id)
        .map(|c| (c.1, c.2))
}

/// 虚拟显示器 `id` 现在的像素大小是 `(w, h)`（子进程看到的，见 [`follow_mode`]）；变了的话返回 `true`
fn set_pixels(id: CGDirectDisplayID, (w, h): (u32, u32)) -> bool {
    let changed = {
        let mut c = CURRENT.lock().unwrap();
        match c.as_mut() {
            Some(c) if c.0 == id && (c.1, c.2) != (w, h) => {
                (c.1, c.2) = (w, h);
                true
            }
            _ => false,
        }
    };
    if changed {
        // 显示器列表里的像素大小就是从这里来的：别让人读到旧的（见 `macos::displays`）
        macos::forget_displays();
    }
    changed
}

/// 一个显示模式：多大（点），帧缓冲多大（像素）。HiDPI 的像素是点数的两倍，1x 的一样大
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Mode {
    points: (u32, u32),
    pixels: (u32, u32),
}

impl fmt::Display for Mode {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let (p, px) = (self.points, self.pixels);
        write!(f, "{}x{} ({}x{} px)", p.0, p.1, px.0, px.1)
    }
}

/// 虚拟显示器的样子
#[derive(Debug, Clone, Copy, PartialEq)]
struct Shape {
    /// HiDPI 时是点（帧缓冲是它的两倍），否则是像素
    width: u32,
    height: u32,
    hidpi: bool,
    /// 物理尺寸（毫米）：决定东西显示得多大
    mm: (f64, f64),
}

impl Default for Shape {
    /// 没见过本机的显示器（例如合着盖子启动、没接显示器的 Mac mini）：24 英寸的 1080p
    fn default() -> Self {
        Self {
            width: 1920,
            height: 1080,
            hidpi: false,
            mm: (527.0, 296.0),
        }
    }
}

/// 虚拟显示器的固定大小；`None` 就照本机显示器建（原来的行为）。
///
/// 屏幕共享（ARD）连上时会把内建屏的显示模式换掉，虚拟显示器照着它建就会变成竖着的怪尺寸（例如 800x1542），
/// 断开之后虚拟显示器还带着那个尺寸重建，远程画面比例全错，所以这里定死。
const FIXED_SIZE: Option<(u32, u32)> = Some((1920, 1080));

/// 控制端本机屏幕的缩放比例到这一档（含）就建成 2 倍 HiDPI（比例按百分之一记，见 `super::Lease::want_size`）。
/// 手机 2x / 3x 屏、2 倍的 Retina 电脑都在这之上；1 倍屏的控制端按像素建 1 倍桌面
const HIDPI_SCALE: u16 = 150;

/// HiDPI 屏的**点数宽**小于这个数，系统就不认（自己退回 1 倍，见 [`Shape::fixed_hidpi`]）。
///
/// 实测（逐档建虚拟屏、换进程读回模式）：点宽 716/718/720/760/800/1260 都成，710/700/690/680/640/603
/// 全部退回 1x（其中 640~710 这几档系统还把点数翻了一倍）。以前这里取 1000（当年只试过 800 和 1000 两档），
/// 手机竖屏的 630 点上不去，只能按 1 倍建。
const HIDPI_MIN_POINTS: u32 = 716;

/// HiDPI 帧缓冲的长边上限：再大手机就硬解不动（4K 以内）
const HIDPI_MAX_PIXELS: u32 = 4096;

impl Shape {
    /// 定死的那个样子（见 [`FIXED_SIZE`]）：按每英寸 110 点估物理尺寸，和 [`Shape::of`] 读不出物理尺寸时一样
    fn fixed(width: u32, height: u32) -> Self {
        let per_mm = 110.0 / 25.4;
        let even = |v: u32| (v & !1).max(2);
        let (width, height) = (even(width), even(height));
        Self {
            width,
            height,
            hidpi: false,
            mm: (width as f64 / per_mm, height as f64 / per_mm),
        }
    }

    /// 控制端上报的**像素**尺寸，建成 2 倍 HiDPI：帧缓冲就是上报的像素（带宽、采集范围都不变），
    /// 点数是它的一半。按 1x 建的话，1260 像素会被当成 1260 点宽的一块桌面，界面按点排布，
    /// 到控制端那点屏幕上字就只剩应有的三分之一大，正是“适应屏幕后字太小”的原因；
    /// 按 HiDPI 建，同一个像素空间里只排一半的点，字变大一倍且不发糊。
    fn fixed_hidpi(width: u32, height: u32) -> Self {
        let per_mm = 110.0 / 25.4;
        let even = |v: u32| (v & !1).max(2);
        // 点数取像素的一半（顺手对齐成偶数：模式里的像素是点数的两倍，都是偶数才对得上）
        let (pixels_w, pixels_h) = (width, height);
        let (width, height) = (even(pixels_w / 2), even(pixels_h / 2));
        // 点宽不够系统就不给 HiDPI（见 [`HIDPI_MIN_POINTS`]）。手机竖着拿时上报的像素本来就不宽
        // （1134~1260），减半只剩 566~630 点，正好落在门槛下：以前这种屏按 1 倍建、点数直接取上报的像素，
        // 1260 像素的屏变成 1260 点的桌面 —— 同一块屏上排了 3 倍的点，字只有横屏的三分之一大。
        // 现在按比例把点宽抬到门槛上（长宽比不变，像素跟着涨），照样 HiDPI，字回到和横屏一个量级。
        // 代价是帧缓冲比控制端屏幕多三四成，手机端下采样一点；抬完长边超 4K 就不抬了，宁可字小也别给一块
        // 硬解不动的屏。
        if width < HIDPI_MIN_POINTS {
            let k = HIDPI_MIN_POINTS as f64 / width as f64;
            let (px, py) = (
                even((pixels_w as f64 * k).ceil() as u32),
                even((pixels_h as f64 * k).ceil() as u32),
            );
            if px.max(py) <= HIDPI_MAX_PIXELS {
                let (width, height) = (even(px / 2), even(py / 2));
                return Self {
                    width,
                    height,
                    hidpi: true,
                    mm: (width as f64 / per_mm, height as f64 / per_mm),
                };
            }
            // 抬不上门槛就没得选：按 1 倍建、点数取上报的像素（一像素对一像素，不插值）
            return Self::fixed(pixels_w, pixels_h);
        }
        Self {
            width,
            height,
            hidpi: true,
            // 物理尺寸按点数估（每英寸 110 点）：这样在控制端看到的观感就是 110 点/英寸
            mm: (width as f64 / per_mm, height as f64 / per_mm),
        }
    }

    /// 和一块显示器一样：`points` 是它的大小（点），`pixels` 是像素，`mm` 是物理尺寸
    fn of(points: (f64, f64), pixels: (u32, u32), mm: (f64, f64)) -> Self {
        let even = |v: f64| ((v.round() as u32) & !1).max(2);
        let hidpi = points.0 > 0.0 && pixels.0 as f64 / points.0 >= 1.5;
        let (width, height) = if hidpi {
            (even(points.0), even(points.1))
        } else {
            (pixels.0 & !1, pixels.1 & !1)
        };
        // 读不出物理尺寸时按每英寸 110 像素（点）估
        let mm = if mm.0 > 10.0 && mm.1 > 10.0 {
            mm
        } else {
            let per_mm = 110.0 / 25.4;
            (width as f64 / per_mm, height as f64 / per_mm)
        };
        Self {
            width,
            height,
            hidpi,
            mm,
        }
    }

    /// 帧缓冲的像素大小
    fn pixels(&self) -> (u32, u32) {
        let k = if self.hidpi { 2 } else { 1 };
        (self.width * k, self.height * k)
    }

    /// 照它建的虚拟显示器该用的模式（HiDPI 的不是同样点数的 1x 那个）
    fn mode(&self) -> Mode {
        Mode {
            points: (self.width, self.height),
            pixels: self.pixels(),
        }
    }
}

/// 本机的显示器 `id` 现在的样子。直接读它的显示模式：熄着屏（睡着）的也读得到，[`macos::displays`] 只列亮着的。
/// 本进程的虚拟显示器读不到（见模块说明）。
///
/// 读一次要问三趟显示信息（模式、位置、物理尺寸），管理线程每 [`WATCH_READY`] 就要问一遍——结果却只在显示器
/// 变过之后才作数，所以按 [`macos::display_generation`] 缓存着（见 [`read_shape`]）
fn shape_of(id: CGDirectDisplayID) -> Option<Shape> {
    /// (哪一版显示器配置, 哪块屏, 什么时候问的, 问到的样子)
    static CACHE: Mutex<Vec<(u64, CGDirectDisplayID, Instant, Option<Shape>)>> = Mutex::new(Vec::new());
    let generation = macos::display_generation();
    if let Some((_, _, _, shape)) = CACHE
        .lock()
        .unwrap()
        .iter()
        .find(|(g, cid, at, _)| *g == generation && *cid == id && at.elapsed() < SHAPE_TTL)
    {
        return *shape;
    }
    let shape = read_shape(id);
    let mut c = CACHE.lock().unwrap();
    c.retain(|(g, cid, _, _)| *g == generation && *cid != id);
    c.push((generation, id, Instant::now(), shape));
    shape
}

fn read_shape(id: CGDirectDisplayID) -> Option<Shape> {
    let mode = CGDisplayCopyDisplayMode(id)?;
    let points = (
        CGDisplayMode::width(Some(&mode)) as f64,
        CGDisplayMode::height(Some(&mode)) as f64,
    );
    let pixels = (
        CGDisplayMode::pixel_width(Some(&mode)) as u32,
        CGDisplayMode::pixel_height(Some(&mode)) as u32,
    );
    if points.0 < 1.0 || points.1 < 1.0 || pixels.0 < 2 || pixels.1 < 2 {
        return None;
    }
    // 显示模式是没转过的：竖着放的显示器照它在桌面上的样子转过来
    let b = CGDisplayBounds(id).size;
    let portrait = if b.width > 0.0 && b.height > 0.0 {
        b.height > b.width
    } else {
        points.1 > points.0
    };
    let mm = CGDisplayScreenSize(id);
    Some(Shape::of(
        orient(points, portrait),
        orient(pixels, portrait),
        orient((mm.width, mm.height), portrait),
    ))
}

/// 横着、竖着和 `portrait` 一致
fn orient<T: PartialOrd>((w, h): (T, T), portrait: bool) -> (T, T) {
    if (h > w) != portrait { (h, w) } else { (w, h) }
}

/// 一块虚拟显示器，丢掉时系统撤掉它
struct VirtualDisplay {
    handle: NonNull<c_void>,
    id: CGDirectDisplayID,
    /// 照什么样子建的（[`follow_mode`] 换回模式时用）
    shape: Shape,
    /// 点大小（换刷新率时按它找模式）
    size: (u32, u32),
    /// 是 hiDPI（帧缓冲是点大小的两倍）：换刷新率要按原样重建模式
    hidpi: bool,
    /// 现在的刷新率（Hz）
    hz: f64,
    /// 建屏／上一次换档时控制端的要求序号（见 [`HzWant::epoch`]）
    epoch: u64,
}

// 只是一个 Objective-C 对象的引用，在哪个线程上释放都行
unsafe impl Send for VirtualDisplay {}

impl VirtualDisplay {
    fn create(shape: Shape) -> Result<Self> {
        let mut id = 0;
        let mut error = [0 as c_char; 256];
        let hz = wanted_hz();
        let handle = unsafe {
            ah_vd_create(
                shape.width,
                shape.height,
                shape.hidpi as c_int,
                hz,
                shape.mm.0,
                shape.mm.1,
                VENDOR,
                PRODUCT,
                serial_of(shape),
                c"Airhand".as_ptr(),
                &mut id,
                error.as_mut_ptr(),
                error.len(),
            )
        };
        let Some(handle) = NonNull::new(handle) else {
            let msg = unsafe { CStr::from_ptr(error.as_ptr()) }.to_string_lossy();
            bail!("can't create the virtual display: {msg}");
        };
        let (pw, ph) = shape.pixels();
        *CURRENT.lock().unwrap() = Some((id, pw, ph));
        // 新屏已经在了：显示器列表的缓存作废，省得别人还照着旧的读（见 `macos::displays`）
        macos::forget_displays();
        Ok(Self {
            handle,
            id,
            shape,
            size: (shape.width, shape.height),
            hidpi: shape.hidpi,
            hz,
            epoch: wanted().1,
        })
    }

    /// 换到另一个尺寸，屏**不**重建（见 `mac.m` 的 `ah_vd_set_size`）。displayID 不变，所以窗口的位置和排列、
    /// 采集和编码链路都不用重来，控制端那边也不用重新排布一次；实测一次 110~370 ms，撤屏重建要 1.5~2 s。
    ///
    /// 尺寸是拖动里连续变的，闸门（间隔／在途）在 `mac.m` 那边，这里不管。
    fn set_shape(&mut self, shape: Shape) -> Result<()> {
        let mut error = [0 as c_char; 128];
        let got = unsafe {
            ah_vd_set_size(
                self.handle.as_ptr(),
                shape.width,
                shape.height,
                shape.hidpi as c_int,
                self.hz,
                error.as_mut_ptr(),
                error.len(),
            )
        };
        if got < 0.0 {
            let msg = unsafe { CStr::from_ptr(error.as_ptr()) }.to_string_lossy();
            bail!(
                "can't resize the virtual display to {}x{}: {msg}",
                shape.width,
                shape.height
            );
        }
        let (pw, ph) = shape.pixels();
        // 换尺寸就是换了一次模式（见 [`mode_generation`]）：热切既不换 displayID、也不重建这块屏，
        // 在这之前打开的 ScreenCaptureKit 流如果没人记账，就一直停在旧的缩放比例上——转屏之后画面糊着，
        // 而且只有重开流才会按新像素重算采集尺寸（见 `capture::sck` 的 `Capturer::next`）。
        // 这里不记账，那条判定永远不会触发
        MODE_GEN.fetch_add(1, Ordering::Relaxed);
        let moved = set_pixels(self.id, (pw, ph));
        self.shape = shape;
        self.size = (shape.width, shape.height);
        self.hidpi = shape.hidpi;
        // 尺寸过去了刷新率不一定还是原来那一档（见 `ah_vd_set_size` 的说明），按实际的记
        self.hz = got;
        // 像素大小真变了才叫醒等尺寸的人（会话里的显示器列表、控制端的排布）
        if moved {
            bump();
        }
        Ok(())
    }

    /// 控制端改了刷新率（或者改了帧率，自动档跟着变）：换到该用的那一档，不用重建这块屏——把这档排到
    /// 注册模式的首位再 `applySettings`，其余档补回去（见 `mac.m` 的 `apply_modes`），displayID 不变。
    /// 系统设置 → 显示器 里能挑刷新率，靠的就是建屏时把 [`HZ_RATES`] 全注册上。
    ///
    /// 镜像着内建的显示器时不换：实测在镜像里换模式（`applySettings`）内建的显示器会一直撕裂，换模式
    /// （`CGConfigureDisplayWithDisplayMode`）走的是同一条显示器配置，冒不起这个险——开着盖子照着本机屏幕用的
    /// 时候就还按建屏时的那一档，合上盖子（不镜像了）之后自动跟上。
    fn sync_refresh_rate(&mut self) {
        // 屏上现在那一档才是真的：用户可能在 系统设置 → 显示器 里自己挑过档，读回来当基准，
        // 别拿上一轮记下的值当现状。
        if let Some(now) = shown_hz(self.id) {
            if (self.hz - now).abs() >= 0.5 {
                info!(
                    hz = now,
                    "virtual display: refresh rate picked elsewhere, following it"
                );
                self.hz = now;
            }
        }
        let (hz, epoch) = wanted();
        // 控制端没提新要求：屏上这一档就是用户自己挑的，留着不动（这正是"跟随系统设置"）
        if epoch == self.epoch {
            return;
        }
        self.epoch = epoch;
        if (self.hz - hz).abs() < 0.5 {
            return;
        }
        if CGDisplayMirrorsDisplay(self.id) != 0 {
            info!(
                hz,
                "virtual display: leaving the refresh rate alone while it is mirrored"
            );
            return;
        }
        let mut error = [0 as c_char; 128];
        let got = unsafe {
            ah_vd_set_refresh_rate(
                self.handle.as_ptr(),
                self.size.0,
                self.size.1,
                self.hidpi as c_int,
                hz,
                error.as_mut_ptr(),
                error.len(),
            )
        };
        if got < 0.0 {
            let msg = unsafe { CStr::from_ptr(error.as_ptr()) }.to_string_lossy();
            warn!(hz, "can't change the virtual display's refresh rate: {msg}");
            // 记下来不重试：省得每一轮都试一遍、刷屏
            self.hz = hz;
            return;
        }
        info!(hz = got, "virtual display refresh rate");
        self.hz = got;
    }
}

impl Drop for VirtualDisplay {
    fn drop(&mut self) {
        // 先不认它了，显示器列表里它的大小就照系统说的（它马上就没了）
        {
            let mut c = CURRENT.lock().unwrap();
            if c.is_some_and(|c| c.0 == self.id) {
                *c = None;
            }
        }
        macos::forget_displays();
        unsafe { ah_vd_destroy(self.handle.as_ptr()) };
    }
}

/// `airhand --virtual-display-mode <显示器编号> <点数宽> <高> <像素宽> <高>`：被控端起的子进程（见 [`check_mode`]、
/// 模块说明），看这块显示器现在的模式，不是这个就换成它、让系统记住，报告之前、之后的模式（[`report`]）。不是这个
/// 命令行时为 `None`，否则是退出码
pub(super) fn cli() -> Option<i32> {
    let mut args = std::env::args().skip(1);
    if args.next().as_deref() != Some(MODE_ARG) {
        return None;
    }
    Some(helper(&args.collect::<Vec<_>>()))
}

/// 子进程做的（见 [`cli`]）。退出码：0 是现在就是要的模式，1 是没换过去，2 是读不到它的模式、参数不对
fn helper(args: &[String]) -> i32 {
    let numbers: Option<Vec<u32>> = args.iter().map(|a| a.parse().ok()).collect();
    let Some(&[id, w, h, pw, ph]) = numbers.as_deref() else {
        eprintln!("usage: {MODE_ARG} <display> <width> <height> <pixel width> <pixel height>");
        return 2;
    };
    let want = Mode {
        points: (w, h),
        pixels: (pw, ph),
    };
    let Some(before) = read_mode(id) else {
        eprintln!("can't read the mode of display {id}");
        return 2;
    };
    // 又放回了镜像（刚打开了盖子）：不换，在镜像里换模式内建的显示器会一直撕裂（见模块说明）
    if before != want && CGDisplayMirrorsDisplay(id) != 0 {
        eprintln!("display {id} is in a mirror set: not switching it");
    } else if before != want {
        let r = unsafe { ah_vd_set_mode(id, w, h, pw, ph) };
        if r != 0 {
            eprintln!("can't switch display {id} to {want}: CGError {r}");
        }
    }
    let after = read_mode(id).unwrap_or(before);
    println!("{}", report(before, after));
    if after == want { 0 } else { 1 }
}

/// 显示器 `id` 现在的模式（本进程建的虚拟显示器读不到，见模块说明）
fn read_mode(id: CGDirectDisplayID) -> Option<Mode> {
    let mut m = [0u32; 4];
    (unsafe { ah_vd_mode(id, m.as_mut_ptr()) } != 0).then_some(Mode {
        points: (m[0], m[1]),
        pixels: (m[2], m[3]),
    })
}

/// 子进程报告之前、之后的模式的那一行
fn report(before: Mode, after: Mode) -> String {
    let n = |m: Mode| {
        format!(
            "{} {} {} {}",
            m.points.0, m.points.1, m.pixels.0, m.pixels.1
        )
    };
    format!("{REPORT} {} {}", n(before), n(after))
}

/// 从子进程的输出里找出 [`report`] 的那一行（测试时前后还有测试框架的输出）
fn parse_report(out: &str) -> Option<(Mode, Mode)> {
    out.lines().find_map(|line| {
        let numbers: Vec<u32> = line
            .strip_prefix(REPORT)?
            .split_whitespace()
            .map(str::parse)
            .collect::<Result<_, _>>()
            .ok()?;
        let &[a, b, c, d, e, f, g, h] = numbers.as_slice() else {
            return None;
        };
        Some((
            Mode {
                points: (a, b),
                pixels: (c, d),
            },
            Mode {
                points: (e, f),
                pixels: (g, h),
            },
        ))
    })
}

/// 跑 [`helper`] 的子进程：本程序加上 [`MODE_ARG`]
#[cfg(not(test))]
fn helper_command(args: &[String]) -> Result<Command> {
    let mut c = Command::new(std::env::current_exe()?);
    c.arg(MODE_ARG).args(args);
    Ok(c)
}

/// 测试时：本测试程序只跑 `tests::mode_helper`，参数在环境变量里
#[cfg(test)]
fn helper_command(args: &[String]) -> Result<Command> {
    let mut c = Command::new(std::env::current_exe()?);
    c.args([
        "--exact",
        "host::virtual_display::mac::tests::mode_helper",
        "--ignored",
        "--nocapture",
    ])
    .env(tests::HELPER_ARGS, args.join(" "));
    Ok(c)
}

/// 在子进程里（见模块说明）看显示器 `id` 现在的模式，不是 `want` 就换成它、让系统记住；返回之前、之后的模式
fn check_mode(id: CGDirectDisplayID, want: Mode) -> Result<(Mode, Mode)> {
    let args = [
        id,
        want.points.0,
        want.points.1,
        want.pixels.0,
        want.pixels.1,
    ]
    .map(|n| n.to_string());
    let mut child = helper_command(&args)?
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .context("can't start the helper process")?;
    // 输出只有几行，等它退出时不会把管道塞满
    let deadline = Instant::now() + HELPER_WAIT;
    while child.try_wait()?.is_none() {
        if Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            bail!("the helper process didn't finish in {HELPER_WAIT:?}");
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    let out = child.wait_with_output()?;
    match parse_report(&String::from_utf8_lossy(&out.stdout)) {
        Some(modes) => Ok(modes),
        None => bail!(
            "the helper process ({}) said: {}",
            out.status,
            String::from_utf8_lossy(&out.stderr).trim()
        ),
    }
}

/// 虚拟显示器自己在（合上了盖子、补着屏）的这一段里什么时候查它的模式（见模块说明）：自己在了 [`MODE_FIRST`]
/// 先查一次，之后每 [`SETTLE`] 再查，直到自己在了 [`SETTLE`] 以上时查到的就是要的模式，最多 [`MODE_CHECKS`] 次
#[derive(Debug)]
struct ModeWatch {
    /// 哪一块
    id: CGDirectDisplayID,
    /// 从什么时候起自己在
    since: Instant,
    /// 下次什么时候查；`None`：这一段不再查了
    next: Option<Instant>,
    /// 查了几次
    checks: u32,
    /// 上次查完时它的模式
    last: Option<Mode>,
}

impl ModeWatch {
    fn new(id: CGDirectDisplayID, now: Instant) -> Self {
        Self {
            id,
            since: now,
            next: Some(now + MODE_FIRST),
            checks: 0,
            last: None,
        }
    }

    /// 该查了
    fn due(&self, now: Instant) -> bool {
        self.next.is_some_and(|t| now >= t)
    }

    /// 在 `now` 查完了：`modes` 是子进程看到的之前、之后的模式（查不了为 `None`），`want` 是要的。返回它的模式
    /// 变过没有（子进程换过，或者和上次查完时不一样）：变过的话在这之前打开的采集要重开
    fn checked(&mut self, now: Instant, want: Mode, modes: Option<(Mode, Mode)>) -> bool {
        self.checks += 1;
        let Some((before, after)) = modes else {
            self.next = (self.checks < MODE_CHECKS).then(|| now + SETTLE);
            return false;
        };
        let changed = before != after || self.last.is_some_and(|m| m != before);
        self.last = Some(after);
        // 系统换完了（自己在了一会儿），要的模式也没被换掉：这一段不用再查
        let settled = before == want && now.duration_since(self.since) >= SETTLE;
        self.next = (!settled && self.checks < MODE_CHECKS).then(|| now + SETTLE);
        changed
    }
}

/// 查一次虚拟显示器的模式（见 [`ModeWatch`]、模块说明）：不是建它时的就换回去。显示器列表里照它现在的像素大小；
/// 模式变过的话重开采集它的流、会话重新列出显示器
fn follow_mode(vd: &VirtualDisplay, watch: &mut ModeWatch) {
    let want = vd.shape.mode();
    let modes = check_mode(vd.id, want)
        .inspect_err(|e| warn!(id = vd.id, "can't check the virtual display's mode: {e:#}"))
        .ok();
    let changed = watch.checked(Instant::now(), want, modes);
    let Some((before, after)) = modes else {
        return;
    };
    let check = watch.checks;
    if after == want {
        info!(id = vd.id, %before, mode = %after, check, "virtual display mode");
    } else {
        warn!(
            id = vd.id,
            %before,
            mode = %after,
            wanted = %want,
            check,
            "the virtual display keeps a mode it wasn't created with: capturing it as it is"
        );
    }
    // 查了 MODE_CHECKS 次还不对：这一段照它现在的采集
    if watch.next.is_none() && before != want {
        warn!(id = vd.id, check, "gave up on the virtual display's mode");
    }
    if changed {
        MODE_GEN.fetch_add(1, Ordering::Relaxed);
    }
    if set_pixels(vd.id, after.pixels) || changed {
        bump();
    }
}

/// 虚拟显示器（预备着，或者补着屏）
struct Filling {
    display: VirtualDisplay,
    _running: power::Running,
    /// 建出来的时刻：抢主位、查模式都要等系统先把它自己那边的配置做完（见 [`MAIN_FIRST`]）
    born: Instant,
    /// 正在后台把它换到主位（见 [`take_main_later`]）：标记（0 还在换、1 换好了、2 没换成）和发起的时刻
    main_slot: Option<(Arc<AtomicU8>, Instant)>,
    /// 试过几次把它换到主位（见 [`take_main`]）
    main_tries: u8,
    /// 上次没换成之后，到这个时刻再试
    main_retry: Instant,
    /// 上一次换完主位的时刻：这段时间里不查、不换模式（见 [`MAIN_QUIET`]）
    main_done: Option<Instant>,
}

impl Filling {
    /// 正在后台把它换到主位
    fn busy(&self) -> bool {
        self.main_slot.is_some()
    }

    /// 刚建出来，或者刚换完主位：系统还在动显示器配置，不要再去改它
    fn quiet(&self, now: Instant) -> bool {
        self.busy()
            || now.duration_since(self.born) < MAIN_FIRST
            || self
                .main_done
                .is_some_and(|t| now.duration_since(t) < MAIN_QUIET)
    }
}

pub(super) fn spawn() {
    if let Err(e) = std::thread::Builder::new()
        .name("airhand-virtual-display".into())
        .spawn(run)
    {
        warn!("can't start the virtual display manager: {e}");
        HUB.wants.lock().unwrap().running = false;
    }
}

fn bump() {
    HUB.displays.send_modify(|g| *g = g.wrapping_add(1));
}

/// 接着的显示器里能用的（不算虚拟显示器 `ours`；合着盖子时不算内建的；系统换上的占位屏不算——上面没有桌面
/// 内容，把它算进来就会以为"有显示器"，自己的屏不建，控制端采到的是一片空白）
/// 自己在不在镜像里（管理线程每轮都问，读的是本进程里的值，不会打搅 WindowServer）
fn mirrors(id: CGDirectDisplayID) -> CGDirectDisplayID {
    CGDisplayMirrorsDisplay(id)
}

/// 自己占着主位没有（同上，每轮都问）
fn is_main(id: CGDirectDisplayID) -> bool {
    CGDisplayIsMain(id)
}

fn usable_displays(
    online: &[macos::OnlineDisplay],
    ours: Option<CGDirectDisplayID>,
    lid: bool,
) -> Vec<CGDirectDisplayID> {
    online
        .iter()
        .filter(|d| Some(d.id) != ours && !(lid && d.builtin) && !d.placeholder)
        .map(|d| d.id)
        .collect()
}

/// 把虚拟显示器换到主位（原点 (0, 0)），原来占着主位的那块挪到它原来的位置：只交换"谁在主位"，别的都不变。
///
/// 合上盖子、除了系统换上的占位屏没有别的显示器时，系统把桌面留在占位屏上（它是主屏），再建的虚拟显示器只是接在
/// 右边的扩展屏：控制端采它只有一片空白，占位屏上才有窗口。换完主位，窗口跟着回到虚拟显示器上，控制端就有画面了。
/// 只在会话里生效（`ForSession`，不用管理员权限），也不改系统记着的排列。改过返回 true。
fn take_main(ours: CGDirectDisplayID) -> bool {
    let main = CGMainDisplayID();
    if main == ours {
        return false;
    }
    let at = CGDisplayBounds(ours);
    let mut conf: CGDisplayConfigRef = std::ptr::null_mut();
    unsafe {
        if CGBeginDisplayConfiguration(&mut conf) != CGError::Success {
            warn!(id = ours, "can't begin the display configuration");
            return false;
        }
        // 先把它挪到我们原来的位置，再把我们挪到主位：两块屏不重叠，换的是主位，不是镜像
        let moved = CGConfigureDisplayOrigin(conf, main, at.origin.x as i32, at.origin.y as i32);
        let placed = CGConfigureDisplayOrigin(conf, ours, 0, 0);
        let done = if moved == CGError::Success && placed == CGError::Success {
            CGCompleteDisplayConfiguration(conf, CGConfigureOption::ForSession)
        } else {
            CGCancelDisplayConfiguration(conf);
            moved
        };
        if done != CGError::Success {
            warn!(
                id = ours,
                main,
                moved = moved.0,
                placed = placed.0,
                "can't move the virtual display to the main position: CGError {}",
                done.0
            );
            return false;
        }
    }
    info!(
        id = ours,
        main, "the virtual display took the main position"
    );
    true
}

/// 在后台把它换到主位（见 [`take_main`]）：系统自己还在做显示器配置的时候，`CGCompleteDisplayConfiguration`
/// 会一直等它做完（日志里的 `Waiting for previous reconfig to complete`，一等十几秒）。管理线程不能陪它等——
/// 等了就没人看显示器、没人管采集，控制端一直是黑的；而且回来之后又是一轮新的配置请求，接着撞。
/// 返回的标记：0 还在换、1 换好了、2 没换成；换完会叫醒管理线程
fn take_main_later(ours: CGDirectDisplayID) -> Arc<AtomicU8> {
    let slot = Arc::new(AtomicU8::new(0));
    let done = Arc::clone(&slot);
    let spawned = std::thread::Builder::new()
        .name("airhand-take-main".into())
        .spawn(move || {
            let ok = take_main(ours);
            done.store(if ok { 1 } else { 2 }, Ordering::Release);
            // 叫醒管理线程，马上看结果
            if let Ok(mut w) = HUB.wants.lock() {
                w.poke();
            }
        });
    if let Err(e) = spawned {
        warn!(
            id = ours,
            "can't start the thread that takes the main position: {e}"
        );
        slot.store(2, Ordering::Release);
    }
    slot
}

/// 防窥（见 [`super::curtain`]）：要开着就打开，不要了就关掉（恢复原样）；黑窗口盖上了才算开着
fn follow_privacy(curtain: &mut Option<(Curtain, Instant)>, wanted: bool, now: Instant) {
    if !wanted {
        *curtain = None;
    } else if curtain.is_none() {
        match Curtain::start() {
            Ok(c) => *curtain = Some((c, now)),
            Err(e) => super::fail(crate::host::capture::wire_detail(&e)),
        }
    }
    if let Some((c, since)) = curtain
        && !c.ready()
        && now.duration_since(*since) > COVER_WAIT
    {
        *curtain = None;
        super::fail("the black windows over the local displays didn't show up".into());
    }
    let on = curtain.as_ref().is_some_and(|(c, _)| c.ready());
    let mut w = HUB.wants.lock().unwrap();
    if w.on != on {
        w.on = on;
        if on {
            info!("privacy mode is on");
        }
    }
    super::publish(&w);
}

fn run() {
    info!("virtual display manager started");
    // 这个 macOS 上建不建得了虚拟显示器（建不了的话这个线程只管防窥）
    let can_create = usable();
    let mut curtain: Option<(Curtain, Instant)> = None;
    let mut filling: Option<Filling> = None;
    // 本机能用的显示器从什么时候起一直在
    let mut usable_since: Option<Instant> = None;
    let mut retry_at: Option<Instant> = None;
    // 上一轮的盖子、主显示器：变了就告诉会话
    let mut last_layout: Option<(bool, CGDirectDisplayID)> = None;
    let mut ac = (true, None::<Instant>);
    // 预备着的虚拟显示器从什么时候起没在镜像（开着盖子时）
    let mut unmirrored_since: Option<Instant> = None;
    // 虚拟显示器自己在的时候查它的模式（见 `ModeWatch`）；不是自己在的时候为 `None`
    let mut mode_watch: Option<ModeWatch> = None;
    loop {
        let now = Instant::now();
        let (sessions, ready, stopping, privacy) = {
            let mut w = HUB.wants.lock().unwrap();
            // "辅助功能"权限可能在会话中途给了、收回了
            let can = curtain::usable();
            if w.curtain != can {
                w.curtain = can;
                super::publish(&w);
            }
            let privacy = w.privacy(now) && !w.stopping;
            (w.sessions(now), w.ready, w.stopping, privacy)
        };
        follow_privacy(&mut curtain, privacy, now);
        // 有人要换一块新的虚拟显示器（见 [`rebuild`]）：先撤掉，下一轮按同样的样子重建（`wanted` 还成立的话）
        if REBUILD.swap(false, Ordering::AcqRel)
            && let Some(f) = filling.take()
        {
            warn!(
                id = f.display.id,
                "rebuilding the virtual display on request"
            );
            drop(f);
            // 撤掉的那一刻桌面上没有它了：马上重建，别等重试间隔
            retry_at = None;
            unmirrored_since = None;
            bump();
        }
        // 控制端改了刷新率、改了帧率：已经在补屏的那块跟着换（不重建，见 VirtualDisplay::sync_refresh_rate）
        if let Some(f) = &mut filling {
            f.display.sync_refresh_rate();
        }
        let ours = filling.as_ref().map(|f| f.display.id);
        let lid_state = macos::lid_state();
        let lid = lid_state == Some(true);
        // 合上、打开盖子：系统把主显示器换成了虚拟显示器、又换回来了，会话马上重新列出显示器
        let layout = (lid, CGMainDisplayID());
        if last_layout.is_some_and(|l| l != layout) {
            bump();
        }
        last_layout = Some(layout);
        if ac.1.is_none_or(|t| now.duration_since(t) >= AC_CHECK) {
            ac = (power::on_ac(), Some(now));
        }
        let online = macos::online_displays();
        // 系统把它撤掉了（例如 WindowServer 重启）：重新建
        if let Some(id) = ours
            && !online.iter().any(|d| d.id == id)
        {
            warn!(id, "the virtual display went away");
            filling = None;
            bump();
        }
        let ours = filling.as_ref().map(|f| f.display.id);
        let usable = usable_displays(&online, ours, lid);
        let builtin = online
            .iter()
            .find(|d| Some(d.id) != ours && d.builtin)
            .map(|d| d.id);
        let external = online
            .iter()
            .any(|d| Some(d.id) != ours && !d.builtin);
        // 预备（见模块说明）：开着盖子的笔记本、接着电源、没接别的显示器
        let standby = match builtin {
            Some(b) if lid_state == Some(false) && ac.0 && !external => Some(b),
            _ => None,
        };
        let fill = usable.is_empty();
        // 本机的主显示器（不是主显示器的话随便一块能用的）的样子：虚拟显示器照着它建。都读不到（合着盖子）时照着
        // 最近看到的；什么都没见过的话读合着的内建显示器的，还读不到才是 1080p（见模块说明）
        let main = usable
            .iter()
            .copied()
            .find(|&id| online.iter().any(|d| d.id == id && d.primary));
        let seen = main
            .into_iter()
            .chain(usable.iter().copied())
            .find_map(shape_of);
        let shape = match super::wanted_size(now) {
            // 自适应分辨率（见 `super::wanted_size`）：照着第一个连上来的控制端的视口尺寸建。
            // 上报来的是像素（乘过控制端的缩放比例），档位看那个比例：2 倍以上按 HiDPI 建（见 [`Shape::fixed_hidpi`]），
            // 1 倍屏的按像素建 1 倍桌面
            Some((w, h, scale)) if scale >= HIDPI_SCALE => Shape::fixed_hidpi(w, h),
            Some((w, h, _)) => Shape::fixed(w, h),
            None => match FIXED_SIZE {
                // 定死了就照它建，不用跟着本机屏走（见 FIXED_SIZE）
                Some((w, h)) => Shape::fixed(w, h),
                None => {
                    let mut last = SEEN.lock().unwrap();
                    if seen.is_some() {
                        *last = seen;
                    }
                    last.or_else(|| builtin.and_then(shape_of))
                        .unwrap_or_default()
                }
            },
        };
        // 自适应分辨率：要的尺寸和现在这块不一样了（控制端换了、第一个断了、开关关掉了）：先就地热切
        // （见 `VirtualDisplay::set_shape`，displayID 和屏都留着），换不过去才撤掉重建。
        // 控制端那边能感觉到桌面换了一下（窗口重新排布），所以 `wanted_size` 等尺寸稳定了才换
        if filling
            .as_ref()
            .is_some_and(|f| f.display.shape != shape)
        {
            let id = filling.as_ref().map_or(0, |f| f.display.id);
            let resized = match filling.as_mut() {
                Some(f) => f.display.set_shape(shape).map_err(|e| e.to_string()),
                None => Ok(()),
            };
            let (w, h) = shape.pixels();
            match resized {
                Ok(()) => {
                    // 真切过了：从现在起一段冷静期里不再切（见 `super::mark_size_applied`），
                    // 接连几次上报合并成一次显示器重配置
                    super::mark_size_applied();
                    // 换过尺寸之后，「屏自己在了、模式就是要的那一档」这个结论得重新验一遍：
                    // 这一段连接稳定时 watch 早就 next = None 停了查询（见 `ModeWatch::checked`），
                    // 不重置的话热切之后的模式再没人看，采集也不会因为模式变了而重开
                    mode_watch = Some(ModeWatch::new(id, Instant::now()));
                    info!(
                        id,
                        w, h, "the desktop size changed: resized the virtual display in place"
                    )
                }
                Err(e) => {
                    // 系统不接受这组 modes（尺寸太怪 / 已经有一档在切），退回原来的做法
                    info!(
                        id,
                        w,
                        h,
                        "the desktop size changed: rebuilding the virtual display ({e})"
                    );
                    filling = None;
                    retry_at = None;
                    unmirrored_since = None;
                    bump();
                }
            }
        }
        if fill {
            usable_since = None;
        } else {
            usable_since.get_or_insert(now);
        }
        if standby.is_none() {
            unmirrored_since = None;
        }
        // 有会话才建屏（按需建，苹果自己的屏幕共享也是这么做的：空闲时不建，连上来才建，断开就销毁）。受控实验
        // 证明撤屏 → 建屏这个来回不会让系统的投递进程出问题（基线屏出帧 181，断开后屏消失，重连建新屏出帧 189，
        // `replayd` 报错 0 次），所以不再常备一块镜像屏
        // 合上盖子时 lid 直接参与判断：此时系统会自己换上一块没内容的占位屏（unkn/virt/serial=0）算进 usable 让
        // fill=false，条件不成立就会把自建屏撤掉，Clamshell Sleep 随即生效、只剩那块占位屏可采，画面全黑。
        // 所以合盖时无论如何都留着自建屏（万一把它撤了，宁可先不建新的也不撤旧的）
        // 合盖时连上来的：建好之后要把它换到主位，否则它只是接在占位屏旁边的扩展屏，采它全是空白（见下面的 take_main）
        // 首建先等控制端把它要的尺寸报上来（见 `super::wait_first_size`）：这会儿照默认的 1080p 建，等尺寸到了
        // 还得撤掉重建一次——连接时那块一闪而过的 1920×1080 中间屏就是它。等超时了照样建默认的
        let waiting_first = filling.is_none() && super::wait_first_size(now);
        let wanted = can_create
            && !stopping
            && sessions
            && !waiting_first
            && (fill || standby.is_some() || lid);
        match (&filling, wanted) {
            // 照着现在看到的本机显示器建；读不到的话（没见过这样的，兜底）照着最近看到的，什么都没见过才是 1080p：
            // 有画面总比合上盖子之后黑屏强（见模块说明）
            (None, true) if retry_at.is_none_or(|t| now >= t) => {
                match VirtualDisplay::create(shape) {
                    // 注意：tracing 的宏里 `display` 是它自己的函数名，变量换个名字
                    Ok(vd) => {
                        let (w, h) = shape.pixels();
                        info!(
                            id = vd.id,
                            w,
                            h,
                            hidpi = shape.hidpi,
                            // 照着现在看到的本机显示器（不是的话是最近看到的、1080p）
                            seen = seen.is_some(),
                            lid_closed = lid,
                            standby = standby.is_some(),
                            "virtual display created"
                        );
                        // 预备着：镜像内建的显示器，本机、控制端都看不出来（见模块说明）
                        if let Some(b) = standby {
                            mirror(vd.id, b);
                        }
                        filling = Some(Filling {
                            display: vd,
                            _running: power::keep_running(),
                            born: now,
                            main_slot: None,
                            main_tries: 0,
                            main_retry: now + MAIN_FIRST,
                            main_done: None,
                        });
                        // 屏建出来了：往后尺寸变化照旧等稳定，首建那一段等待到此为止（见 `super::mark_built`）
                        super::mark_built();
                        retry_at = None;
                        bump();
                    }
                    Err(e) => {
                        warn!("{e:#}");
                        retry_at = Some(now + RETRY);
                    }
                }
            }
            (Some(_), false) => {
                // 本机的显示器回来了（又不用预备，例如用着电池、接上了显示器）：等它稳定了再撤；
                // 会话都结束了（也等过了重连）、要退出了：马上撤
                let settled = usable_since.is_some_and(|t| now.duration_since(t) >= SETTLE);
                if stopping || !(sessions || ready) || settled {
                    info!("removing the virtual display");
                    filling = None;
                    bump();
                }
            }
            // 开着盖子预备着，它却没在镜像（打开盖子时系统一般自己放回去；合着盖子时才建的就没有）：过一会儿放回去
            (Some(f), true) => match standby {
                Some(b) if mirrors(f.display.id) == 0 => {
                    let since = *unmirrored_since.get_or_insert(now);
                    if now.duration_since(since) >= SETTLE {
                        mirror(f.display.id, b);
                        unmirrored_since = None;
                        bump();
                    }
                }
                _ => unmirrored_since = None,
            },
            _ => {}
        }
        // 合上了盖子：桌面可能留在别人占着的主位上（系统换上的占位屏、远程管理自己生成的那块屏、重启之后系统记着的
        // 那块），自己的屏只是接在边上的扩展屏，采它只有一片空白——用户看到的就是"重启 Airhand 之后黑屏"。
        // 控制端连着的（或者除了自己没别的屏可用）就把它换到主位（见 take_main），窗口跟着回来，控制端就有画面了
        //
        // 换主位是改系统的显示器配置，系统自己也在改（把它加进来、撤掉内建屏、把内建屏记回主屏再撤掉）：两边的请求
        // 撞在一起时系统会把我们的丢掉（`Dropped config API request`）、并且让自己的配置一直等下去
        // （`Waiting for previous reconfig to complete`）——抬屏的意思落空，采到的还是空白。所以：建出来先等系统把
        // 自己那边做完（[`MAIN_FIRST`]）；内建屏还在列表里（合盖过渡期）先不抢（[`MAIN_GRACE`] 之后才不管它）；
        // 换放到后台线程（[`take_main_later`]），管理线程不等它；没换成退后一点再试（[`MAIN_RETRY`]）
        if let Some(f) = &mut filling {
            let mut done = None;
            if let Some((slot, since)) = &f.main_slot {
                match slot.load(Ordering::Acquire) {
                    0 if now.duration_since(*since) < MAIN_TIMEOUT => {}
                    // 系统那边的配置一直没做完：不陪它等了（后台线程自己会结束），退后一点再试
                    0 => {
                        warn!(
                            id = f.display.id,
                            "the system hasn't finished the last display configuration: not waiting any longer"
                        );
                        done = Some(2);
                    }
                    r => done = Some(r),
                }
            }
            if let Some(r) = done {
                f.main_slot = None;
                f.main_done = Some(now);
                if r == 1 {
                    info!(
                        id = f.display.id,
                        "the virtual display took the main position"
                    );
                    f.main_tries = MAIN_TRIES;
                    bump();
                } else {
                    f.main_tries = f.main_tries.saturating_add(1);
                    f.main_retry = now + MAIN_RETRY;
                }
            }
            let early = now.duration_since(f.born) < MAIN_FIRST;
            let late = now.duration_since(f.born) >= MAIN_GRACE;
            if lid
                && (fill || ready)
                && !f.busy()
                && f.main_tries < MAIN_TRIES
                && now >= f.main_retry
                && !early
                && (builtin.is_none() || late)
                && mirrors(f.display.id) == 0
                && !is_main(f.display.id)
            {
                f.main_slot = Some((take_main_later(f.display.id), now));
            }
        }
        // 自己在（合上了盖子、补着屏，不在镜像里）：系统换上的是它记着的模式，查一查（见模块说明）。开着盖子预备着
        // 的时候不查、不换：在镜像里换模式内建的显示器会一直撕裂
        // 刚建出来、刚换完主位的时候不改模式：换模式同样是改显示器配置，和系统还在排队的那一串撞上就会被丢掉
        // （见 [`MAIN_QUIET`]）。等它稳下来再查、再换
        let alone = filling.as_ref().filter(|f| {
            !f.quiet(now) && standby.is_none() && mirrors(f.display.id) == 0
        });
        match alone {
            None => mode_watch = None,
            Some(f) => {
                if mode_watch.as_ref().is_none_or(|w| w.id != f.display.id) {
                    mode_watch = Some(ModeWatch::new(f.display.id, now));
                }
                if let Some(w) = mode_watch.as_mut()
                    && w.due(now)
                {
                    follow_mode(&f.display, w);
                }
            }
        }
        if filling.is_none() && curtain.is_none() {
            // 没事可做了：退出（下一个会话加入、打开"不自动睡眠"时再启动）。台式机上预备不用管。
            // 在锁里看，免得和 join、set_ready、打开防窥错过
            let mut w = HUB.wants.lock().unwrap();
            let laptop = lid_state.is_some() && can_create;
            let now = Instant::now();
            if w.stopping || (!w.sessions(now) && !w.privacy(now) && !(w.ready && laptop)) {
                w.running = false;
                w.on = false;
                super::publish(&w);
                HUB.wake.notify_all();
                break;
            }
        }
        let starting = curtain.as_ref().is_some_and(|(c, _)| !c.ready());
        let period = if starting {
            STARTING
        } else if sessions || curtain.is_some() {
            WATCH
        } else {
            WATCH_READY
        };
        // 到了该查模式的时候就醒，不多等一轮（没有会话时一轮是 2 秒）
        let mode_due = mode_watch
            .as_ref()
            .and_then(|w| w.next)
            .map(|t| t.saturating_duration_since(Instant::now()));
        wait(mode_due.map_or(period, |d| d.min(period)));
    }
    info!("virtual display manager stopped");
}

/// 等 `period`，有人叫醒（会话加入、离开，要退出了）就提前回来
fn wait(period: Duration) {
    let mut w = HUB.wants.lock().unwrap();
    if !w.poked && !w.stopping {
        w = HUB
            .wake
            .wait_timeout_while(w, period, |w| !w.poked && !w.stopping)
            .unwrap()
            .0;
    }
    w.poked = false;
}

#[cfg(test)]
mod hz_tests {
    use super::*;

    #[test]
    fn the_refresh_rate_lands_on_a_registered_step() {
        assert_eq!(nearest_hz(120.0), 120.0);
        assert_eq!(nearest_hz(144.0), 120.0);
        assert_eq!(nearest_hz(90.0), 90.0);
        assert_eq!(nearest_hz(15.0), 60.0);
        assert_eq!(nearest_hz(70.0), 60.0);
        // 正好卡在两档中间：取高一档，和协议那边 `snap_fps(75) == 90` 对齐
        assert_eq!(nearest_hz(75.0), 90.0);
        // 帧率落在三档上，不足 60 的抬到 60
        *HZ_WANT.lock().unwrap() = HzWant { fps: 120, epoch: 1 };
        assert_eq!(wanted_hz(), 120.0);
        *HZ_WANT.lock().unwrap() = HzWant { fps: 15, epoch: 2 };
        assert_eq!(wanted_hz(), 60.0);
        // 90 落在 90 上，76 抬到 90
        *HZ_WANT.lock().unwrap() = HzWant { fps: 90, epoch: 3 };
        assert_eq!(wanted_hz(), 90.0);
        *HZ_WANT.lock().unwrap() = HzWant { fps: 76, epoch: 4 };
        assert_eq!(wanted_hz(), 90.0);
        *HZ_WANT.lock().unwrap() = HzWant::default();
        assert_eq!(wanted_hz(), HZ);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 真建虚拟显示器的测试一个一个来：同一个身份同时建两块会失败
    static HARDWARE: Mutex<()> = Mutex::new(());

    /// 测试时子进程（[`helper_command`]）的参数
    pub(super) const HELPER_ARGS: &str = "AIRHAND_TEST_VIRTUAL_DISPLAY_MODE";

    /// 测试时的子进程（见 [`helper_command`]）：没有参数的话什么也不做
    #[test]
    #[ignore = "the helper process of the tests that check modes"]
    fn mode_helper() {
        if let Ok(args) = std::env::var(HELPER_ARGS) {
            let args: Vec<String> = args.split_whitespace().map(String::from).collect();
            helper(&args);
        }
    }

    /// 子进程报告的模式：前后有别的输出（测试框架的）也找得到；不对的不算
    #[test]
    fn parses_the_helper_report() {
        let hidpi = Mode {
            points: (1512, 982),
            pixels: (3024, 1964),
        };
        let low = Mode {
            points: (1512, 982),
            pixels: (1512, 982),
        };
        let out = format!(
            "\nrunning 1 test\n{}\ntest mode_helper ... ok\n",
            report(low, hidpi)
        );
        assert_eq!(parse_report(&out), Some((low, hidpi)));
        assert_eq!(parse_report("running 1 test\n"), None);
        assert_eq!(parse_report(&format!("{REPORT} 1 2 3 4 5 6 7")), None);
        assert_eq!(parse_report(&format!("{REPORT} 1 2 3 4 5 6 7 x")), None);
        assert_eq!(low.to_string(), "1512x982 (1512x982 px)");
    }

    const HIDPI: Mode = Mode {
        points: (1470, 956),
        pixels: (2940, 1912),
    };
    const LOW: Mode = Mode {
        points: (1470, 956),
        pixels: (1470, 956),
    };
    /// issue #40：系统退回的第一个模式
    const FIRST: Mode = Mode {
        points: (800, 520),
        pixels: (800, 520),
    };

    /// 在 `watch.since` 之后 `at` 查完
    fn check(watch: &mut ModeWatch, at: Duration, modes: Option<(Mode, Mode)>) -> bool {
        watch.checked(watch.since + at, HIDPI, modes)
    }

    fn ms(ms: u64) -> Duration {
        Duration::from_millis(ms)
    }

    /// 合上盖子时系统换上了别的模式：马上换回来、重开采集，过一会儿再看一眼没被换掉就不再查
    #[test]
    fn switches_back_then_confirms() {
        let since = Instant::now();
        let mut w = ModeWatch::new(7, since);
        assert!(!w.due(since + ms(499)));
        assert!(w.due(since + MODE_FIRST));
        assert!(
            check(&mut w, ms(900), Some((FIRST, HIDPI))),
            "换过，要重开采集"
        );
        assert_eq!(w.next, Some(since + ms(900) + SETTLE));
        assert!(!check(&mut w, ms(3300), Some((HIDPI, HIDPI))));
        assert_eq!(w.next, None);
        assert_eq!(w.checks, 2);
    }

    /// 系统换上的就是要的：自己在了一会儿之后再确认一次（第一次可能查早了）
    #[test]
    fn confirms_once_settled() {
        let since = Instant::now();
        let mut w = ModeWatch::new(7, since);
        assert!(!check(&mut w, ms(900), Some((HIDPI, HIDPI))));
        assert!(w.next.is_some(), "还没过 SETTLE：再看一眼");
        // 查早了：系统之后才换上记着的 1x
        assert!(check(&mut w, ms(3300), Some((LOW, HIDPI))));
        assert!(w.next.is_some(), "换过：再看一眼");
        assert!(!check(&mut w, ms(5700), Some((HIDPI, HIDPI))));
        assert_eq!(w.next, None);
    }

    /// 两次之间系统自己换了模式：之前打开的采集也要重开
    #[test]
    fn notices_changes_between_checks() {
        let since = Instant::now();
        let mut w = ModeWatch::new(7, since);
        // 换不过去，照它现在的采集
        assert!(!check(&mut w, ms(900), Some((LOW, LOW))));
        assert!(
            check(&mut w, ms(3300), Some((HIDPI, HIDPI))),
            "系统自己换了"
        );
        assert_eq!(w.next, None);
    }

    /// 一直换不过去、子进程出错：最多查 MODE_CHECKS 次
    #[test]
    fn gives_up_after_a_few_checks() {
        let since = Instant::now();
        let mut w = ModeWatch::new(7, since);
        let mut at = MODE_FIRST;
        for i in 1..=MODE_CHECKS {
            let modes = (i != 2).then_some((LOW, LOW));
            check(&mut w, at, modes);
            assert_eq!(w.next.is_some(), i < MODE_CHECKS, "第 {i} 次");
            at += SETTLE;
        }
    }

    /// 照着本机的显示器：Retina 屏用 HiDPI（点），普通屏用像素；读不出物理尺寸时按 110 PPI 估
    #[test]
    fn shape_follows_the_local_display() {
        let retina = Shape::of((1440.0, 900.0), (2880, 1800), (286.9, 179.3));
        assert_eq!(
            retina,
            Shape {
                width: 1440,
                height: 900,
                hidpi: true,
                mm: (286.9, 179.3)
            }
        );
        assert_eq!(retina.pixels(), (2880, 1800));
        // 要的是 HiDPI 的模式，不是同样点数的 1x 的
        assert_eq!(
            retina.mode(),
            Mode {
                points: (1440, 900),
                pixels: (2880, 1800)
            }
        );
        let plain = Shape::of((1920.0, 1080.0), (1920, 1080), (0.0, 0.0));
        assert!(!plain.hidpi);
        assert_eq!(plain.pixels(), (1920, 1080));
        assert_eq!(plain.mode().points, plain.mode().pixels);
        assert!((plain.mm.0 - 443.3).abs() < 0.1, "{:?}", plain.mm);
        // 缩放过的 Retina 屏（"看起来像" 1470x956）
        let scaled = Shape::of((1470.0, 956.0), (2940, 1912), (300.0, 195.0));
        assert_eq!(
            (scaled.width, scaled.height, scaled.hidpi),
            (1470, 956, true)
        );
        // 竖着放的：显示模式是横着的，照桌面上的样子转过来
        assert_eq!(orient((2560u32, 1440u32), true), (1440, 2560));
        assert_eq!(orient((1440.0, 2560.0), true), (1440.0, 2560.0));
        assert_eq!(orient((286.0, 179.0), false), (286.0, 179.0));
    }

    /// 竖屏点宽不够：按比例把点宽抬到门槛上建 HiDPI，不再退回 1 倍（那样字只有横屏的三分之一大）
    #[test]
    fn hidpi_lifts_narrow_screens_up_to_the_minimum() {
        // iPhone Air 横着拿：2622x1206 像素 → 点 1310x602，点宽够，直接 HiDPI
        let landscape = Shape::fixed_hidpi(2622, 1206);
        assert!(landscape.hidpi);
        assert_eq!((landscape.width, landscape.height), (1310, 602));
        assert_eq!(landscape.pixels(), (2620, 1204));
        // 竖着拿：1260x2328 像素 → 减半只剩 630 点，抬到 716 点（实测这一档系统给 HiDPI，帧缓冲 1432x2644）
        let portrait = Shape::fixed_hidpi(1260, 2328);
        assert!(portrait.hidpi);
        assert_eq!((portrait.width, portrait.height), (716, 1322));
        assert_eq!(portrait.pixels(), (1432, 2644));
        // 抬的时候长宽比不变（画面不会变形）
        let want = 1260.0 / 2328.0;
        let got = portrait.width as f64 / portrait.height as f64;
        assert!((got - want).abs() < 0.01, "{got} vs {want}");
        // 刚好踩在门槛上的不动：1432 像素 → 716 点
        let exact = Shape::fixed_hidpi(1432, 2000);
        assert!(exact.hidpi);
        assert_eq!((exact.width, exact.height), (716, 1000));
    }

    /// 抬上门槛会超 4K 的极端长条屏宁可退回 1 倍：手机硬解不动
    #[test]
    fn hidpi_gives_up_when_lifting_would_exceed_4k() {
        // 点宽 400 → 要抬 1.79 倍，长边 2622 点抬到 4700 点以上，超 4K
        let tall = Shape::fixed_hidpi(800, 5244);
        assert!(!tall.hidpi);
        assert_eq!((tall.width, tall.height), (800, 5244));
        assert_eq!(tall.pixels(), (800, 5244));
    }

    /// 序列号按规格派生：同一规格一直一样（macOS 记住排列），规格一变就换一个（不然旧那块记着的
    /// 1 倍模式会一直套在新屏上，要 HiDPI 也只给 1 倍）
    #[test]
    fn serial_follows_the_shape() {
        let a = Shape::fixed_hidpi(2622, 1206);
        let b = Shape::fixed_hidpi(2622, 1206);
        let c = Shape::fixed_hidpi(2268, 5244);
        assert_eq!(serial_of(a), serial_of(b));
        assert_ne!(serial_of(a), serial_of(c));
        assert_ne!(serial_of(a), 0);
        assert_ne!(serial_of(a), 1, "别落在早先记着 1 倍模式的那个身份上");
        // 同一块点数的屏，HiDPI 与 1 倍是不同的身份
        let plain = Shape::fixed(a.pixels().0, a.pixels().1);
        assert_ne!(serial_of(a), serial_of(plain));
    }

    /// 直接读显示模式（熄着屏的也读得到）：亮着的显示器读出来和显示器列表里的一样
    #[test]
    fn reads_shapes_like_the_display_list() {
        for d in macos::displays() {
            // 本进程的虚拟显示器读不到显示模式；转过的显示器列表里的像素没转
            if pixels(d.id).is_some() || objc2_core_graphics::CGDisplayRotation(d.id) != 0.0 {
                continue;
            }
            let mm = CGDisplayScreenSize(d.id);
            let listed = Shape::of(
                (d.points_w, d.points_h),
                (d.width, d.height),
                (mm.width, mm.height),
            );
            assert_eq!(shape_of(d.id), Some(listed), "{d:?}");
        }
    }

    /// 合着盖子时内建的显示器不算；补屏的虚拟显示器自己也不算
    #[test]
    fn closed_lid_hides_the_built_in_display() {
        let online = macos::online_displays();
        let ids: Vec<_> = online.iter().map(|d| d.id).collect();
        let builtin: Vec<_> = online
            .iter()
            .filter(|d| d.builtin)
            .map(|d| d.id)
            .collect();
        assert_eq!(usable_displays(&online, None, false), ids);
        let closed = usable_displays(&online, None, true);
        assert!(closed.iter().all(|id| !builtin.contains(id)));
        if let Some(&first) = ids.first() {
            assert!(!usable_displays(&online, Some(first), false).contains(&first));
        }
    }

    /// 建一块虚拟显示器，看它出现在显示器列表里、大小对；丢掉之后没了。会在本机多出一块显示器（2 秒）。
    /// `cargo test --lib creates_a_virtual_display -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn creates_a_virtual_display() {
        let _one = HARDWARE.lock().unwrap_or_else(|e| e.into_inner());
        assert!(usable(), "这个 macOS 上建不了虚拟显示器");
        let shape = Shape {
            width: 1280,
            height: 800,
            hidpi: true,
            mm: (286.0, 179.0),
        };
        let vd = VirtualDisplay::create(shape).expect("建虚拟显示器");
        let id = vd.id;
        std::thread::sleep(Duration::from_millis(500));
        let listed = macos::displays().into_iter().find(|d| d.id == id);
        println!("{listed:#?}");
        let d = listed.expect("虚拟显示器不在列表里");
        assert_eq!((d.width, d.height), (2560, 1600));
        assert_eq!((d.points_w, d.points_h), (1280.0, 800.0));
        assert!(macos::online_display_ids().contains(&id));
        std::thread::sleep(Duration::from_millis(1500));
        drop(vd);
        std::thread::sleep(Duration::from_millis(500));
        assert!(!macos::online_display_ids().contains(&id), "丢掉之后还在");
        assert_eq!(pixels(id), None);
    }

    /// 控制端改帧率时换刷新率不用重建屏：同一块屏逐档切过去，读回都是那一档，displayID 也不变。
    /// 用户在 系统设置 → 显示器 里自己挑的档不被覆盖（`epoch` 没变就不动）。
    /// `cargo test --lib changes_the_refresh_rate_in_place -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn changes_the_refresh_rate_in_place() {
        let _one = HARDWARE.lock().unwrap_or_else(|e| e.into_inner());
        assert!(usable(), "这个 macOS 上建不了虚拟显示器");
        let shape = Shape {
            width: 1280,
            height: 800,
            hidpi: true,
            mm: (286.0, 179.0),
        };
        let mut vd = VirtualDisplay::create(shape).expect("建虚拟显示器");
        let id = vd.id;
        std::thread::sleep(Duration::from_millis(300));
        for hz in [120u8, 75, 50, 90, 60] {
            set_quality(hz);
            vd.sync_refresh_rate();
            println!("要 {hz} Hz，现在是 {} Hz，displayID 还是 {}", vd.hz, vd.id);
            assert_eq!(vd.id, id, "换刷新率不该换掉这块屏");
            assert!(
                (vd.hz - f64::from(hz)).abs() < 0.5,
                "{hz} Hz 没切过去，还是 {} Hz",
                vd.hz
            );
            std::thread::sleep(Duration::from_millis(300));
        }
        *HZ_WANT.lock().unwrap() = HzWant::default();
        std::thread::sleep(Duration::from_millis(300));
    }

    /// 预备：照着内建的显示器建一块，镜像它；显示器列表里看不到它，内建的显示器大小不变。本机屏幕会闪一下。
    /// `cargo test --lib mirrors_the_built_in_display -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn mirrors_the_built_in_display() {
        let _one = HARDWARE.lock().unwrap_or_else(|e| e.into_inner());
        let Some(builtin) = macos::online_displays()
            .into_iter()
            .find(|d| d.builtin)
            .map(|d| d.id)
        else {
            println!("没有内建的显示器");
            return;
        };
        let before = macos::displays();
        let vd = VirtualDisplay::create(shape_of(builtin).expect("内建的显示器的样子"))
            .expect("建虚拟显示器");
        mirror(vd.id, builtin);
        std::thread::sleep(Duration::from_millis(1000));
        assert_eq!(CGDisplayMirrorsDisplay(vd.id), builtin);
        let during = macos::displays();
        println!("{during:#?}");
        assert_eq!(during, before, "镜像时显示器列表、内建显示器的大小都不该变");
        drop(vd);
        std::thread::sleep(Duration::from_millis(500));
    }

    /// issue #40：系统记着的是 1x 的模式的话，照 HiDPI 建的虚拟显示器自己在的时候（合上盖子之后）也是 1x 的；子进程
    /// 换回来，系统也记住了。合上盖子换成"自己在"：把它拿出镜像（系统可能照它记着的放进了镜像）。会在本机多出一块
    /// 显示器、闪几下（10 秒左右）。
    /// `cargo test --lib fixes_the_mode_macos_remembered -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn fixes_the_mode_macos_remembered() {
        let _one = HARDWARE.lock().unwrap_or_else(|e| e.into_inner());
        assert!(usable(), "这个 macOS 上建不了虚拟显示器");
        let shape = Shape {
            width: 1280,
            height: 800,
            hidpi: true,
            mm: (286.0, 179.0),
        };
        let want = shape.mode();
        let low = Mode {
            points: want.points,
            pixels: want.points,
        };
        let alone = || {
            let vd = VirtualDisplay::create(shape).expect("建虚拟显示器");
            std::thread::sleep(Duration::from_millis(1000));
            if CGDisplayMirrorsDisplay(vd.id) != 0 {
                mirror(vd.id, 0);
                std::thread::sleep(Duration::from_millis(1000));
            }
            assert_eq!(CGDisplayMirrorsDisplay(vd.id), 0, "拿不出镜像");
            vd
        };
        // 弄成用户那边的样子：系统记着 1x 的
        let vd = alone();
        assert_eq!(check_mode(vd.id, low).expect("换成 1x").1, low);
        drop(vd);
        std::thread::sleep(Duration::from_millis(1000));
        // 照 HiDPI 建，系统换上的是记着的 1x；换回来
        let vd = alone();
        let (before, after) = check_mode(vd.id, want).expect("换回 HiDPI");
        println!("{before} -> {after}");
        assert_eq!(before, low, "系统没换上记着的 1x（复现不了）");
        assert_eq!(after, want);
        drop(vd);
        std::thread::sleep(Duration::from_millis(1000));
        // 系统记住了：再建直接是 HiDPI 的
        let vd = alone();
        let (before, _) = check_mode(vd.id, want).expect("看模式");
        assert_eq!(before, want, "系统没记住换回来的");
        drop(vd);
        std::thread::sleep(Duration::from_millis(500));
    }
}
