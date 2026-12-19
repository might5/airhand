package app.airhand.android.ui.session

import android.os.SystemClock
import android.view.KeyEvent as AndroidKeyEvent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.focusable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.AspectRatio
import androidx.compose.material.icons.outlined.VideoSettings
import androidx.compose.material.icons.outlined.Tune
import androidx.compose.material.icons.outlined.Sync
import androidx.compose.material.icons.outlined.Timer
import androidx.compose.material.icons.outlined.Info
import androidx.compose.material.icons.automirrored.outlined.Logout
import androidx.compose.material.icons.outlined.Monitor
import androidx.compose.material.icons.automirrored.outlined.VolumeOff
import androidx.compose.material.icons.automirrored.outlined.VolumeUp
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.BlurredEdgeTreatment
import androidx.compose.ui.draw.blur
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.nativeKeyCode
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.input.key.key
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import app.airhand.android.AirhandApp
import app.airhand.android.R
import app.airhand.android.controller.AvSync
import app.airhand.android.controller.RemoteSession
import app.airhand.android.core.Code
import app.airhand.android.core.Codec
import app.airhand.android.core.OsKind
import app.airhand.android.core.Preset
import app.airhand.android.data.ScaleMode
import app.airhand.android.ui.BackToDismiss
import app.airhand.android.ui.DismissLayer
import app.airhand.android.ui.DismissStack
import app.airhand.android.ui.Messages
import app.airhand.android.ui.phone.presetName
import app.airhand.android.ui.theme.Brand
import app.airhand.android.ui.theme.Home
import kotlinx.coroutines.delay
import kotlin.math.roundToInt

/**
 * 电视上的远程画面。遥控器：
 *
 * * 确认键 / 菜单键：打开右侧菜单（声音、音画同步、显示器、画质、编码格式、画面缩放、信息、断开）
 * * 左 / 右：切换对方的显示器（有多个时）
 * * 返回：关菜单；没开菜单时确认断开
 *
 * 外接的鼠标、键盘直接操作对方（画面是能操作的会话时）：鼠标的悬停 / 按键 / 滚轮和手机端一样，
 * 键盘的按键交给 [RemoteView.hardwareKey]。遥控器始终留给本机的菜单，不会发给对方。
 */
