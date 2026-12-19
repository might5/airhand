//! 管理虚拟显示器的线程（Windows）：每一轮看一眼现在的样子，按 [`Plan`] 走一步（见 `super::plan`）。
//!
//! 有会话的时候第一个会话加入时启动，进程退出时（[`super::shutdown`]）恢复原样再结束。改显示设置、启用停用设备
//! 都要几百毫秒到几秒，放在自己的线程上，不挡会话的任务；改完了告诉会话（`Hub::displays`），
//! 会话马上重新列出显示器，不等定时检查。

use std::time::{Duration, Instant};

use tracing::{info, warn};

use super::block::Blocker;
use super::plan::{Plan, Step, Wants};
use super::{HUB, Mode, device, fail, topology};
use crate::host::desktop;

/// 有事的时候多久看一次（启用之后等它出来、改完设置之后看结果）
const BUSY: Duration = Duration::from_millis(500);
/// 有会话的时候多久看一次（发现显示器关了电源）
const WATCH: Duration = Duration::from_secs(1);
/// 没事的时候多久看一次（有会话加入、开关防窥都会马上叫醒它）
const IDLE: Duration = Duration::from_secs(30);
/// 启用之后这么久虚拟显示器还没出来，防窥就算失败
const APPEAR: Duration = Duration::from_secs(15);
/// 查不到显示设置时，先这么多次每 [`BUSY`] 再看一次，之后每 5 秒
const LOOK_TRIES: u32 = 10;
/// 连着这么多轮都要"只留虚拟显示器"（改不成，或者改完了又被放回去），防窥就算失败
const MAX_FAILURES: u32 = 4;
/// 换尺寸时为了把新尺寸塞进驱动的模式表，把虚拟显示器重启几次（同一版尺寸最多这么多次：驱动不认就是真不认）
const MAX_RELOADS: u32 = 2;

pub(super) fn spawn() {
    if let Err(e) = std::thread::Builder::new()
        .name("airhand-virtual-display".into())
        .spawn(run)
    {
        warn!("can't start the virtual display manager: {e}");
        let mut w = HUB.wants.lock().unwrap();
        w.running = false;
    }
}

fn bump() {
    HUB.displays.send_modify(|g| *g = g.wrapping_add(1));
}

