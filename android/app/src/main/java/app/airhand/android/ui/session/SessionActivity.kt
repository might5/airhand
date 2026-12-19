package app.airhand.android.ui.session

import android.annotation.SuppressLint
import android.content.pm.ActivityInfo
import android.content.res.Configuration
import android.media.AudioManager
import android.os.Build
import android.os.Bundle
import android.view.KeyEvent
import android.view.Surface
import android.view.WindowManager
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.CloudOff
import androidx.compose.material.icons.outlined.LinkOff
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.lifecycle.lifecycleScope
import app.airhand.android.AirhandApp
import app.airhand.android.R
import app.airhand.android.controller.RemoteSession
import app.airhand.android.core.Code
import app.airhand.android.core.OsKind
import app.airhand.android.ui.Messages
import app.airhand.android.ui.theme.AirhandTheme
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * 远程画面（全屏）。手机上可以操作（[PhoneSession]），电视上只看画面（[TvSession]）。
 *
 * 会话本身在 [RemoteSession] 里（属于整个应用），这个界面只是显示它：旋转、弹出键盘都不会重建，
 * 切到后台时会话降到很低的帧率，回来时马上恢复。离开这个界面（确认断开）才结束会话。
 *
 * 横屏还是竖屏看设置里的「自动旋转」：开着就跟着手机怎么拿，关掉方向锁住、用菜单里的旋转按钮手动换；
 * 不再跟着对方画面的宽高走（对方横着用电脑时这边就不会一直横屏）。电视一直横着。
 */
class SessionActivity : ComponentActivity(), RemoteView.Host {
    private val app get() = AirhandApp.instance
    private var session: RemoteSession? = null
    private lateinit var view: RemoteView
    private val keyboardOpen = mutableStateOf(false)
    private val landscape = mutableStateOf(true)
    /** 重报分辨率的延时任务：转屏动画里会连着来几次配置变化，收成一次 */
    private var viewportWork: Job? = null

