//! 远程解锁本机屏幕（见 `airhand_proto::session` 的"远程解锁"）：控制端连上来、屏幕还锁着的时候，
//! 用控制端给的密码投一组键击给锁屏界面，再核对屏幕是不是真的解开了。
//!
//! ## 为什么投完还要核对
//!
//! macOS 的锁屏密码框开着 Secure Input：这期间别的进程发的事件会被静默丢掉（返回成功，只是没人收到）。
//! 发完就当解锁成功的话，控制端会以为解开了，接着在锁屏界面上一通乱点。所以投完要等到
//! [`SCREEN_LOCKED`] 变成"没锁"才算成功，等到 [`VERIFY`] 还没变就是失败（超时）。
//!
//! ## 投的是什么
//!
//! 密码当一段 Unicode 文字投（[`InputEvent::Text`]），回车当普通按键投（[`InputEvent::Key`]）：锁屏界面
//! 的密码框本来就接收键击，和本机的人手输没有区别。不用鼠标点密码框——被控端可能接着虚拟显示器，
//! 焦点在哪个屏上说不准。
//!
//! ## 哪些平台能解
//!
//! * macOS：用户会话的锁屏（屏幕保护要密码也算）。登录界面（还没登录任何用户）不算：那时 Airhand 不在
//!   用户的会话里，投的键击到不了；
//! * Windows：锁屏、登录界面都行（安装版以 SYSTEM 身份运行在用户的会话里，见 `host::desktop`），
//!   但 UAC 确认框之类的安全桌面也算"输入桌面是 Winlogon"，投进去的密码只是白试一次；
//! * Linux：不支持（X11 的锁屏程序会把 XTEST 吞掉，要改成 uinput 才行，见方案文档）。

use std::sync::LazyLock;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use airhand_proto::session::{DisplayInfo, InputEvent, UnlockFailure};
use tracing::{debug, warn};

use super::input::InjectorThread;

/// 一个锁屏周期里最多试几次。用完了要本机的人解锁一次才算重新开始（见 `session::Desktop::check_lock`）：
/// 控制端一直试下去会把被控端锁死（Windows 的账户锁定策略、macOS 的输错等待）
pub(super) const MAX_TRIES: u8 = 3;

/// 投完键击之后等屏幕解开的时间。锁屏界面校验密码一般几百毫秒，
/// 5 秒还没解开基本就是没投进去（Secure Input）或者密码不对
const VERIFY: Duration = Duration::from_secs(5);

/// 正在等结果时多久看一次屏幕解开没有
pub(super) const POLL: Duration = Duration::from_millis(200);

/// 屏幕锁着没有（见模块说明）。`None`：这个平台判断不了，也就不做远程解锁
pub(super) fn screen_locked() -> Option<bool> {
    #[cfg(target_os = "macos")]
    {
        super::macos::screen_locked()
    }
    #[cfg(windows)]
    {
        // 输入桌面是 Winlogon 就算锁着（锁屏、登录界面，还有 UAC 确认框）
        Some(super::desktop::input_is_secure())
    }
    #[cfg(target_os = "linux")]
    {
        None
    }
}

/// 这平台能不能远程解锁屏幕
pub(super) fn supported() -> bool {
    screen_locked().is_some()
}

/// 本机允许控制端远程解锁（config.toml 的 `auto_unlock`）。启动时按配置文件，
/// 托盘菜单里切换的马上生效（[`set_auto_unlock`]），不用重新启动
static ALLOWED: LazyLock<AtomicBool> =
    LazyLock::new(|| AtomicBool::new(crate::config::settings().auto_unlock));

/// 现在允不允许远程解锁，而且这个平台做得到（见 [`supported`]）
pub(crate) fn auto_unlock() -> bool {
    ALLOWED.load(Ordering::Acquire) && supported()
}

/// 改成允许 / 不允许（保存进 config.toml 的是调用的一方，见 `host::set_auto_unlock`）
pub(crate) fn set_auto_unlock(on: bool) {
    ALLOWED.store(on, Ordering::Release);
}

/// 唤醒屏幕之后先歇这么久再动密码框：屏幕刚亮起来的时候锁屏界面才刚开始画
#[cfg(target_os = "macos")]
const WAKE_SETTLE: Duration = Duration::from_millis(400);
#[cfg(not(target_os = "macos"))]
const WAKE_SETTLE: Duration = Duration::from_millis(700);

/// 最多等密码框出现多久。等不到就照投一次（总比一声不吭强，交给下面的超时判定）
const FIELD_WAIT: Duration = Duration::from_millis(2500);

/// 密码框出现之后再压一小拍，让焦点落稳
const FOCUS_SETTLE: Duration = Duration::from_millis(120);

/// 超时之后补一次回车，再多等这么久（见 [`Pending::retry_enter`]）
const RETRY: Duration = Duration::from_secs(2);