@Composable
fun TvSession(
    session: RemoteSession,
    view: RemoteView,
    onExit: () -> Unit,
    /** 连接超时后原地再来一次（见 SessionStatus 的 timedOut） */
    onRetry: (() -> Unit)? = null,
) {
    val ctx = LocalContext.current
    val video by session.videoSize.collectAsState()
    val phase by session.phase.collectAsState()
    val displays by session.displays.collectAsState()
    val current by session.currentDisplay.collectAsState()
    val name by session.hostName.collectAsState()
    val notices by session.notices.collectAsState()
    // 第一帧真的画上屏了没有（换屏过场和首连都用它判断"画面上已经有东西了"）
    val painted by session.painted.collectAsState()
    val hello by session.hello.collectAsState()
    val os = OsKind.of(hello?.os)
    val settings by AirhandApp.instance.settings.flow.collectAsState()

    var menu by remember { mutableStateOf(false) }
    var info by remember { mutableStateOf(false) }
    var hint by remember { mutableStateOf(true) }
    var confirmExit by remember { mutableStateOf(false) }
    var toast by remember { mutableStateOf<String?>(null) }
    val root = remember { FocusRequester() }

    // 换对方那块屏的过场：和手机转屏同一套——先把画面糊掉，等新那块屏按新尺寸出的第一帧显示了再清晰
    var turning by remember { mutableStateOf(false) }
    var turnSeq by remember { mutableStateOf(0) }
    var turnStartSize by remember { mutableStateOf<Pair<Int, Int>?>(null) }
    var turnStartFrames by remember { mutableStateOf(0L) }
    // API 31 以下没有实时模糊（RenderEffect 是 12 才有的），这时 blur 是空操作，只能靠压得更实
    val liveBlur = remember { canBlurLive() }
    val turnBlur by animateDpAsState(
        targetValue = if (turning && liveBlur) TURN_BLUR else 0.dp,
        animationSpec = tween(
            durationMillis = if (turning) TURN_IN_MS else TURN_OUT_MS,
            easing = if (turning) TURN_IN_CURVE else TURN_OUT_CURVE,
        ),
        label = "turnBlur",
    )
    val turnDim by animateFloatAsState(
        targetValue = if (turning) turnDimTarget(liveBlur) else 0f,
        animationSpec = tween(
            durationMillis = if (turning) TURN_IN_MS else TURN_OUT_MS,
            easing = if (turning) TURN_IN_CURVE else TURN_OUT_CURVE,
        ),
        label = "turnDim",
    )

    // 收场不看时间：新尺寸的帧到了、且尺寸稳住了才放手；等太久才兜底放行（中间不换说法）
    LaunchedEffect(turnSeq) {
        if (turnSeq == 0) return@LaunchedEffect
        val startFrames = turnStartFrames
        val until = SystemClock.elapsedRealtime() + TURN_GIVE_UP_MS
        // 一、等新那块屏的画面真的出来（帧数比过场开始时多）才算有东西可露。
        // 换的是另一块屏，尺寸很可能和原来一模一样，所以这里不能拿「尺寸变了」当条件
        while (SystemClock.elapsedRealtime() < until) {
            if (session.framesShown.get() > startFrames) break
            delay(TURN_POLL_MS)
        }
        // 二、再等画面稳一小会儿：刚切过去时对方还在重排，第一帧不代表已经就绪
        var stable = session.videoSize.value
        while (SystemClock.elapsedRealtime() < until) {
            delay(TURN_SETTLE_MS)
            val now = session.videoSize.value
            if (now == stable && session.framesShown.get() > startFrames) break
            stable = now
        }
        turning = false
    }
    LaunchedEffect(video) { video?.let { view.setVideoSize(it.first, it.second) } }
    // 外接鼠标：对方的光标状态（本机照着画，系统指针藏起来）、光标是否本机画、滚轮方向 / 速度 / 平滑
    val cursor by session.cursor.collectAsState()
    LaunchedEffect(cursor) { view.setCursor(cursor) }
    LaunchedEffect(settings.localCursor) { view.localCursor = settings.localCursor }
    LaunchedEffect(settings.reverseWheel, settings.wheelSpeed, settings.wheelMode, settings.smoothWheel) {
        view.setWheel(settings.reverseWheel, settings.wheelSpeed, settings.wheelMode, settings.smoothWheel)
    }
    // 相对移动按对方屏幕的像素换算（锁了鼠标时才用得上）
    LaunchedEffect(displays, currentDisplay) {
        displays.firstOrNull { it.index == currentDisplay }?.let { view.setRemoteSize(it.width, it.height) }
    }
    LaunchedEffect(settings.tvScale) { view.scaleMode = settings.tvScale }
    LaunchedEffect(phase, video) {
        if (phase == RemoteSession.Phase.Live && video != null) {
            hint = true
            delay(6000)
            hint = false
        }
    }
    LaunchedEffect(toast) {
        if (toast != null) {
            delay(2500)
            toast = null
        }
    }
    LaunchedEffect(menu, confirmExit) { if (!menu && !confirmExit) runCatching { root.requestFocus() } }

    fun switchDisplay(step: Int) {
        if (displays.size < 2) return
        val i = (displays.indexOfFirst { it.index == current }.coerceAtLeast(0) + step + displays.size) % displays.size
        // 先糊住再发命令：从这一刻到对面那块屏的第一帧出来，中间不许露出原来的画面
        turnStartSize = session.videoSize.value
        turnStartFrames = session.framesShown.get()
        turning = true
        turnSeq++
        session.selectDisplay(displays[i].index)
        toast = ctx.getString(R.string.display_n, displays[i].index + 1)
    }

    // 菜单占一层，返回键先收菜单；菜单没开时返回键问「是否断开」（和手机端同一套语义）
    DismissLayer(enabled = menu, level = DismissStack.Level.PANEL) { menu = false; true }
    BackToDismiss(onEmpty = { confirmExit = true; true })

    Box(
        Modifier
            .fillMaxSize()
            .background(Color.Black)
            .focusRequester(root)
            .focusable()
            .onPreviewKeyEvent { e ->
                // 菜单里有焦点时，Compose 会拿第一下返回键去清除焦点：这里直接关掉菜单
                if (menu && e.key.nativeKeyCode == AndroidKeyEvent.KEYCODE_BACK) {
                    if (e.type == KeyEventType.KeyUp) menu = false
                    return@onPreviewKeyEvent true
                }
                if (menu || confirmExit || e.type != KeyEventType.KeyDown) return@onPreviewKeyEvent false
                when (e.key.nativeKeyCode) {
                    AndroidKeyEvent.KEYCODE_DPAD_CENTER, AndroidKeyEvent.KEYCODE_ENTER, AndroidKeyEvent.KEYCODE_MENU,
                    AndroidKeyEvent.KEYCODE_NUMPAD_ENTER, AndroidKeyEvent.KEYCODE_DPAD_UP, AndroidKeyEvent.KEYCODE_DPAD_DOWN -> {
                        menu = true
                        true
                    }
                    AndroidKeyEvent.KEYCODE_DPAD_LEFT -> {
                        switchDisplay(-1)
                        true
                    }
                    AndroidKeyEvent.KEYCODE_DPAD_RIGHT -> {
                        switchDisplay(1)
                        true
                    }
                    else -> false
                }
            },
    ) {
        AndroidView(
            factory = { view },
            modifier = Modifier
                .fillMaxSize()
                // materials-allow: 守则 2.2-8 过场过渡态，动画结束即复原，不用于静止功能层
                .blur(turnBlur, edgeTreatment = BlurredEdgeTreatment.Unbounded),
        )

        // 深色玻璃：压在模糊画面上，老电视（API < 31 实时模糊不生效）上也能保证旧画面看不清
        if (turning || turnDim > 0.01f) {
            Box(
                Modifier
                    .fillMaxSize()
                    .background(
                        Brush.verticalGradient(
                            0f to Color(0xFF17171C).copy(alpha = turnDim * 0.86f),
                            0.42f to Color(0xFF0C0C10).copy(alpha = turnDim),
                            1f to Color(0xFF07070A).copy(alpha = turnDim * 0.96f),
                        ),
                    ),
            )
        }

        // 换屏过场中央的玻璃球：方向是「换了一块屏」、中间写新屏的尺寸，下面一句进度
        AnimatedVisibility(
            visible = turning,
            enter = fadeIn(tween(TURN_IN_MS, easing = TURN_IN_CURVE)),
            exit = fadeOut(tween(TURN_OUT_MS, easing = TURN_OUT_CURVE)),
            modifier = Modifier.align(Alignment.Center),
        ) {
            TurnOrb(
                icon = Icons.Outlined.Monitor,
                size = video?.let { "${it.first} × ${it.second}" },
            )
        }

        SessionStatus(session, big = true, onExit = onExit, onRetry = onRetry)

        // 被控端的提示（电视只看不操作：不能操作的提示不显示）。画面还没出来时不摆：
        // 这时候屏幕上已经有一句「正在连接」，再叠一条"没有可采集的显示器"之类的诊断，
        // 就是同一件事说了两遍（和手机那列提示同一处理）
        if (painted) {
            Column(Modifier.align(Alignment.TopCenter).padding(top = 24.dp)) {
                notices.values.mapNotNull { Messages.forViewer(it) }.forEach { n ->
                    Text(
                        Messages.notice(ctx, n, os),
                        color = Color.White,
                        fontSize = 16.sp,
                        modifier = Modifier
                            .padding(4.dp)
                            .clip(RoundedCornerShape(12.dp))
                            .background(Color(0xE6261E10))
                            .padding(horizontal = 16.dp, vertical = 8.dp),
                    )
                }
            }
        }

        if (info) InfoBar(session, name, Modifier.align(Alignment.TopStart).padding(24.dp))

        AnimatedVisibility(hint && !menu, enter = fadeIn(), exit = fadeOut(), modifier = Modifier.align(Alignment.BottomCenter).padding(bottom = 40.dp)) {
            Text(
                stringResource(R.string.tv_session_hint),
                color = Color.White,
                fontSize = 18.sp,
                modifier = Modifier
                    .clip(RoundedCornerShape(24.dp))
                    .background(Color.Black.copy(alpha = 0.7f))
                    .padding(horizontal = 24.dp, vertical = 12.dp),
            )
        }
        toast?.let {
            Text(
                it,
                color = Color.White,
                fontSize = 20.sp,
                modifier = Modifier
                    .align(Alignment.Center)
                    .clip(RoundedCornerShape(16.dp))
                    .background(Color.Black.copy(alpha = 0.75f))
                    .padding(horizontal = 28.dp, vertical = 16.dp),
            )
        }

        AnimatedVisibility(
            menu,
            enter = slideInHorizontally { it } + fadeIn(),
            exit = slideOutHorizontally { it } + fadeOut(),
            modifier = Modifier.align(Alignment.CenterEnd),
        ) {
            TvMenu(
                session,
                name,
                info,
                onInfo = { info = !info },
                onDisplay = { switchDisplay(1) },
                onDisconnect = {
                    menu = false
                    confirmExit = true
                },
            )
        }
    }

    if (confirmExit) {
        val focus = remember { FocusRequester() }
        AlertDialog(
            onDismissRequest = { confirmExit = false },
            title = { Text(stringResource(R.string.disconnect_title)) },
            text = { Text(stringResource(R.string.disconnect_text, name.ifBlank { Code.format(session.code) })) },
            confirmButton = {
                TextButton(onClick = {
                    confirmExit = false
                    onExit()
                }, modifier = Modifier.focusRequester(focus)) { Text(stringResource(R.string.disconnect)) }
            },
            dismissButton = { TextButton(onClick = { confirmExit = false }) { Text(stringResource(R.string.cancel)) } },
        )
        LaunchedEffect(Unit) {
            delay(100)
            runCatching { focus.requestFocus() }
        }
    }
}