    override val keyboard = KeyboardController(
        swapCtrlCommand = { session?.let { it.os == OsKind.MAC && it.swapCtrlCommand.value } == true },
    ) { events -> session?.input(events, true) }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val s = app.session.value
        if (s == null) {
            // 会话已经没了：直接回设备列表，同样别带着远程画面的横屏回去
            PortraitRestore.request()
            finish()
            return
        }
        session = s
        val tv = s.viewOnly || AirhandApp.isTv(this)
        volumeControlStream = AudioManager.STREAM_MUSIC
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        WindowCompat.setDecorFitsSystemWindows(window, false)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            window.attributes.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
        }
        WindowInsetsControllerCompat(window, window.decorView).apply {
            hide(WindowInsetsCompat.Type.systemBars())
            systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        }
        view = RemoteView(this, this).apply {
            interactive = !s.viewOnly
            if (tv) {
                // 电视上：焦点留给 Compose（遥控器的菜单要靠它），画面本身不抢。
                // 鼠标的悬停 / 滚轮 / 按键不需要焦点，外接鼠标照样能操作对方。
                isFocusable = false
                isFocusableInTouchMode = false
                // 只看画面时才不画本机光标；能操作的会话要画，对方的光标在画面里，系统指针是藏掉的
                if (s.viewOnly) showCursor = false
                // 遥控器也可能是一台非虚拟的键鼠设备：电视上只有真的带字母键盘的设备才把按键发给对方
                if (AirhandApp.isTv(this@SessionActivity)) keyboardsOnly = true
            }
        }
        // 横竖屏完全交给系统（系统的自动旋转 / 旋转锁定那个开关）：App 自己再判断一次只会和它打架，
        // 所以「自动旋转」设置项删掉了。菜单里的旋转按钮仍可主动切一次；电视保持横屏
        if (AirhandApp.isTv(this)) {
            requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
        } else {
            requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
            landscape.value = resources.configuration.orientation == Configuration.ORIENTATION_LANDSCAPE
        }
        // 对方复制了文本：已经写进本机剪贴板，提示一下
        lifecycleScope.launch {
            s.clipboardIn.collect { Toast.makeText(this@SessionActivity, R.string.clipboard_received, Toast.LENGTH_SHORT).show() }
        }
        setContent {
            AirhandTheme(dark = true) {
                if (tv) {
                    TvSession(s, view, onExit = ::exit, onRetry = ::retry)
                } else {
                    PhoneSession(s, view, keyboard, keyboardOpen, landscape.value, onRotate = ::rotate, onExit = ::exit, onRetry = ::retry)
                }
            }
        }
    }

    /** 放开方向、交回系统：之后手机怎么拿（以及系统的旋转锁定）说了算 */
    private fun releaseOrientation() {
        if (requestedOrientation != ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED) {
            requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
        }
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        if (AirhandApp.isTv(this)) return
        landscape.value = newConfig.orientation == Configuration.ORIENTATION_LANDSCAPE
        // 手动转过的那一次已经生效：立刻放开方向，之后仍旧跟着系统走
        releaseOrientation()
        viewportChangedSoon()
    }

    /** 菜单里的“切到竖屏 / 切到横屏”：请系统转到另一个方向（系统的旋转锁定开着时会被忽略） */
    private fun rotate() {
        val wantLandscape = !landscape.value
        landscape.value = wantLandscape
        requestedOrientation = if (wantLandscape) {
            ActivityInfo.SCREEN_ORIENTATION_USER_LANDSCAPE
        } else {
            ActivityInfo.SCREEN_ORIENTATION_USER_PORTRAIT
        }
        viewportChangedSoon()
    }

    /** 方向变了之后重报可用画面尺寸（转屏动画里会连着来几次，拖一下只发最后一次） */
    private fun viewportChangedSoon() {
        viewportWork?.cancel()
        viewportWork = lifecycleScope.launch {
            delay(350)
            session?.viewportChanged()
        }
    }

    /** 结束会话并离开 */
    /** 一直没等到画面、这次连接已经被停掉之后，在原地再连一次：换一条新会话，页面重建 */
    private fun retry() {
        val old = session ?: return
        session = app.startSession(old.code, old.viewOnly)
        recreate()
    }

    fun exit() {
        session?.let { app.endSession(it) }
        // 回设备列表前说一声：列表露头时把自己掰回竖屏，不带着远程画面的横屏回去（见 PortraitRestore）
        PortraitRestore.request()
        finish()
    }

    override fun onStart() {
        super.onStart()
        session?.setBackground(false)
    }

    override fun onStop() {
        super.onStop()
        session?.setBackground(true)
    }

    /**
     * 不是从界面上离开的（[exit]）却要结束了：在最近任务里把应用划掉了，而进程还活着（例如本机正在被控，前台服务撑着进程）。
     * 这时没人看得到画面、也没处点断开，会话不能留在后台一直连着（对方开着防窥的话一直黑屏、本机的人用不了）：
     * 正常断开，对方马上锁屏、退出防窥。进程直接被杀掉时走不到这里，对方等它断线（见被控端的 ending）。
     * 转屏等配置变化重建界面时不算
     */
    override fun onDestroy() {
        viewportWork?.cancel()
        val s = session
        if (s != null && isFinishing && !isChangingConfigurations && app.session.value === s) {
            android.util.Log.i("airhand", "the session screen went away (task removed), disconnecting")
            app.endSession(s)
        }
        super.onDestroy()
    }

    /**
     * 外接键盘：连上了就发给对方，不管焦点在哪个视图上（[RemoteView.hardwareKey]）。这里已经在输入法之后：
     * 输入法要的键（打拼音）照样给它，Ctrl / ⌘ 的组合键在它之前就发了（[RemoteView.onKeyPreIme]）。
     * 连接中、断线时不拦：盖在画面上的按钮还能用键盘操作。
     *
     * RestrictedApi：androidx 的 ComponentActivity 把它重写的这个方法标成了库内部的，其实是 Activity 的公开方法，重写、调用 super 都没问题
     */
    @SuppressLint("RestrictedApi")
    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        if (::view.isInitialized && session?.phase?.value == RemoteSession.Phase.Live && view.hardwareKey(event)) return true
        return super.dispatchKeyEvent(event)
    }

    override fun onSurface(surface: Surface?) {
        session?.setSurface(surface)
    }

    override fun onZoom(zoomed: Boolean, shownW: Float, shownH: Float) {
        session?.setZoom(zoomed, shownW, shownH)
    }

    override fun onInput(events: List<Any>, now: Boolean) {
        session?.input(events, now)
    }

    override fun onToggleKeyboard() {
        keyboardOpen.value = !keyboardOpen.value
    }
}

