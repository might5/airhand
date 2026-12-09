//! macOS 系统自带的屏幕投递进程 replayd（launchd 的 `com.apple.replayd`，与 Airhand 同用户）。
//!
//! ScreenCaptureKit 采到的画面是由它递给客户端的。它内部的投递队列句柄坏掉之后，**所有** SCK 客户端都静默收不到
//! 帧，而流本身不报错、`next()` 只是一直超时——采集看起来"什么都对，就是不交画面"。系统日志里是
//! `SCRemoteQueue_EnqueueSampleBuffer: Cannot Enqueue on an invalid remoteQueue 0x0`。
//!
//! 实测把它杀掉之后 launchd 会拉起一个新进程，出帧立刻恢复（探针 6 秒 0 帧 → 182 帧），Airhand 的画面跟着回来。
//! 代价是这个用户身上所有的屏幕录制、投屏连接一起断约 2 秒（包括系统自己的屏幕共享，以及同一台机器上别的 SCK
//! 客户端），所以不能当成常规手段：每进程生命周期最多 [`MAX_RESTARTS`] 次，两次之间至少隔 [`QUIET`]。
//! 用完了就只剩换一块虚拟显示器（见 `super::virtual_display::rebuild`）这一条路。

use std::time::{Duration, Instant};

use anyhow::{Result, anyhow, bail};
use tracing::{info, warn};

/// 每进程生命周期最多重启这么多次
const MAX_RESTARTS: u32 = 3;
/// 两次重启之间至少隔这么久（换来的新进程要时间跑稳，太勤只会把画面反复打断）
const QUIET: Duration = Duration::from_secs(60);
/// 杀掉之后等新进程起来最多等这么久（等到了还要再给它 [`SETTLE`] 稳一下）
const WAIT: Duration = Duration::from_secs(3);
/// 新进程起来之后再等这么久才回去重建采集流：太早建流，可能建在还没准备好的进程上，白搭一次
const SETTLE: Duration = Duration::from_millis(300);

/// 重启了多少次、上次尝试是什么时候、上次真正换上是什么时候
struct Budget {
    times: u32,
    last: Option<Instant>,
    /// 上一次**成功**换上的时刻：多路采集、或按钮连点时，用来认出"刚刚已经换过了"（见 [`fresh`]）
    done: Option<Instant>,
}

static BUDGET: std::sync::Mutex<Budget> = std::sync::Mutex::new(Budget {
    times: 0,
    last: None,
    done: None,
});

/// `replayd` 现在的 pid（没在跑时为 `None`）
fn pid() -> Option<u32> {
    let out = std::process::Command::new("/usr/bin/pgrep")
        .arg("-x")
        .arg("replayd")
        .output()
        .ok()?;
    String::from_utf8_lossy(&out.stdout)
        .split_whitespace()
        .next()?
        .parse()
        .ok()
}

/// 还能重启几次
pub(super) fn left() -> u32 {
    MAX_RESTARTS.saturating_sub(BUDGET.lock().unwrap().times)
}

/// [`QUIET`] 之内刚**成功**换过：别的地方（另一路采集、连点的按钮）已经动过一次，这次不必再动，
/// 也说明"重启 replayd"这一环没失败，调用方不该再往换屏那一步走
pub(super) fn fresh() -> bool {
    BUDGET
        .lock()
        .unwrap()
        .done
        .is_some_and(|t| t.elapsed() < QUIET)
}

/// 发信号让它退出（`-x`：只认进程名完全匹配的，不碰名字里带 replayd 的别的进程）。
///
/// 必须用 `pkill -9`，不能用 `killall`：macOS 的 `killall` 把 `-x` 当成**信号名**解析，报
/// `killall: unknown signal x`、退出码 1，一个信号都没发出去，整条自愈链就卡死在第一步（画面照样黑着）。
/// 用 `-9` 是因为它由 launchd 托管、不保证会自己退，强杀之后再让 launchd 拉起新进程
fn kill() -> Result<()> {
    let status = std::process::Command::new("/usr/bin/pkill")
        .args(["-9", "-x", "replayd"])
        .status()
        .map_err(|e| anyhow!("running pkill: {e}"))?;
    if status.success() {
        return Ok(());
    }
    // 没在跑（退出码 1）也算成功：下面重建采集流时系统会按需拉起
    match pid() {
        None => Ok(()),
        Some(pid) => bail!("killing replayd failed ({status}), it is still {pid}"),
    }
}

/// 重启 `replayd`，返回换上的新 pid（系统还没拉起新的时为 `None`，采集流重建时它会被拉起）。
///
/// 额度用完了、或者离上次重启还不到 [`QUIET`] 时**什么都不做**，直接报错，让调用方退到换屏那条路（见模块说明）
pub(super) fn restart() -> Result<Option<u32>> {
    {
        let mut b = BUDGET.lock().unwrap();
        if b.times >= MAX_RESTARTS {
            bail!("replayd has already been restarted {MAX_RESTARTS} times");
        }
        if let Some(t) = b.last
            && t.elapsed() < QUIET
        {
            bail!(
                "replayd was restarted {}s ago, waiting {}s",
                t.elapsed().as_secs(),
                (QUIET - t.elapsed()).as_secs()
            );
        }
        // 先记上：真的发信号了就算用掉一次，即使后面等新进程时超时
        b.times += 1;
        b.last = Some(Instant::now());
    }
    let before = pid();
    info!(
        ?before,
        "restarting replayd: the system stopped delivering frames"
    );
    kill()?;
    // 等 launchd 拉起新的（pid 变了、或者干脆还没有）。还没拉起也不算失败：重建采集流时系统会拉起
    let started = Instant::now();
    let mut after = None;
    while started.elapsed() < WAIT {
        match pid() {
            Some(p) if Some(p) != before => {
                after = Some(p);
                break;
            }
            _ => std::thread::sleep(Duration::from_millis(50)),
        }
    }
    match after {
        Some(p) => {
            info!(pid = p, "replayd restarted");
            BUDGET.lock().unwrap().done = Some(Instant::now());
            // 让它跑稳一点再建流
            std::thread::sleep(SETTLE);
        }
        None => warn!("replayd hasn't come back yet, it will be started with the capture"),
    }
    Ok(after)
}