fn run() {
    info!("virtual display manager started");
    let mut plan = Plan::new(device::was_isolated());
    let mut blocker: Option<Blocker> = None;
    let mut enabled_at: Option<Instant> = None;
    let mut failures = 0u32;
    // 连着几次查不到显示设置了
    let mut look_failures = 0u32;
    // 最近看到的本机主显示器的分辨率：没人报视口尺寸时虚拟显示器用一样的
    let mut mode = Mode::default();
    // 虚拟显示器现在应用着的尺寸（`None`：刚启用 / 还没设过）：和想要的尺寸不一样就热切（见 `Step::Idle`）
    let mut mode_applied: Option<Mode> = None;
    // 为了换尺寸重启过几次虚拟显示器，那次换的是哪一版尺寸
    let mut reloads = 0u32;
    let mut reload_for: Option<Mode> = None;
    loop {
        let now = Instant::now();
        let (wants, stopping) = {
            let w = HUB.wants.lock().unwrap();
            let wants = Wants {
                privacy: w.privacy(now),
                sessions: w.sessions(now),
            };
            (wants, w.stopping)
        };
        // 要退出了：什么都不要了，恢复原样
        let wants = if stopping { Wants::default() } else { wants };
        if wants.privacy && blocker.is_none() {
            blocker = Some(Blocker::start());
        } else if !wants.privacy {
            blocker = None;
        }
        desktop::follow();
        let facts = device::enabled().and_then(topology::facts);
        let facts = match facts {
            Ok(f) => {
                look_failures = 0;
                f
            }
            Err(e) => {
                look_failures += 1;
                if look_failures == 1 || look_failures.is_multiple_of(LOOK_TRIES) {
                    warn!("can't look at the displays: {e:#}");
                }
                // 设备没了（例如刚在卸载时删掉了）：不再管了，下一个会话加入时重新看能不能用
                if stopping || !device::usable() {
                    break;
                }
                // 插拔显示器的那一下常常查不到（实测拔掉 HDMI 时 `ERROR_GEN_FAILURE`），马上就好：很快再看，
                // 不然补屏要晚好几秒。一直查不到就慢下来
                wait(if look_failures < LOOK_TRIES {
                    BUSY
                } else {
                    Duration::from_secs(5)
                });
                continue;
            }
        };
        if facts.physical_active
            && !plan.isolated
            && let Some(m) = topology::primary_mode()
        {
            mode = m;
        }
        // 控制端开着自适应分辨率、报上来了视口尺寸：虚拟显示器照它的尺寸建（和 macOS 的 `mac::set_shape`
        // 同一个口径，见 `super::wanted_size`——稳定、冷却、首建都在里面判）。没人报、或者还没稳定下来
        // （返回的是上一次在用的尺寸）就照本机主显示器来
        let target = match super::wanted_size(now) {
            Some((w, h, _scale)) => Mode {
                width: w,
                height: h,
                hz: mode.hz,
            },
            None => mode,
        };
        let step = plan.step(wants, &facts, now);
        // 首建先等控制端把尺寸报上来（见 `super::wait_first_size`）：直接按它建，省掉"先建一块 1920×1080
        // 再撤掉重来"那一轮。等不到（关着自适应的老控制端）就照默认的建
        if step == Step::Enable && super::wait_first_size(now) {
            wait(BUSY);
            continue;
        }
        let mut busy = true;
        match step {
            Step::Idle => {
                busy = false;
                failures = 0;
                if facts.virtual_active {
                    // 这一波会话的屏建出来了：往后尺寸变化照旧等稳定（见 `super::mark_built`）
                    super::mark_built();
                    // 屏已经自己走到要的尺寸了（刚重启过驱动、或者 Windows 跟着换了模式）：
                    // 这就是"实际生效"，认下来再告诉会话，控制端不用等 2 秒那一轮才认出尺寸
                    if mode_applied != Some(target)
                        && topology::virtual_size() == Some((target.width, target.height))
                    {
                        mode_applied = Some(target);
                        super::mark_size_applied();
                        // 尺寸真的到位了：立刻让会话重列显示器，控制端的过场就等这一声
                        bump();
                    }
                    // 想要的尺寸和现在的不一样（控制端拖了窗口、转了屏）：虚拟显示器跟着热切，
                    // 和 macOS 的 `mac::set_shape` 同一个口径
                    if mode_applied != Some(target) {
                        if reload_for != Some(target) {
                            reload_for = Some(target);
                            reloads = 0;
                        }
                        // 先按现在这块屏直接切：设置文件里本来就列着这个尺寸的话一步到位
                        match topology::apply_mode(target) {
                            Ok(true) => {
                                mode_applied = Some(target);
                                // 真换过一次尺寸：冷却期从现在算（见 `super::mark_size_applied`）
                                super::mark_size_applied();
                                // 热切是一步到位的：尺寸变了就立刻让会话重列（`bump`），
                                // 控制端按那版尺寸认出"实际生效"才收过场，不用等 2 秒那一轮
                                bump();
                            }
                            // 虚拟显示器不在桌面上：下一轮再说
                            Ok(false) => {}
                            Err(e) if reloads >= MAX_RELOADS => {
                                // 重启过几次驱动还是给不出这个尺寸：认了，别一直折腾显示器
                                warn!("{e:#}, keeping {}×{}", target.width, target.height);
                                mode_applied = Some(target);
                            }
                            Err(e) => {
                                // 驱动只在启用的时候读设置文件（见 `super::device`）：把新尺寸写进去、
                                // 把设备重启一遍，下一轮按新尺寸重新接上桌面
                                reloads += 1;
                                info!(
                                    "{e:#}, reloading the virtual display to add {}×{}",
                                    target.width, target.height
                                );
                                match reload(target) {
                                    Ok(()) => {
                                        enabled_at = Some(now);
                                        mode_applied = None;
                                        bump();
                                    }
                                    Err(e) => {
                                        // 起不来了：认了，等下一轮重新走启用（本机的显示器该恢复就恢复）
                                        warn!("{e:#}");
                                        mode_applied = Some(target);
                                    }
                                }
                            }
                        }
                    }
                }
            }
            Step::Wait => {
                // 不是这里启用的（进程启动之前就启用着）：从现在算起
                let since = *enabled_at.get_or_insert(now);
                if wants.privacy && now.duration_since(since) > APPEAR {
                    fail("the virtual display didn't show up".into());
                }
            }
            Step::Enable => {
                // 首选分辨率就是控制端要的尺寸：屏一出来就是对的，不用先建一块再切
                info!(?target, "enabling the virtual display");
                if let Err(e) = device::write_settings(target) {
                    warn!("{e:#}");
                }
                match device::set_enabled(true) {
                    Ok(()) => {
                        enabled_at = Some(now);
                        mode_applied = None;
                        bump();
                    }
                    Err(e) => {
                        warn!("{e:#}");
                        if wants.privacy {
                            fail(crate::host::capture::wire_detail(&e));
                        }
                    }
                }
            }
            Step::Disable => {
                info!("disabling the virtual display");
                match device::set_enabled(false) {
                    Ok(()) => {
                        enabled_at = None;
                        bump();
                    }
                    Err(e) => {
                        warn!("{e:#}, trying again in a moment");
                        plan.disable_failed(Instant::now());
                    }
                }
            }
            // 停用刚失败过：等着再试（要退出了也等：不然虚拟显示器就留在桌面上了）
            Step::Backoff => {}
            Step::Isolate => {
                info!("privacy mode: only the virtual display stays on the desktop");
                // 先记下来：改到一半进程没了，下次启动按它恢复
                device::set_isolated(true);
                // 连着好几次都没改成（报错，或者改完了 Windows 又把本机的显示器放回了桌面）：算失败
                failures += 1;
                let r = topology::isolate();
                if r.is_ok() {
                    plan.isolated = true;
                    // 撤显示器这一下可能把虚拟显示器的模式改了：下一轮照想要的尺寸重对一遍
                    mode_applied = None;
                    bump();
                }
                if let Err(e) = &r {
                    warn!("{e:#}");
                }
                // 改成了的这一次先不算：下一轮看它留没留住
                let give_up = match &r {
                    Err(_) => failures >= MAX_FAILURES,
                    Ok(()) => failures > MAX_FAILURES,
                };
                if give_up {
                    fail(match r {
                        Err(e) => crate::host::capture::wire_detail(&e),
                        Ok(()) => "Windows keeps putting the local displays back".into(),
                    });
                }
            }
            Step::Prune => {
                // 不记进注册表（不是防窥）：进程意外退出之后停用虚拟显示器就够了，Windows 记着的设置没动过
                info!(
                    "the local display was unplugged but is still on the desktop, leaving only the virtual display"
                );
                match topology::isolate() {
                    Ok(()) => {
                        mode_applied = None;
                        bump();
                    }
                    Err(e) => warn!("{e:#}"),
                }
            }
            Step::Restore => {
                info!("restoring the local displays");
                if let Err(e) = topology::restore() {
                    // 没关系：停用虚拟显示器的时候 Windows 已经把本机的显示器放回去了
                    info!("{e:#}");
                }
                plan.isolated = false;
                device::set_isolated(false);
                bump();
            }
        }
        // 只留着虚拟显示器、本机的显示器都撤下了，才算开着
        {
            let mut w = HUB.wants.lock().unwrap();
            let on = plan.isolated && step == Step::Idle && w.privacy(now);
            if w.on != on {
                w.on = on;
                if on {
                    info!("privacy mode is on");
                }
            }
            super::publish(&w);
            if stopping && step == Step::Idle {
                break;
            }
        }
        let period = if busy {
            BUSY
        } else if wants.privacy || wants.sessions || facts.enabled {
            WATCH
        } else {
            IDLE
        };
        wait(period);
    }
    drop(blocker);
    let mut w = HUB.wants.lock().unwrap();
    w.running = false;
    w.on = false;
    w.usable = device::usable();
    super::publish(&w);
    HUB.wake.notify_all();
    info!("virtual display manager stopped");
}