@Composable
private fun InfoBar(session: RemoteSession, name: String, modifier: Modifier) {
    val stats by session.stats.collectAsState()
    val encoder by session.encoder.collectAsState()
    // 不显示控制码（安全码），其余运行信息照旧：编码格式 + 分辨率、帧率、延时、码率、直连/中转
    //（Web / iOS / 手机端同一策略）
    // 编码格式：短名 + 软硬标识，硬解的 H/W 用 warn 橙高亮，软解的 S/W 用次要色
    val codecPart = encoder?.let { e ->
        buildAnnotatedString {
            append(e.codec.label)
            append(" ")
            withStyle(SpanStyle(color = if (e.hardware) Home.warn else Color.White.copy(alpha = 0.66f))) {
                append(if (e.hardware) "H/W" else "S/W")
            }
            append(" ${e.width}×${e.height} px")
        }
    }
    // 设备名单独成块并限宽 + 单行省略：名字再长也不许把后面的编码 / fps / 延迟挤走或挤到第二行
    val host = name.ifBlank { null }
    val parts = listOfNotNull(
        codecPart,
        stats?.let { AnnotatedString("${it.fps.roundToInt()} fps") },
        stats?.rttMs?.let { AnnotatedString(stringResource(R.string.latency_ms, it.roundToInt())) },
        stats?.let { AnnotatedString("%.1f Mbps".format(it.kbps / 1000)) },
        // 画面走的路：收到画面之后才知道
        stats?.takeIf { it.width > 0 }?.let { AnnotatedString(stringResource(if (it.direct) R.string.path_direct else R.string.path_relayed)) },
    )
    val line = if (parts.isEmpty()) null else buildAnnotatedString {
        parts.forEachIndexed { i, p ->
            if (i > 0) append("  ·  ")
            append(p)
        }
    }
    if (line != null) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            modifier = modifier
                .clip(RoundedCornerShape(12.dp))
                .background(Color.Black.copy(alpha = 0.6f))
                .padding(horizontal = 16.dp, vertical = 8.dp),
        ) {
            if (host != null) {
                Text(
                    host,
                    color = Color.White,
                    fontSize = 16.sp,
                    maxLines = 1,
                    softWrap = false,
                    overflow = TextOverflow.Ellipsis,
                    // 上限 240dp：名字长了就在名字上截断，信息栏始终一行、不折行
                    modifier = Modifier.widthIn(max = 240.dp),
                )
                Text("  ·  ", color = Color.White, fontSize = 16.sp, maxLines = 1, softWrap = false)
            }
            Text(
                line,
                color = Color.White,
                fontSize = 16.sp,
                maxLines = 1,
                softWrap = false,
            )
        }
    }
}