/// 正在等结果的一次解锁
///
/// 密码不再是一拿到就投：唤醒屏幕 → 等锁屏把密码框画出来并给上焦点 → 才把键击交给注入线程
/// （见 [`password_field_ready`]）。原来的写法是唤醒的同一瞬间就投，屏幕还没亮、密码框还没出现，
/// 键击落到空处，控制端那边就表现为"投了但没解开，要手动点重试"。
pub(super) struct Pending {
    /// 这次要投的密码
    text: String,
    /// 密码之后补一个回车
    submit: bool,
    /// 投了几次（第一轮 + 补的一次回车）
    stage: Stage,
    /// 最早什么时候投：唤醒之后先给系统一点时间
    not_before: Instant,
    /// 等密码框最多等到这一刻
    field_by: Instant,
    /// 投完之后等到这一刻还没解开就报超时
    deadline: Instant,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Stage {
    /// 还没投，正在等密码框
    Waiting,
    /// 已经投过密码，在等解锁
    Sent,
    /// 投过密码没解开，补了一次回车，再等一回
    Retried,
}

impl Pending {
    /// 把这一批键击交给注入线程
    fn inject(
        &self,
        injector: &mut InjectorThread,
        displays: &[DisplayInfo],
        events: Vec<InputEvent>,
    ) {
        injector.handle(events, displays);
    }

    /// 密码键击：密码当一段文字投，回车当普通按键投（见模块说明）
    fn password_events(&self) -> Vec<InputEvent> {
        let mut events = vec![InputEvent::Text {
            text: self.text.clone(),
        }];
        if self.submit {
            events.extend(enter_events());
        }
        events
    }
}

/// 回车：按下 + 抬起
fn enter_events() -> [InputEvent; 2] {
    [true, false].map(|down| InputEvent::Key {
        code: "Enter".to_string(),
        down,
    })
}

/// 投一次密码，开始等结果。
///
/// `password`：本机用户的登录密码（[`airhand_proto::session::UnlockSecret`] 里取出来的，投完就随注入的
/// 那一批事件一起丢掉）；`submit`：密码之后补一个回车
pub(super) fn begin(
    _injector: &mut InjectorThread,
    _displays: &[DisplayInfo],
    password: &str,
    submit: bool,
) -> Result<Pending, UnlockFailure> {
    match screen_locked() {
        // 已经解开了：不用试（控制端可能慢了一步，本机的人自己解了）
        Some(false) => return Err(UnlockFailure::NotLocked),
        Some(true) => {}
        None => return Err(UnlockFailure::Unsupported),
    }
    if password.is_empty() {
        return Err(UnlockFailure::Denied);
    }
    // 先当作有人碰了一下：熄了的屏幕亮起来，锁屏界面才会把密码框拿出来
    super::power::wake_display();
    let now = Instant::now();
    debug!("woke the screen, waiting for the password field before typing");
    Ok(Pending {
        text: password.to_string(),
        submit,
        stage: Stage::Waiting,
        not_before: now + WAKE_SETTLE,
        field_by: now + FIELD_WAIT,
        deadline: now + FIELD_WAIT + VERIFY,
    })
}

/// 密码框出现了没有（这个平台判断不了就当它已经在了，只靠 [`WAKE_SETTLE`] 等）
fn password_field_ready() -> bool {
    #[cfg(target_os = "macos")]
    {
        super::macos::password_field_ready()
    }
    #[cfg(not(target_os = "macos"))]
    {
        // Windows 的锁屏是一个独立的安全桌面（见 [`screen_locked`]），里面只有一个密码框，
        // 没有可靠的"框出现了"信号，靠 [`WAKE_SETTLE`] 等它画完；
        // Linux 不支持远程解锁，走不到这里
        true
    }
}

/// 推进一步正在等的解锁，顺便看结果。
///
/// 返回 `Some(true)` 解开了；`Some(false)` 等到超时也没解开；`None` 还在等（没在等也是 `None`）。
/// 每 [`POLL`] 调一次：还没投的等密码框出现再投，投过的看屏幕解开没有。
pub(super) fn poll(
    pending: &mut Option<Pending>,
    injector: &mut InjectorThread,
    displays: &[DisplayInfo],
) -> Option<bool> {
    let p = pending.as_mut()?;
    let now = Instant::now();
    if p.stage == Stage::Waiting {
        // 屏幕亮起来 + 密码框拿到焦点，两件事都做到了才投
        if now < p.not_before {
            return None;
        }
        if !password_field_ready() && now < p.field_by {
            return None;
        }
        if now < p.not_before + FOCUS_SETTLE {
            return None;
        }
        p.stage = Stage::Sent;
        p.deadline = now + VERIFY;
        let events = p.password_events();
        debug!(
            "the password field is up, typing the password (waited {:?})",
            now.duration_since(p.not_before)
        );
        p.inject(injector, displays, events);
        return None;
    }
    match screen_locked() {
        // 判断不了了（会话结束了之类）：当作没解开
        Some(false) => Some(true),
        None => Some(false),
        Some(true) if now < p.deadline => None,
        // 投过了还没解开：补一次回车再说。密码框里已经有字、只是回车被丢了的情况很常见，
        // 再补一次回车就能解开；重投一遍密码反而会拼成"密码密码"
        Some(true) if p.stage == Stage::Sent && p.submit => {
            debug!("not unlocked yet, pressing Enter once more");
            p.stage = Stage::Retried;
            p.deadline = now + RETRY;
            p.inject(injector, displays, Vec::from(enter_events()));
            None
        }
        Some(true) => {
            warn!(
                "the lock screen didn't unlock in {VERIFY:?}: wrong password, or the key presses were dropped"
            );
            Some(false)
        }
    }
}