/// 让驱动重新读一遍设置文件：停用再启用（电模表只在启用时读，见 `super::device`）
///
/// 停用之后 Windows 还要收拾一会儿，紧接着启用常常报设备不在：等一下再试，试几次都不行才算失败
fn reload(mode: Mode) -> anyhow::Result<()> {
    device::write_settings(mode)?;
    device::set_enabled(false)?;
    let mut last = None;
    for attempt in 0..3 {
        if attempt > 0 {
            std::thread::sleep(Duration::from_millis(300));
        }
        match device::set_enabled(true) {
            Ok(()) => return Ok(()),
            Err(e) => last = Some(e),
        }
    }
    Err(last.expect("at least one attempt"))
}

/// 等 `period`，有人叫醒（会话加入、离开，开关防窥，要退出了）就提前回来
fn wait(period: Duration) {
    let mut w = HUB.wants.lock().unwrap();
    if w.stopping {
        // 要退出了：只差恢复原样那几步，不等太久（出了错也不空转）
        drop(w);
        std::thread::sleep(Duration::from_millis(200));
        return;
    }
    if !w.poked {
        w = HUB
            .wake
            .wait_timeout_while(w, period, |w| !w.poked && !w.stopping)
            .unwrap()
            .0;
    }
    w.poked = false;
}

/// 进程启动时、卸载时：上次没恢复的恢复掉（停用虚拟显示器；撤下过本机的显示器的话按 Windows 记着的设置恢复）
pub(super) fn recover() {
    desktop::follow();
    match device::enabled() {
        Ok(true) => {
            info!("the virtual display was left enabled, disabling it");
            if let Err(e) = device::set_enabled(false) {
                warn!("{e:#}");
            }
        }
        Ok(false) => {}
        Err(e) => warn!("{e:#}"),
    }
    if device::was_isolated() {
        info!("the local displays were left off by privacy mode, restoring them");
        if let Err(e) = topology::restore() {
            warn!("{e:#}");
        }
        device::set_isolated(false);
    }
}