@Composable
private fun TvMenu(
    session: RemoteSession,
    name: String,
    info: Boolean,
    onInfo: () -> Unit,
    onDisplay: () -> Unit,
    onDisconnect: () -> Unit,
) {
    val audioOn by session.audioOn.collectAsState()
    val avSyncOn by session.avSyncOn.collectAsState()
    val displays by session.displays.collectAsState()
    val current by session.currentDisplay.collectAsState()
    val q by session.quality.collectAsState()
    val hello by session.hello.collectAsState()
    val app = AirhandApp.instance
    val settings by app.settings.flow.collectAsState()
    val first = remember { FocusRequester() }
    LaunchedEffect(Unit) {
        delay(50)
        runCatching { first.requestFocus() }
    }
    Column(
        Modifier
            .fillMaxHeight()
            .width(380.dp)
            .background(Color(0xF0101420))
            // 项目多，屏幕矮的电视上放不下：焦点移到哪一项就滚到哪一项
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 24.dp, vertical = 28.dp),
    ) {
        Text(name.ifBlank { Code.format(session.code) }, color = Color.White, style = MaterialTheme.typography.headlineSmall)
        Spacer(Modifier.height(20.dp))
        TvMenuItem(
            if (audioOn) Icons.AutoMirrored.Outlined.VolumeUp else Icons.AutoMirrored.Outlined.VolumeOff,
            stringResource(R.string.tv_sound),
            stringResource(if (audioOn) R.string.on else R.string.off),
            Modifier.focusRequester(first),
        ) { session.setAudio(!audioOn) }
        TvMenuItem(Icons.Outlined.Sync, stringResource(R.string.av_sync), stringResource(if (avSyncOn) R.string.on else R.string.off)) {
            session.setAvSync(!avSyncOn)
        }
        // 同步缓冲档位：遥控器上不方便做一排按钮，按一下换下一档（关闭 → 40 → 80 → 120 → 150 → 300 → 500，循环）
        if (avSyncOn) {
            val bufferMs by session.avBufferMs.collectAsState()
            val levels = AvSync.BUFFER_LEVELS_MS
            val at = levels.indexOf(bufferMs).takeIf { it >= 0 } ?: 0
            TvMenuItem(
                Icons.Outlined.Timer,
                stringResource(R.string.av_buffer),
                if (bufferMs == 0) stringResource(R.string.av_buffer_off) else stringResource(R.string.av_buffer_value, bufferMs),
            ) { session.setAvBufferMs(levels[(at + 1) % levels.size]) }
        }
        if (displays.size > 1) {
            TvMenuItem(Icons.Outlined.Monitor, stringResource(R.string.menu_displays), stringResource(R.string.display_n, current + 1)) { onDisplay() }
        }
        val preset = Preset.match(q) ?: Preset.DEFAULT
        TvMenuItem(Icons.Outlined.Tune, stringResource(R.string.menu_quality), presetName(preset)) {
            val next = Preset.entries[(Preset.entries.indexOf(preset) + 1) % Preset.entries.size]
            // 换预设不动格式的选择方式：手动选的就还是手动选的
            session.setQuality(next.quality(q.codec).copy(manualCodec = q.manualCodec))
        }
        // 编码格式：自动 → 双方都支持的各种格式，按一下换一个；选择会记下来
        if (hello != null) {
            val usable = session.usableCodecs().reversed()
            val chosen = Codec.fromWire(settings.codec)?.takeIf { it in usable }
            val choices = listOf<Codec?>(null) + usable
            TvMenuItem(
                Icons.Outlined.VideoSettings,
                stringResource(R.string.codec),
                chosen?.label ?: stringResource(R.string.codec_auto_value, q.codec.label),
            ) { session.setCodec(choices[(choices.indexOf(chosen) + 1) % choices.size]) }
        }
        TvMenuItem(Icons.Outlined.AspectRatio, stringResource(R.string.tv_scale), scaleName(settings.tvScale)) {
            val next = ScaleMode.entries[(settings.tvScale.ordinal + 1) % ScaleMode.entries.size]
            app.updateSettings { it.copy(tvScale = next) }
        }
        TvMenuItem(Icons.Outlined.Info, stringResource(R.string.tv_info), stringResource(if (info) R.string.on else R.string.off)) { onInfo() }
        TvMenuItem(Icons.AutoMirrored.Outlined.Logout, stringResource(R.string.disconnect), null, danger = true) { onDisconnect() }
    }
}