/**
 * 会话不在正常显示时盖在画面上的说明：断线重连、等对方上线、已结束、连接超时。
 * 返回 true 表示盖住了（画面不可操作）。
 *
 * 连接中、以及「连上了但还没有第一帧」这段时间**不归它管**：那段时间屏幕上只有过场那颗球
 * 加它下面那一句状态（见 `PhoneSession` 的 connecting / `TvSession` 同样的过场），再挂一个转圈
 * 加一句「正在等待画面…」，就是同一件事被同时说了两遍。真正的连接超时由 [CONNECT_GIVE_UP_MS]
 * 判定，到点断开并给一次提示，不提前把失败原因怼在动画上
 */
@Composable
fun SessionStatus(
    session: RemoteSession,
    big: Boolean,
    onExit: () -> Unit,
    onRetry: (() -> Unit)? = null,
): Boolean {
    val ctx = LocalContext.current
    val phase by session.phase.collectAsState()
    // 第一帧真的画上屏了没有：Live 只说明会话建好了，那一刻到第一帧出来之间画面还是空的
    val painted by session.painted.collectAsState()
    // 等到时限还没画面：把这次连接真的停掉（不是只把盖层撤掉留一块黑屏），下面给一次提示。
    // 用 remember 而不是跟着 phase 重置 —— 关掉之后 phase 会变 Closed，重置了这张卡片就闪不出来
    var timedOut by remember { mutableStateOf(false) }
    // 从进这个页面开始算一次，跟着 phase 重启会让「连接中 20 秒」和「连上没画面 20 秒」各算一遍，
    // 加起来能等四十秒。iOS 的看门狗（`AppModel.armConnectWatchdog`）也是从开始连起算一次
    LaunchedEffect(Unit) {
        delay(CONNECT_GIVE_UP_MS)
        val p = session.phase.value
        val waitingPicture = p is RemoteSession.Phase.Connecting || p is RemoteSession.Phase.Live
        if (waitingPicture && !session.painted.value) {
            timedOut = true
            session.close()
        }
    }
    val name by session.hostName.collectAsState()
    val who = name.ifBlank { Code.format(session.code) }
    LaunchedEffect(phase) { if (phase is RemoteSession.Phase.Closed && !timedOut) onExit() }

    data class St(val busy: Boolean, val title: String, val detail: String?, val icon: Boolean, val ended: Boolean, val scrim: Boolean)

    val st: St? = when (val p = phase) {
        // 手机：连接中交给过场那颗球和它下面那一句，别再单独盖一层转圈说同一件事
        // （Live 同理：首次连接 / 重连的玻璃一直盖到第一帧，见 PhoneSession 的 connecting）
        // 电视上没有过场球（换屏过场只在切显示器时出现），这里得给一句，否则就是对着黑屏不知道在等什么
        RemoteSession.Phase.Connecting -> if (big) {
            St(true, ctx.getString(R.string.session_connecting, who), null, false, false, true)
        } else {
            null
        }
        RemoteSession.Phase.Live -> if (big && !painted) {
            St(true, ctx.getString(R.string.session_connecting, who), null, false, false, true)
        } else {
            null
        }
        is RemoteSession.Phase.Reconnecting -> St(true, ctx.getString(R.string.session_reconnecting), Messages.problem(ctx, p.reason), false, false, true)
        is RemoteSession.Phase.WaitingHost -> St(true, ctx.getString(R.string.session_waiting_host, who), ctx.getString(R.string.session_waiting_host_detail), true, false, true)
        is RemoteSession.Phase.Ended -> St(false, ctx.getString(R.string.session_ended), Messages.problem(ctx, p.reason), true, true, true)
        is RemoteSession.Phase.Failed -> St(false, ctx.getString(R.string.session_ended), Messages.problem(ctx, p.reason), true, true, true)
        // 一直没等到画面，这次连接已经停了：只说这一次，重试就是回列表再连一次
        RemoteSession.Phase.Closed -> if (timedOut) {
            St(false, ctx.getString(R.string.session_ended), ctx.getString(R.string.connect_timeout), true, true, true)
        } else {
            null
        }
    }
    AnimatedVisibility(st != null, enter = fadeIn(), exit = fadeOut()) {
        val s = st ?: return@AnimatedVisibility
        val focus = androidx.compose.runtime.remember { FocusRequester() }
        Box(
            Modifier
                .fillMaxSize()
                .background(if (s.scrim) Color.Black.copy(alpha = 0.72f) else Color.Transparent),
            contentAlignment = Alignment.Center,
        ) {
            Column(
                Modifier
                    .widthIn(max = if (big) 640.dp else 420.dp)
                    .padding(32.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.Center,
            ) {
                when {
                    s.busy && !s.icon -> CircularProgressIndicator(Modifier.size(if (big) 56.dp else 40.dp), color = Color.White)
                    s.ended -> Icon(Icons.Outlined.LinkOff, null, tint = Color.White, modifier = Modifier.size(if (big) 64.dp else 48.dp))
                    else -> Icon(Icons.Outlined.CloudOff, null, tint = Color.White, modifier = Modifier.size(if (big) 64.dp else 48.dp))
                }
                Spacer(Modifier.height(20.dp))
                Text(
                    s.title,
                    color = Color.White,
                    style = if (big) MaterialTheme.typography.headlineMedium else MaterialTheme.typography.titleMedium,
                    textAlign = TextAlign.Center,
                )
                s.detail?.let {
                    Spacer(Modifier.height(8.dp))
                    Text(
                        it,
                        color = Color.White.copy(alpha = 0.75f),
                        style = MaterialTheme.typography.bodyMedium,
                        fontSize = if (big) 18.sp else 14.sp,
                        textAlign = TextAlign.Center,
                    )
                }
                Spacer(Modifier.height(24.dp))
                if (s.ended) {
                    // 一直没等到画面的那种结束：就在原地再连一次，不用退回设备列表再找一遍
                    val retry = onRetry
                    if (timedOut && retry != null) {
                        Button(onClick = retry, modifier = Modifier.focusRequester(focus), shape = RoundedCornerShape(24.dp)) {
                            Text(stringResource(R.string.retry))
                        }
                        Spacer(Modifier.height(8.dp))
                        OutlinedButton(onClick = onExit) { Text(stringResource(R.string.back), color = Color.White) }
                    } else {
                        Button(onClick = onExit, modifier = Modifier.focusRequester(focus), shape = RoundedCornerShape(24.dp)) {
                            Text(stringResource(R.string.back))
                        }
                    }
                } else if (s.scrim) {
                    if (phase is RemoteSession.Phase.WaitingHost) {
                        OutlinedButton(onClick = { session.retryNow() }) { Text(stringResource(R.string.retry)) }
                        Spacer(Modifier.height(8.dp))
                    }
                    OutlinedButton(onClick = onExit, modifier = Modifier.focusRequester(focus)) {
                        Text(stringResource(R.string.disconnect), color = Color.White)
                    }
                }
            }
        }
        LaunchedEffect(s.ended, s.scrim) {
            if (big && s.scrim) runCatching { focus.requestFocus() }
        }
    }
    return st != null && st.scrim
}