@Composable
fun scaleName(m: ScaleMode): String = stringResource(
    when (m) {
        ScaleMode.FIT -> R.string.tv_scale_fit
        ScaleMode.FILL -> R.string.tv_scale_fill
        ScaleMode.STRETCH -> R.string.tv_scale_stretch
    },
)

@Composable
fun TvMenuItem(
    icon: ImageVector,
    title: String,
    value: String?,
    modifier: Modifier = Modifier,
    danger: Boolean = false,
    onClick: () -> Unit,
) {
    var focused by remember { mutableStateOf(false) }
    Row(
        modifier
            .fillMaxWidth()
            .padding(vertical = 4.dp)
            .clip(RoundedCornerShape(14.dp))
            .background(if (focused) Color.White else Color.Transparent)
            .border(if (focused) 0.dp else 1.dp, Color.White.copy(alpha = 0.08f), RoundedCornerShape(14.dp))
            .onFocusChanged { focused = it.isFocused }
            .onPreviewKeyEvent { e ->
                if (e.type == KeyEventType.KeyUp &&
                    (e.key.nativeKeyCode == AndroidKeyEvent.KEYCODE_DPAD_CENTER || e.key.nativeKeyCode == AndroidKeyEvent.KEYCODE_ENTER || e.key.nativeKeyCode == AndroidKeyEvent.KEYCODE_NUMPAD_ENTER)
                ) {
                    onClick()
                    true
                } else {
                    false
                }
            }
            .focusable()
            .padding(horizontal = 18.dp, vertical = 14.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        val fg = when {
            focused && danger -> Brand.bad
            focused -> Color(0xFF1C1C1C)
            danger -> Brand.bad
            else -> Color.White
        }
        Icon(icon, null, tint = fg, modifier = Modifier.size(26.dp))
        Spacer(Modifier.width(16.dp))
        Text(title, color = fg, fontSize = 20.sp, modifier = Modifier.weight(1f))
        value?.let { Text(it, color = fg.copy(alpha = 0.7f), fontSize = 18.sp) }
    }
}
