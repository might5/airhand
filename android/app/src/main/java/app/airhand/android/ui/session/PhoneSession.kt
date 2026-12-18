package app.airhand.android.ui.session

import android.content.Context
import android.os.SystemClock
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.isImeVisible
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material.icons.outlined.ChevronRight
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.GridView
import androidx.compose.material.icons.automirrored.outlined.HelpOutline
import androidx.compose.material.icons.outlined.Tune
import androidx.compose.material.icons.outlined.Keyboard
import androidx.compose.material.icons.outlined.KeyboardCommandKey
import androidx.compose.material.icons.outlined.KeyboardHide
import androidx.compose.material.icons.outlined.Lock
import androidx.compose.material.icons.automirrored.outlined.Logout
import androidx.compose.material.icons.outlined.MoreHoriz
import androidx.compose.material.icons.outlined.Mouse
import androidx.compose.material.icons.outlined.SportsEsports
import androidx.compose.material.icons.outlined.StayCurrentLandscape
import androidx.compose.material.icons.outlined.StayCurrentPortrait
import androidx.compose.material.icons.outlined.TouchApp
import androidx.compose.material.icons.automirrored.outlined.VolumeOff
import androidx.compose.material.icons.automirrored.outlined.VolumeUp
import androidx.compose.material.icons.outlined.WarningAmber
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Checkbox
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.TextButton
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ListItem
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Slider
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.BlurredEdgeTreatment
import androidx.compose.ui.draw.blur
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import app.airhand.android.AirhandApp
import app.airhand.android.R
import app.airhand.android.controller.AvSync
import app.airhand.android.controller.RemoteSession
import app.airhand.android.controller.VideoDecoder
import app.airhand.android.core.Code
import app.airhand.android.core.Codec
import app.airhand.android.core.OsKind
import app.airhand.android.core.Preset
import app.airhand.android.core.PrivacyState
import app.airhand.android.core.SystemAction
import app.airhand.android.core.UnlockFailure
import app.airhand.android.core.UnlockState
import app.airhand.android.data.Settings
import app.airhand.android.data.TouchMode
import app.airhand.android.data.WheelMode
import app.airhand.android.ui.BackToDismiss
import app.airhand.android.ui.ConfirmDialog
import app.airhand.android.ui.DismissLayer
import app.airhand.android.ui.DismissStack
import app.airhand.android.ui.Messages
import app.airhand.android.ui.OsAvatar
import app.airhand.android.ui.phone.presetDesc
import app.airhand.android.ui.phone.presetName
import app.airhand.android.ui.phone.wheelModeDesc
import app.airhand.android.ui.phone.wheelModeName
import app.airhand.android.ui.snapPercent
import app.airhand.android.ui.theme.Brand
import app.airhand.android.ui.theme.Home
import kotlinx.coroutines.delay
import java.util.Locale
import kotlin.math.roundToInt

/** "对方的屏幕锁着 + 解锁"这条提示在 dismissed 里的 key（关掉后本次会话不再提） */
private const val UNLOCK_NOTICE = "unlock"

/** 手机上看到的操作方式：触控板 / 触屏（控制手机时"触屏"就是直通） */
private enum class UiMode { TRACKPAD, TOUCH }

/** 实际的手势方式："触屏"在对方是手机时是直通，对方能接收多点触摸时每个手指都传过去 */
private fun gestureMode(m: UiMode, os: OsKind, touch: Boolean) = when {
    m == UiMode.TRACKPAD -> Gestures.Mode.TRACKPAD
    touch -> Gestures.Mode.MULTITOUCH
    os == OsKind.ANDROID || os == OsKind.IOS -> Gestures.Mode.PASSTHROUGH
    else -> Gestures.Mode.TOUCH
}

private fun initialMode(setting: TouchMode, os: OsKind) = when (setting) {
    TouchMode.TRACKPAD -> UiMode.TRACKPAD
    TouchMode.TOUCH -> UiMode.TOUCH
    TouchMode.AUTO -> if (os == OsKind.ANDROID || os == OsKind.IOS) UiMode.TOUCH else UiMode.TRACKPAD
}

private enum class Page { MAIN, VIDEO, AUDIO, MOUSE_TOUCH, KEYBOARD, ON_SCREEN_KEYS, HELP }

/**
 * 手机上的远程画面。
 *
 * 画面占满屏幕，只有一个可以拖动的小圆钮：点开是贴在球旁边的一列菜单（和 iOS 一样，不整页盖住画面），
 * 点画面空白处或拖动球收起；球的落点记着，下次接进来还在原处。
 * 打开键盘时上面多一排特殊键（Esc、Tab、Ctrl、方向键……）。画面不缩小：键盘上面放得下就挪到键盘上面，
 * 放不下（横屏、对方是竖着的手机）就跟着光标挪，光标所在的地方一直在键盘上面（[RemoteView.setKeyboardInset]）。
 * 控制手机时底部有返回 / 主页 / 最近任务三个键。第一次使用某种操作方式时先说明手势。
 * 控制电脑时可以在画面上叠一层游戏按键（菜单 → 屏幕按键，见 [GameControls]），编辑方案时盖上 [GameEditOverlay]。
 * 设置里打开状态信息时画面上方显示它（[StatsHud]）。
 * 横屏还是竖屏：默认跟着手机的方向，设置里关掉自动旋转则跟着对方画面走，菜单里都可以换
 * （[landscape] 是现在的方向，[onRotate] 换到另一个方向，见 [SessionActivity]）。
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun PhoneSession(
    session: RemoteSession,
    view: RemoteView,
    kb: KeyboardController,
    keyboardOpen: MutableState<Boolean>,
    landscape: Boolean,
    onRotate: () -> Unit,
    onExit: () -> Unit,
    /** 连接超时后原地再来一次（见 SessionStatus 的 timedOut） */
    onRetry: (() -> Unit)? = null,
) {
    val app = AirhandApp.instance
    val ctx = LocalContext.current
    val settings by app.settings.flow.collectAsState()
    val video by session.videoSize.collectAsState()
    val cursor by session.cursor.collectAsState()
    val hello by session.hello.collectAsState()
    val hostOs by session.hostOs.collectAsState()
    val name by session.hostName.collectAsState()
    val notices by session.notices.collectAsState()
    // 解锁的进度（画面上那条"对方的屏幕锁着 + 解锁"，以及输密码的框都看它）
    val unlockNow by session.unlockState.collectAsState()
    val unlockable by session.unlockable.collectAsState()
    val locked by session.locked.collectAsState()
    val audioError by session.audioError.collectAsState()
    val privacy by session.privacyState.collectAsState()
    val privacyDetail by session.privacyDetail.collectAsState()
    val phase by session.phase.collectAsState()
    // 连上之后以对方报告的平台为准
    val os = hello?.platform?.takeIf { it != OsKind.UNKNOWN } ?: OsKind.of(hostOs)
    val touch = hello?.touch == true
    val actions = hello?.actions ?: emptyList()

    var mode by remember(os) { mutableStateOf(initialMode(settings.touchMode, os)) }
    var menu by remember { mutableStateOf(false) }
    var page by remember { mutableStateOf(Page.MAIN) }
    // 「更多」在原地展开：不再跳一层二级页，展开的三项直接接在「更多」那一行下面（和 iOS 是同一套）
    var moreOpen by remember { mutableStateOf(false) }
    // 菜单收起时顺手把「更多」收回去：下次打开还是收着的干净主栏
    LaunchedEffect(menu) { if (!menu) moreOpen = false }
    // 球的落点跨会话记住（iOS 用 UserDefaults 存 menu.right / menu.y，这里一样）
    val orbPrefs = remember { ctx.getSharedPreferences("orb", Context.MODE_PRIVATE) }
    var orbSide by rememberSaveable { mutableFloatStateOf(orbPrefs.getFloat("side", 1f)) }
    var orbFy by rememberSaveable { mutableFloatStateOf(orbPrefs.getFloat("fy", 0.35f)) }
    var confirmExit by remember { mutableStateOf(false) }
    var dismissed by remember { mutableStateOf(setOf<String>()) }
    // 防窥模式没能打开：菜单关着时也要让用户知道（关掉提示之后再失败一次时重新显示）
    LaunchedEffect(privacy) { if (privacy != PrivacyState.FAILED) dismissed = dismissed - PRIVACY_NOTICE }
    // 对方解开了就把它算"已处理"，下次再锁屏照常提醒
    LaunchedEffect(locked) { if (locked == false) dismissed = dismissed - UNLOCK_NOTICE }
    val gm = gestureMode(mode, os, touch)
    val tipKey = gm.name.lowercase()
    val showTips = phase == RemoteSession.Phase.Live && video != null && tipKey !in settings.tipsSeen

    // 游戏按键：只在控制电脑时有（手机那边是触摸，没有键盘可按）
    val games by app.games.flow.collectAsState()
    val gameLayout = games.layoutFor(session.code)
    val gameOn = os != OsKind.ANDROID && os != OsKind.IOS && games.isOn(session.code) && gameLayout != null
    var editor by remember { mutableStateOf<LayoutEditor?>(null) }
    LaunchedEffect(editor) { view.editor = editor }
    DisposableEffect(Unit) { onDispose { view.editor = null } }

    val displays by session.displays.collectAsState()
    val currentDisplay by session.currentDisplay.collectAsState()
    val mouseLock by session.mouseLock.collectAsState()
    LaunchedEffect(video) { video?.let { view.setVideoSize(it.first, it.second) } }
    LaunchedEffect(cursor) { view.setCursor(cursor) }
    LaunchedEffect(mouseLock) { view.mouseLock = mouseLock }
    LaunchedEffect(settings.localCursor) { view.localCursor = settings.localCursor }
    LaunchedEffect(settings.reverseWheel, settings.wheelSpeed, settings.wheelMode, settings.smoothWheel) {
        view.setWheel(settings.reverseWheel, settings.wheelSpeed, settings.wheelMode, settings.smoothWheel)
    }
    LaunchedEffect(settings.touchScrollSpeed, settings.touchScrollFling) {
        view.setTouchScroll(settings.touchScrollSpeed, settings.touchScrollFling)
    }
    // 相对移动按对方屏幕的像素换算
    LaunchedEffect(displays, currentDisplay) {
        displays.firstOrNull { it.index == currentDisplay }?.let { view.setRemoteSize(it.width, it.height) }
    }
    LaunchedEffect(gm) {
        view.gestures.cancel()
        view.gestures.mode = gm
        view.showCursor = gm == Gestures.Mode.TRACKPAD || gm == Gestures.Mode.TOUCH
    }

    // 键盘：按钮 / 三指点击打开；用系统的返回收起时同步状态
    val imeVisible = WindowInsets.isImeVisible
    var imeWasVisible by remember { mutableStateOf(false) }
    LaunchedEffect(keyboardOpen.value) { if (keyboardOpen.value) view.showKeyboard() else view.hideKeyboard() }
    LaunchedEffect(imeVisible) {
        if (imeWasVisible && !imeVisible) keyboardOpen.value = false
        imeWasVisible = imeVisible
    }

    // 返回键只有一个入口（见 DismissStack）：菜单、编辑器、确认框各自登记自己的层，
    // 都关完了才轮到「是否断开」
    BackToDismiss(onEmpty = { confirmExit = true; true })

    val imeBottom = WindowInsets.ime.asPaddingValues().calculateBottomPadding()
    val keysBar = if (imeVisible) (if (landscape) 36.dp else 44.dp) else 0.dp
    val navActions = listOf(SystemAction.BACK, SystemAction.HOME, SystemAction.RECENTS).filter { it in actions }
    val navBar = if (navActions.isNotEmpty() && settings.navKeys && !imeVisible) 48.dp else 0.dp
    // 画面不跟着键盘缩小：键盘和特殊键挡着多高告诉 RemoteView，它把画面（放不下时是光标所在的地方）挪到键盘上面
    val density = LocalDensity.current
    val imeInsetPx = if (imeVisible) with(density) { (imeBottom + keysBar).toPx() } else 0f
    LaunchedEffect(imeInsetPx, landscape) { view.setKeyboardInset(imeInsetPx) }

    // 横竖切换的过场：方向一变就把远端画面**彻底糊掉**（再压一层深色玻璃），中央一枚轨道球写着
    // 切换后的尺寸；等被控端按新方向重建了那块屏、新尺寸下的第一帧真的显示出来、尺寸再稳住，
    // 玻璃才淡出、画面由模糊转清晰。
    //
    // 三条硬规矩（和 iOS `SessionController.playTurn`、桌面端 `.turn-veil` 同一套参数）：
    // 1. 不按固定时长收场：原来这里是 `delay(420)`，420ms 里被控端那块屏常常还没重建完，收了也只是一闪；
    // 2. 不拿旧画面凑数：只认 `framesShown` 往上涨，模糊盖着的时候旧画面本来也看不见；
    // 3. 过场期间拦触摸、结束立刻放行：拦是下面那层透明的盾，收场同一个重组里撤掉，不留悬挂计时器。
    var turning by remember { mutableStateOf(false) }
    var turnSeen by remember { mutableStateOf(false) }
    // 首次连接（断线重连也一样）：一进来就把同一层过场盖上，一直转到被控端第一帧真的上屏。
    // 会话在进这个页面之前就连上了的时候（回列表再进来、直连很快）也没有"连接中"那一帧，同样按这个来 ——
    // iOS 见 `SessionController.trackConnectTurn`、桌面端见 `.turn-veil` 的 turning，三端一个行为
    var connecting by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) {
        // 会话复用时解码器已经在出帧了：没有过场可言，别糊一下
        if (session.framesShown.get() > 0) return@LaunchedEffect
        connecting = true
        // 等到第一帧，或者等满连接时限为止。等满之后这里只是把玻璃撤掉，真正"停掉这次连接、
        // 说一句、给重试"是 SessionStatus 做的（见它的 timedOut），两头不各说一套
        val until = SystemClock.elapsedRealtime() + CONNECT_GIVE_UP_MS
        while (SystemClock.elapsedRealtime() < until) {
            val p = session.phase.value
            if (session.framesShown.get() > 0) break
            if (p is RemoteSession.Phase.Failed || p is RemoteSession.Phase.Ended) break
            delay(TURN_POLL_MS)
        }
        if (session.framesShown.get() > 0) {
            // 第一帧到了再等画面「静下来」，别"亮一下就糊回去"。原来只是固定 delay(TURN_SETTLE_MS)，
            // 一到点就散，新画面常常还没顶上来。判据是「一段时间没有新帧上来」而不是「一直在来新帧」：
            // 画面完全静止时编码器本来就不发帧，那时候屏幕上那幅画就是稳的
            val settleUntil = SystemClock.elapsedRealtime() + TURN_GIVE_UP_MS
            var lastFrames = session.framesShown.get()
            var lastChange = SystemClock.elapsedRealtime()
            while (SystemClock.elapsedRealtime() < settleUntil) {
                delay(TURN_POLL_MS)
                val now = SystemClock.elapsedRealtime()
                val frames = session.framesShown.get()
                if (frames != lastFrames) {
                    lastFrames = frames
                    lastChange = now
                    continue
                }
                if (now - lastChange >= TURN_SETTLE_MS) break
            }
        }
        connecting = false
    }
    // 转屏 / 重建 / 首次连接共用同一层玻璃：谁在等就盖着谁（见下面的 turnBlur、turnDim、盾、轨道球）
    val veil = turning || connecting
    LaunchedEffect(landscape) {
        if (!turnSeen) {
            turnSeen = true
            return@LaunchedEffect
        }
        turning = true
        // 自适应分辨率关着时对方不会重建那块屏、尺寸永远不变：那种情况本机重排完就算切换完成
        val adaptive = settings.adaptiveRes
        val startSize = session.videoSize.value
        val startFrames = session.framesShown.get()
        val until = SystemClock.elapsedRealtime() + TURN_GIVE_UP_MS
        // 第一条：尺寸真的换了（对方重建了那块屏），并且新尺寸下的第一帧已经显示出来
        while (SystemClock.elapsedRealtime() < until) {
            val moved = !adaptive || session.videoSize.value != startSize
            if (moved && session.framesShown.get() > startFrames) break
            delay(TURN_POLL_MS)
        }
        // 第二条：等新画面「静下来」——尺寸不再变（对方还在连续重排时接着等，别在半路上就亮回来），
        // 并且最近 TURN_SETTLE_MS 里没有新帧上来。以前是「尺寸 250ms 没变就散」，散开时屏幕上
        // 常常还是调整前那张旧画面，要再等一会儿新画面才顶上来
        var size = session.videoSize.value
        var lastFrames = session.framesShown.get()
        var lastChange = SystemClock.elapsedRealtime()
        while (SystemClock.elapsedRealtime() < until) {
            delay(TURN_POLL_MS)
            val now = SystemClock.elapsedRealtime()
            val next = session.videoSize.value
            val frames = session.framesShown.get()
            if (next != size || frames != lastFrames) {
                size = next
                lastFrames = frames
                lastChange = now
                continue
            }
            if (now - lastChange >= TURN_SETTLE_MS) break
        }
        turning = false
    }
    // 进：26dp 模糊 + 一层深色 + 微缩，0.26s 前段陡的曲线，看着像"一下就糊了"；
    // 出：先是模糊散开、再亮起来，0.52s 收得更慢，这才叫"渐渐清晰"
    // API 31 以下没有实时模糊（RenderEffect 是 12 才有的），这时 blur 是空操作，只能靠压得更实
    val liveBlur = remember { canBlurLive() }
    val turnBlur by animateDpAsState(
        targetValue = if (veil && liveBlur) TURN_BLUR else 0.dp,
        animationSpec = tween(
            durationMillis = if (veil) TURN_IN_MS else TURN_OUT_MS,
            easing = if (veil) TURN_IN_CURVE else TURN_OUT_CURVE,
        ),
        label = "turnBlur",
    )
    val turnDim by animateFloatAsState(
        targetValue = if (veil) turnDimTarget(liveBlur) else 0f,
        animationSpec = tween(
            durationMillis = if (veil) TURN_IN_MS else TURN_OUT_MS,
            easing = if (veil) TURN_IN_CURVE else TURN_OUT_CURVE,
        ),
        label = "turnDim",
    )
    val turnScale by animateFloatAsState(
        targetValue = if (veil) 0.988f else 1f,
        animationSpec = tween(
            durationMillis = if (veil) TURN_IN_MS else TURN_OUT_MS,
            easing = if (veil) TURN_IN_CURVE else TURN_OUT_CURVE,
        ),
        label = "turnScale",
    )

    Box(Modifier.fillMaxSize().background(Color.Black)) {
        AndroidView(
            factory = { view },
            modifier = Modifier
                .fillMaxSize()
                .padding(bottom = navBar)
                // 画面区自己的尺寸（已经扣掉导航键条）报给会话：被控端按它建虚拟屏，首连才和显示区一样宽
                .onSizeChanged { session.setViewportPx(it.width, it.height) }
                // 过场期间整块画面做实时模糊（画面是 TextureView，在 View 层里，RenderEffect 够得着）：
                // 不是压暗到 0.08 那种"半透明的旧画面"，切换没成功之前什么细节都不该让人看见
                // materials-allow: 守则 2.2-8 过场过渡态，动画结束即复原，不用于静止功能层
                .blur(turnBlur, edgeTreatment = BlurredEdgeTreatment.Unbounded)
                .graphicsLayer {
                    scaleX = turnScale
                    scaleY = turnScale
                },
        )

        // 深色玻璃：压在模糊画面上的一层（顶亮底更暗，带一点反光），
        // 老设备（API < 31 实时模糊不生效）上单靠它也保证旧画面看不清
        if (veil || turnDim > 0.01f) {
            Box(
                Modifier
                    .matchParentSize()
                    .padding(bottom = navBar)
                    .background(
                        Brush.verticalGradient(
                            0f to Color(0xFF17171C).copy(alpha = turnDim * 0.86f),
                            0.42f to Color(0xFF0C0C10).copy(alpha = turnDim),
                            1f to Color(0xFF07070A).copy(alpha = turnDim * 0.96f),
                        ),
                    ),
            )
        }

        // 过渡期间铺一层透明的盾：手指还按在原地时不把误触发给对方的画面。
        // 收场时 `turning` 一变 false 它就连同玻璃一起没了，同一帧放行、不留悬挂计时器
        if (veil) {
            Box(
                Modifier.matchParentSize().clickable(
                    indication = null,
                    interactionSource = remember { MutableInteractionSource() },
                ) {},
            )
        }

        // 过场中央那枚玻璃球：方向 + 切换后的尺寸 + 一句进度；不拦触摸，收场自己淡掉
        AnimatedVisibility(
            visible = veil,
            enter = fadeIn(tween(TURN_IN_MS, easing = TURN_IN_CURVE)),
            exit = fadeOut(tween(TURN_OUT_MS, easing = TURN_OUT_CURVE)),
            modifier = Modifier.align(Alignment.Center),
        ) {
            TurnOrb(
                icon = if (landscape) Icons.Outlined.StayCurrentLandscape else Icons.Outlined.StayCurrentPortrait,
                // 远端还没按新方向报尺寸时先按宽高互换给出预期，报来了就换真值；
                // 首次连接没有"切换后的尺寸"这回事，球上不写数字
                size = if (connecting) {
                    null
                } else {
                    video?.let { (w, h) ->
                        val (a, b) = if ((w >= h) == landscape) w to h else h to w
                        "$a × $b"
                    }
                },
                connecting = connecting,
            )
        }

        val covered = SessionStatus(session, big = false, onExit = onExit, onRetry = onRetry)

        // 游戏按键：连上了、没盖住、没开键盘（键盘会挡住）、没在编辑时才显示；收起、换方案都先松开按着的键
        val live = phase == RemoteSession.Phase.Live && video != null
        val showGame = gameOn && live && !covered && !imeVisible && editor == null
        LaunchedEffect(showGame, gameLayout) { view.setGame(if (showGame) gameLayout else null) }

        // 被控端的提示（采集失败、不能操作……）和本机的问题
        val messages = notices.entries.filter { it.key !in dismissed }.map { it.key to Messages.notice(ctx, it.value, os) } +
            listOfNotNull(
                audioError?.let { "localAudio" to ctx.getString(R.string.audio_playback_failed, it) },
                (PRIVACY_NOTICE to ctx.getString(R.string.privacy_failed, privacyDetail ?: "—")).takeIf { privacy == PrivacyState.FAILED },
            ).filter { it.first !in dismissed }
        // 画面还没出来（过场玻璃还盖着）时这一列整列都不摆：解锁失败、采集失败这些会直接压在
        // 球和那句"正在连接"上，同一件事被说三遍。等第一帧上屏、玻璃散了再摆，这时候的提示
        // 才是用户能动手处理的（iOS 的 SessionBanner、桌面端的 top-stack 同一处理）
        if (editor == null && !veil) {
            // 这一列最多占屏幕六成高、放不下就在列里滚：状态信息多排 + 长文案提示时，原来是直接
            // 一路往下顶，最后一条就给顶到屏幕外面去了（横屏尤其明显）
            val noticeMax = (LocalConfiguration.current.screenHeightDp * 0.6f).dp
            Column(
                Modifier
                    .align(Alignment.TopCenter)
                    .windowInsetsPadding(WindowInsets.safeDrawing)
                    .padding(top = 6.dp, start = 12.dp, end = 12.dp)
                    .heightIn(max = noticeMax)
                    .verticalScroll(rememberScrollState()),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                // 横屏开着键盘时不显示状态信息：本来就没剩多高了
                if (settings.showStats && !covered && !(imeVisible && landscape)) StatsHud(session)
                messages.forEach { (key, text) ->
                    Box(Modifier.padding(horizontal = 44.dp)) {
                        NoticePill(text = text, onDismiss = { dismissed = dismissed + key })
                    }
                }
                // 对方锁着、还没在解：提示后面直接跟一颗「解锁」（和桌面端一样，不用翻悬浮菜单）
                if (unlockable && locked == true && unlockNow is UnlockState.Idle && UNLOCK_NOTICE !in dismissed) {
                    Box(Modifier.padding(horizontal = 44.dp)) {
                        NoticePill(
                            text = ctx.getString(R.string.unlock_locked),
                            action = ctx.getString(R.string.unlock_send) to { session.askUnlock(null) },
                            onDismiss = { dismissed = dismissed + UNLOCK_NOTICE },
                            icon = Icons.Outlined.Lock,
                            accent = Brand.c2,
                            solidAction = true,
                        )
                    }
                }
                // 没能解锁：提示后面直接跟一颗「重试」，点了就弹输密码的框（密码已存在时直接再发一次）
                (unlockNow as? UnlockState.Failed)?.let { failed ->
                    Box(Modifier.padding(horizontal = 44.dp)) {
                        NoticePill(
                            text = UnlockText.reason(ctx, failed.reason),
                            action = ctx.getString(R.string.unlock_retry) to { session.retryUnlock(failed.reason) },
                            onDismiss = { session.dismissUnlockFailure() },
                            solidAction = true,
                        )
                    }
                }
            }
        }

        // 组字中的文字（拼音等），显示在特殊键上方
        if (imeVisible && kb.composing.isNotEmpty()) {
            Surface(
                shape = RoundedCornerShape(10.dp),
                color = Color.Black.copy(alpha = 0.8f),
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .padding(bottom = imeBottom + keysBar + 8.dp),
            ) {
                Text(kb.composing, color = Color.White, modifier = Modifier.padding(horizontal = 14.dp, vertical = 8.dp), fontSize = 18.sp)
            }
        }

        if (imeVisible) {
            KeysBar(
                kb,
                os,
                compact = landscape,
                onHide = { keyboardOpen.value = false },
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .padding(bottom = imeBottom)
                    .height(keysBar),
            )
        } else if (navBar > 0.dp) {
            AndroidNavBar(
                navActions,
                { session.system(it) },
                Modifier
                    .align(Alignment.BottomCenter)
                    .height(navBar),
            )
        }

        // 菜单自己占一层：面板里「更多」展开着先收起来、各分类页回主菜单、主菜单关掉菜单
        // （一次只退一级，不一步跳回主菜单）。菜单没开就不占层，返回键直接落到下面
        DismissLayer(enabled = menu, level = DismissStack.Level.PANEL) {
            when {
                page != Page.MAIN -> page = Page.MAIN
                moreOpen -> moreOpen = false
                else -> menu = false
            }
            true
        }
        // 菜单：贴在球旁边的一列，不整页盖住画面（和 iOS 的悬浮球一样）；点画面上空闲处、拖动球都收起
        if (menu) {
            val scrim = remember { MutableInteractionSource() }
            Box(
                Modifier
                    .fillMaxSize()
                    .clickable(interactionSource = scrim, indication = null) { menu = false },
            )
            BoxWithConstraints(
                Modifier
                    .fillMaxSize()
                    // 和球一样只让开上下：面板也能贴到手机屏幕的左右边缘
                    .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Vertical))
                    .padding(bottom = imeBottom + keysBar + navBar),
            ) {
                val panelW = minOf(maxWidth * 0.86f, 360.dp)
                val ball = 48.dp
                val ballY = ((maxHeight - ball) * orbFy).coerceIn(0.dp, (maxHeight - ball).coerceAtLeast(0.dp))
                val ballBottom = ballY + ball
                // 球在下半屏就往上弹、在上半屏就往下弹：面板整块贴在球的上方 / 下方。
                // 竖向空间比横向长得多，这么摆球永远压不到面板上，高度也按让出来的那段算
                val above = ballY + ball / 2 > maxHeight / 2
                val gapBall = 6.dp
                val panelMaxH = minOf(
                    maxHeight * 0.86f,
                    if (above) (ballY - gapBall).coerceAtLeast(maxHeight * 0.34f)
                    else (maxHeight - ballBottom - gapBall).coerceAtLeast(maxHeight * 0.34f),
                )
                val menuScroll = rememberScrollState()
                LaunchedEffect(page) { menuScroll.scrollTo(0) }
                // 展开「更多」后三项接在下面：超过面板高度时往下滚，把新露出来的行带到眼前（等展开的高度稳定了再滚）
                LaunchedEffect(moreOpen) {
                    if (!moreOpen) return@LaunchedEffect
                    var last = -1
                    while (menuScroll.maxValue != last) {
                        last = menuScroll.maxValue
                        withFrameNanos { }
                    }
                    menuScroll.animateScrollTo(last)
                }
                Surface(
                    // 一整块圆角卡片（iOS「家庭」长按图标弹出的那种）：里面不再逐行加框 / 加圆底
                    shape = RoundedCornerShape(22.dp),
                    color = MaterialTheme.colorScheme.surfaceContainerHigh,
                    shadowElevation = 10.dp,
                    modifier = Modifier
                        .align(
                            when {
                                orbSide < 0.5f && above -> Alignment.BottomStart
                                orbSide < 0.5f -> Alignment.TopStart
                                above -> Alignment.BottomEnd
                                else -> Alignment.TopEnd
                            },
                        )
                        // 底边贴着球的上沿（或顶边贴球的下沿），和球彻底错开
                        .offset(y = if (above) -(maxHeight - ballY + gapBall) else ballBottom + gapBall)
                        // 面板上的空白处也吃掉点击，别漏到下面的遮罩把手关了
                        .pointerInput(Unit) { detectTapGestures { } }
                        // 离屏幕边缘只留 2dp：贴着球的那一侧能真正贴到手机上
                        .padding(horizontal = 2.dp)
                        .width(panelW)
                        .heightIn(max = panelMaxH),
                ) {
                    Column(
                        Modifier
                            .verticalScroll(menuScroll)
                            .padding(vertical = 6.dp),
                    ) {
                        when (page) {
                            Page.MAIN -> MainMenu(
                                session, name, landscape,
                                gameOn = gameOn,
                                hidden = settings.hiddenChips,
                                moreOpen = moreOpen,
                                onMore = { moreOpen = !moreOpen },
                                onRotate = {
                                    menu = false
                                    onRotate()
                                },
                                onKeyboard = {
                                    menu = false
                                    keyboardOpen.value = true
                                },
                                onPage = { page = it },
                                onClose = { menu = false },
                                onDisconnect = {
                                    menu = false
                                    confirmExit = true
                                },
                            )
                            // 6 个分类页的上一级是主菜单：标题栏返回和系统返回键都只退一层
                            Page.VIDEO -> SubPage(stringResource(R.string.cat_video), { page = Page.MAIN }) {
                                VideoCategoryPage(
                                    session = session,
                                    view = view,
                                    os = os,
                                    settings = settings,
                                    onUpdate = { update -> app.updateSettings(update) },
                                    onClose = { menu = false },
                                )
                            }
                            Page.AUDIO -> SubPage(stringResource(R.string.cat_audio), { page = Page.MAIN }) {
                                AudioCategoryPage(session)
                            }
                            Page.MOUSE_TOUCH -> SubPage(stringResource(R.string.cat_mouse_touch), { page = Page.MAIN }) {
                                MouseTouchCategoryPage(
                                    session = session,
                                    os = os,
                                    mode = mode,
                                    settings = settings,
                                    onMode = { mode = it },
                                    onUpdate = { update -> app.updateSettings(update) },
                                )
                            }
                            Page.KEYBOARD -> SubPage(stringResource(R.string.cat_keyboard), { page = Page.MAIN }) {
                                KeyboardCategoryPage(
                                    session = session,
                                    os = os,
                                    actions = actions,
                                    settings = settings,
                                    onUpdate = { update -> app.updateSettings(update) },
                                    onSendCombo = { codes ->
                                        kb.chord(codes)
                                        menu = false
                                    },
                                    onSendAction = { a ->
                                        session.system(a)
                                        menu = false
                                    },
                                    onClose = { menu = false },
                                )
                            }
                            Page.ON_SCREEN_KEYS -> SubPage(stringResource(R.string.cat_on_screen_keys), { page = Page.MAIN }) {
                                if (os != OsKind.ANDROID && os != OsKind.IOS) {
                                    GamePage(
                                        session.code,
                                        onEdit = { l ->
                                            menu = false
                                            keyboardOpen.value = false
                                            app.games.setDevice(session.code, on = true, layout = l.id)
                                            editor = view.newEditor(l)
                                        },
                                        onClose = { menu = false },
                                    )
                                } else {
                                    ToggleRow(
                                        title = stringResource(R.string.nav_keys),
                                        desc = stringResource(R.string.nav_keys_desc),
                                        checked = settings.navKeys,
                                    ) { v -> app.updateSettings { it.copy(navKeys = v) } }
                                }
                            }
                            Page.HELP -> SubPage(stringResource(R.string.menu_help), { page = Page.MAIN }) {
                                GestureHelp(gm)
                            }
                        }
                    }
                }
            }
        }

        if (!covered && editor == null) {
            MenuHandle(
                bottomInset = imeBottom + keysBar + navBar,
                side = orbSide,
                fy = orbFy,
                open = menu,
                doubleTapKeyboard = settings.doubleTapKeyboard,
                onToggle = {
                    if (menu) {
                        menu = false
                    } else {
                        page = Page.MAIN
                        menu = true
                    }
                },
                onDoubleTap = { keyboardOpen.value = !keyboardOpen.value },
                onDragging = { menu = false },
                onMoved = { s, f ->
                    orbSide = s
                    orbFy = f
                    orbPrefs.edit().putFloat("side", s).putFloat("fy", f).apply()
                },
            )
        }

        if (showTips && !covered) {
            GestureTips(gm, onDone = {
                app.updateSettings { it.copy(tipsSeen = it.tipsSeen + tipKey) }
            })
        } else if (showGame && GAME_TIPS !in settings.tipsSeen) {
            // 第一次打开游戏按键：说明怎么按、空白处怎么转视角、在哪里改
            GameTips(onDone = {
                app.updateSettings { it.copy(tipsSeen = it.tipsSeen + GAME_TIPS) }
            })
        }

        editor?.let { ed ->
            GameEditOverlay(
                ed,
                onCancel = { editor = null },
                onDone = {
                    app.games.save(ed.layout)
                    editor = null
                },
            )
        }
    }

    // 该输解锁密码了（自动流程发现没存密码、或者用户点了菜单、或者点了画面上那条提示的「重试」）
    (unlockNow as? UnlockState.Asking)?.let { UnlockDialog(session, it.reason) }

    if (confirmExit) {
        ConfirmDialog(
            title = stringResource(R.string.disconnect_title),
            text = stringResource(R.string.disconnect_text, name.ifBlank { Code.format(session.code) }),
            confirm = stringResource(R.string.disconnect),
            destructive = true,
            onDismiss = { confirmExit = false },
            onConfirm = {
                confirmExit = false
                onExit()
            },
        )
    }
}

/** 看过游戏按键的说明（Settings.tipsSeen） */
private const val GAME_TIPS = "game"

/** 画面上方“防窥模式没能打开”的提示（关掉了就记在 dismissed 里） */
private const val PRIVACY_NOTICE = "privacy"

// ───────────────────────────── 浮动圆钮 ─────────────────────────────

/**
 * 可以拖动的圆钮（和 iOS 的悬浮球同一套）：点一下叫出 / 收起菜单，拖动时菜单收起、松手弹回最近的左 / 右边，
 * 落点记着，下次接进来还在原处；开启 [doubleTapKeyboard] 时双击直接开关键盘。
 */
@Composable
private fun MenuHandle(
    bottomInset: androidx.compose.ui.unit.Dp,
    side: Float, // 0 左 1 右
    fy: Float, // 纵向位置（比例）
    open: Boolean,
    doubleTapKeyboard: Boolean,
    onToggle: () -> Unit,
    onDoubleTap: () -> Unit,
    onDragging: () -> Unit,
    onMoved: (Float, Float) -> Unit,
) {
    val density = LocalDensity.current
    val currentToggle by rememberUpdatedState(onToggle)
    val currentDoubleTap by rememberUpdatedState(onDoubleTap)
    val currentDragging by rememberUpdatedState(onDragging)
    val currentMoved by rememberUpdatedState(onMoved)
    var drag by remember { mutableStateOf<Pair<Float, Float>?>(null) }
    val size = 48.dp
    BoxWithConstraints(
        Modifier
            .fillMaxSize()
            // 只让开上下（状态栏 / 手势条）：左右用手机屏幕的物理边缘，横屏时刘海那一侧的 inset 会占掉 50~60dp，
            // 带着它球就停在离屏幕边缘一大截的地方
            .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Vertical))
            .padding(bottom = bottomInset),
    ) {
        val wPx = with(density) { maxWidth.toPx() }
        val hPx = with(density) { maxHeight.toPx() }
        val sPx = with(density) { size.toPx() }
        // 贴边时只留 3dp：球真的贴住屏幕的左右边缘
        val margin = with(density) { 3.dp.toPx() }
        val restX = if (side < 0.5f) margin else wPx - sPx - margin
        val restY = (fy * (hPx - sPx)).coerceIn(0f, (hPx - sPx).coerceAtLeast(0f))
        // 松手后弹到边上（拖动的时候直接跟手）
        val snapX by animateFloatAsState(restX, spring(dampingRatio = 0.8f, stiffness = 900f))
        val snapY by animateFloatAsState(restY, spring(dampingRatio = 0.8f, stiffness = 900f))
        val x = drag?.first ?: snapX
        val y = drag?.second ?: snapY
        Box(
            Modifier
                .offset { IntOffset(x.roundToInt(), y.roundToInt()) }
                .size(size)
                .alpha(if (open || drag != null) 1f else 0.75f)
                .clip(CircleShape)
                // 中性深底 + 细描边，和 iOS 的悬浮球同一个观感（不再用彩色的渐变球）
                .background(Color(0xFF17191D).copy(alpha = 0.86f))
                .border(1.dp, Color.White.copy(alpha = 0.16f), CircleShape)
                .pointerInput(wPx, hPx) {
                    detectDragGestures(
                        onDragStart = {
                            currentDragging()
                            drag = restX to restY
                        },
                        onDragEnd = {
                            val (dx, dy) = drag ?: return@detectDragGestures
                            currentMoved(
                                if (dx + sPx / 2 < wPx / 2) 0f else 1f,
                                if (hPx > sPx) (dy / (hPx - sPx)).coerceIn(0f, 1f) else 0f,
                            )
                            drag = null
                        },
                        onDragCancel = { drag = null },
                    ) { change, amount ->
                        change.consume()
                        val (cx, cy) = drag ?: (restX to restY)
                        drag = (cx + amount.x).coerceIn(0f, wPx - sPx) to (cy + amount.y).coerceIn(0f, hPx - sPx)
                    }
                }
                .then(
                    if (doubleTapKeyboard) {
                        Modifier.pointerInput(Unit) {
                            detectTapGestures(
                                onTap = { currentToggle() },
                                onDoubleTap = { currentDoubleTap() },
                            )
                        }
                    } else {
                        Modifier.clickable(onClick = currentToggle)
                    },
                ),
            contentAlignment = Alignment.Center,
        ) {
            Icon(
                if (open) Icons.Outlined.Close else Icons.Outlined.GridView,
                contentDescription = stringResource(R.string.menu),
                tint = Color.White,
                modifier = Modifier.size(20.dp),
            )
        }
    }
}

// ───────────────────────────── 画面上方的状态信息 ─────────────────────────────

/**
 * 远程画面上方的状态信息（设置里打开）：走的路、编码格式、帧率、分辨率、码率、解码器、解码耗时、延迟、抖动、卡顿帧；
 * 还不知道的是 "--"。会话的状态自己取：每秒、每半秒都在变，放在 [PhoneSession] 里取的话整个画面跟着重组（关着也一样）。
 * 没有接着点击的东西，按在上面照样落到下面的画面上。
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun StatsHud(session: RemoteSession) {
    val stats by session.stats.collectAsState()
    val encoder by session.encoder.collectAsState()
    val decoder by session.decoderStats.collectAsState()
    val video by session.videoSize.collectAsState()
    val st = stats
    val dec = decoder
    val none = "--"
    val (w, h) = video ?: st?.takeIf { it.width > 0 }?.let { it.width to it.height } ?: (0 to 0)
    // 走的路：收到画面之后才知道
    val link = st?.takeIf { w > 0 }?.let { stringResource(if (it.direct) R.string.hud_path_direct else R.string.hud_path_relayed) } ?: none
    // 编码格式：短名 + 软硬标识并成一项（Web / iOS / TV 一致），硬解的 H/W 用 warn 橙高亮，软解 S/W 用次要色。
    // 以前是「编码格式: H265」「解码器: 硬件」两项中文，占地方又和别端不一样。
    val codecHw = dec?.hardware ?: encoder?.hardware
    val codec = (dec?.codec ?: encoder?.codec)?.let { c ->
        buildAnnotatedString {
            append(c.label)
            if (codecHw != null) {
                append(" ")
                withStyle(SpanStyle(color = if (codecHw) Home.warn else Color.White.copy(alpha = 0.7f))) {
                    append(if (codecHw) "H/W" else "S/W")
                }
            }
        }
    } ?: AnnotatedString(none)
    val fps = st?.let { "%.1f fps".format(Locale.US, it.fps) } ?: none
    val resolution = if (w > 0) "$w×$h px" else none
    val bitrate = st?.kbps?.takeIf { it > 0f }?.let {
        if (it >= 1000f) "%.1f Mbps".format(Locale.US, it / 1000f) else "${it.roundToInt()} kbps"
    } ?: none
    val decodeTime = dec?.decodeMs?.let { "%.1f ms".format(Locale.US, it) } ?: none
    val rtt = st?.rttMs?.let { "${it.roundToInt()} ms" } ?: none
    val jitter = st?.jitterMs?.let { "%.1f ms".format(Locale.US, it) } ?: none
    val stall = st?.let { "%.1f%%".format(Locale.US, it.stallPct) } ?: none

    Box(
        Modifier
            .widthIn(max = 680.dp)
            .clip(RoundedCornerShape(10.dp))
            .background(Color.Black.copy(alpha = 0.65f))
            .border(1.dp, Color.White.copy(alpha = 0.22f), RoundedCornerShape(10.dp))
            .padding(horizontal = 12.dp, vertical = 7.dp),
    ) {
        // 多排折行：装不下就换到下一排，不横滑——横滑会把后面的项藏到屏幕外，看不到也不知道能滑。
        FlowRow(
            horizontalArrangement = Arrangement.spacedBy(12.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            HudItem(stringResource(R.string.hud_connection), link)
            HudItem(stringResource(R.string.hud_codec), codec)
            HudItem(stringResource(R.string.hud_fps), fps)
            HudItem(stringResource(R.string.hud_resolution), resolution)
            HudItem(stringResource(R.string.hud_bitrate), bitrate)
            HudItem(stringResource(R.string.hud_decode_time), decodeTime)
            HudItem(stringResource(R.string.hud_rtt), rtt)
            HudItem(stringResource(R.string.hud_jitter), jitter)
            HudItem(stringResource(R.string.hud_stall), stall)
        }
    }
}

@Composable
private fun HudItem(label: String, value: String) = HudItem(label, AnnotatedString(value))

/** 值可以带局部着色（编码项把 H/W 染成 warn 橙、S/W 染成次要色）。 */
@Composable
private fun HudItem(label: String, value: AnnotatedString) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Text(
            "$label: ",
            color = Color.White.copy(alpha = 0.7f),
            fontSize = 11.sp,
            lineHeight = 14.sp,
            maxLines = 1,
        )
        Text(
            value,
            color = Color.White,
            fontSize = 11.sp,
            lineHeight = 14.sp,
            fontWeight = FontWeight.SemiBold,
            style = MaterialTheme.typography.labelSmall.copy(fontFeatureSettings = "tnum"),
            maxLines = 1,
        )
    }
}

// ───────────────────────────── 菜单 ─────────────────────────────

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun MainMenu(
    session: RemoteSession,
    name: String,
    landscape: Boolean,
    gameOn: Boolean,
    /** 设置 → 远程控制栏里关掉的低频按钮：不在菜单里出现 */
    hidden: Set<String>,
    moreOpen: Boolean,
    onMore: () -> Unit,
    onRotate: () -> Unit,
    onKeyboard: () -> Unit,
    onPage: (Page) -> Unit,
    onClose: () -> Unit,
    onDisconnect: () -> Unit,
) {
    val stats by session.stats.collectAsState()
    val video by session.videoSize.collectAsState()
    val encoder by session.encoder.collectAsState()
    val audioOn by session.audioOn.collectAsState()
    val mouseLock by session.mouseLock.collectAsState()
    val hostOs by session.hostOs.collectAsState()

    Row(
        Modifier.padding(start = 18.dp, end = 4.dp, top = 14.dp, bottom = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        OsAvatar(hostOs, 40.dp)
        Spacer(Modifier.width(12.dp))
        Column(Modifier.weight(1f)) {
            Text(name.ifBlank { Code.format(session.code) }, style = MaterialTheme.typography.titleMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
            // 不显示控制码（安全码 / 六位数字码），其余运行信息照旧：编码格式、分辨率、帧率、延时、
            // 码率、直连/中转（Web / iOS / TV 同一策略）
            val sub = MaterialTheme.colorScheme.onSurfaceVariant
            // 编码格式：短名 + 软硬标识，硬解的 H/W 用 warn 橙高亮，软解的 S/W 用次要色
            val codecPart = encoder?.let { e ->
                buildAnnotatedString {
                    append(e.codec.label)
                    append(" ")
                    withStyle(SpanStyle(color = if (e.hardware) Home.warn else sub.copy(alpha = 0.7f))) {
                        append(if (e.hardware) "H/W" else "S/W")
                    }
                }
            }
            val parts = listOfNotNull(
                codecPart,
                (video ?: stats?.takeIf { it.width > 0 }?.let { it.width to it.height })?.let { AnnotatedString("${it.first}×${it.second} px") },
                stats?.let { AnnotatedString("${it.fps.roundToInt()} fps") },
                stats?.rttMs?.let { AnnotatedString(stringResource(R.string.latency_ms, it.roundToInt())) },
                stats?.let { AnnotatedString(if (it.kbps >= 1000) "%.1f Mbps".format(it.kbps / 1000) else "${it.kbps.roundToInt()} kbps") },
                // 画面走的路：收到画面之后才知道
                stats?.takeIf { it.width > 0 }?.let { AnnotatedString(stringResource(if (it.direct) R.string.path_direct else R.string.path_relayed)) },
            )
            // 一行放不下就整行不占位（以前拿控制码兜底，现在宁可空着也不显示控制码）
            val line = if (parts.isEmpty()) null else buildAnnotatedString {
                parts.forEachIndexed { i, p ->
                    if (i > 0) append(" · ")
                    append(p)
                }
            }
            if (line != null) {
                Text(
                    line,
                    style = MaterialTheme.typography.bodySmall,
                    color = sub,
                )
            }
        }
        IconButton(onClick = onClose) { Icon(Icons.Outlined.Close, stringResource(R.string.close)) }
    }
    // 组一：最高频的单步动作 + 当前画面设置，图标只上色、没有圆形底色块
    MenuListRow(Icons.Outlined.Keyboard, stringResource(R.string.menu_keyboard), onClick = onKeyboard)
    MenuListRow(
        if (audioOn) Icons.AutoMirrored.Outlined.VolumeUp else Icons.AutoMirrored.Outlined.VolumeOff,
        stringResource(if (audioOn) R.string.menu_sound_on else R.string.menu_sound_off),
        active = audioOn,
    ) { session.setAudio(!audioOn) }
    if ("rotate" !in hidden) {
        MenuListRow(
            if (landscape) Icons.Outlined.StayCurrentPortrait else Icons.Outlined.StayCurrentLandscape,
            stringResource(if (landscape) R.string.menu_to_portrait else R.string.menu_to_landscape),
            onClick = onRotate,
        )
    }
    MenuListRow(Icons.Outlined.Tune, stringResource(R.string.cat_video), chevron = true) { onPage(Page.VIDEO) }

    MenuDivider()

    // 组二：还要再弹一层的二级页，右边箭头表示后面还有内容
    MenuListRow(Icons.Outlined.Mouse, stringResource(R.string.cat_mouse_touch), active = mouseLock, chevron = true) { onPage(Page.MOUSE_TOUCH) }
    if ("keyboard" !in hidden) {
        MenuListRow(Icons.Outlined.KeyboardCommandKey, stringResource(R.string.cat_keyboard), chevron = true) { onPage(Page.KEYBOARD) }
    }
    // 「更多」不跳页：点一下在这一行下面展开，再点一下收起，箭头跟着转 90° 朝下
    MenuListRow(Icons.Outlined.MoreHoriz, stringResource(R.string.menu_more), chevron = true, expanded = moreOpen, onClick = onMore)
    AnimatedVisibility(
        visible = moreOpen,
        enter = expandVertically() + fadeIn(),
        exit = shrinkVertically() + fadeOut(),
    ) {
        // 展开的三项接在「更多」下面，后面的分组线和断开被往下推；整列超过面板高度时由外层竖向滚动接住
        Column { MoreMenu(session, gameOn, hidden, onPage = onPage) }
    }

    MenuDivider()

    // 组三：断开留在最外面：藏进「更多」里要点两次，容易着急
    MenuListRow(Icons.AutoMirrored.Outlined.Logout, stringResource(R.string.disconnect), danger = true, onClick = onDisconnect)
}

/**
 * 「更多」就地展开的三项：音频 / 屏幕按键 / 手势说明（与 iOS 端 more 那一段同一套顺序）。
 * 不再单独占一页：展开后直接接在主栏「更多」那一行下面，视频与画面、鼠标与触控、键盘与输入已经在主栏第二组
 */
@Composable
private fun MoreMenu(
    session: RemoteSession,
    gameOn: Boolean,
    hidden: Set<String>,
    onPage: (Page) -> Unit,
) {
    val audioOn by session.audioOn.collectAsState()
    val avSyncOn by session.avSyncOn.collectAsState()

    if ("audio" !in hidden) {
        MenuListRow(Icons.AutoMirrored.Outlined.VolumeUp, stringResource(R.string.cat_audio), active = avSyncOn && audioOn, chevron = true) { onPage(Page.AUDIO) }
    }
    if ("game" !in hidden) {
        MenuListRow(Icons.Outlined.SportsEsports, stringResource(R.string.cat_on_screen_keys), active = gameOn, chevron = true) { onPage(Page.ON_SCREEN_KEYS) }
    }
    if ("help" !in hidden) {
        MenuListRow(Icons.AutoMirrored.Outlined.HelpOutline, stringResource(R.string.menu_help), chevron = true) { onPage(Page.HELP) }
    }
}

/** 二级页里选一种操作方式：一行「图标 + 标题/描述 + 右侧勾」，没有边框也没有卡片底色 */
@Composable
private fun ModeCard(icon: ImageVector, title: String, desc: String, selected: Boolean, modifier: Modifier = Modifier, onClick: () -> Unit) {
    val c = MaterialTheme.colorScheme
    Row(
        modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(12.dp))
            .clickable(onClick = onClick)
            .padding(start = 18.dp, end = 16.dp, top = 12.dp, bottom = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(icon, null, tint = if (selected) c.primary else c.onSurface, modifier = Modifier.size(22.dp))
        Spacer(Modifier.width(14.dp))
        Column(Modifier.weight(1f)) {
            Text(title, style = MaterialTheme.typography.bodyLarge, color = if (selected) c.primary else c.onSurface)
            Text(desc, style = MaterialTheme.typography.bodySmall, color = c.onSurfaceVariant)
        }
        if (selected) {
            Spacer(Modifier.width(12.dp))
            Icon(Icons.Outlined.Check, null, tint = c.primary, modifier = Modifier.size(20.dp))
        }
    }
}

/**
 * 菜单里的一行：左边图标（只上色、没有底色块）+ 文字，右边可选箭头。
 * 行高 50dp、图标 22dp、图标与文字间 14dp，全部行共用同一套间距，行与行之间不加框线。
 * [expanded] 只对带箭头的行有意义：「更多」展开时箭头转 90° 朝下（和 iOS 一样让箭头跟着状态走）
 */
@Composable
private fun MenuListRow(
    icon: ImageVector,
    label: String,
    active: Boolean = false,
    danger: Boolean = false,
    enabled: Boolean = true,
    chevron: Boolean = false,
    expanded: Boolean = false,
    onClick: () -> Unit,
) {
    val c = MaterialTheme.colorScheme
    Row(
        Modifier
            .fillMaxWidth()
            .height(50.dp)
            .clip(RoundedCornerShape(12.dp))
            .clickable(enabled = enabled, onClick = onClick)
            .alpha(if (enabled) 1f else 0.38f)
            .padding(horizontal = 18.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(
            icon,
            null,
            tint = when {
                danger -> c.error
                active -> c.primary
                else -> c.onSurface
            },
            modifier = Modifier.size(22.dp),
        )
        Spacer(Modifier.width(14.dp))
        Text(
            label,
            style = MaterialTheme.typography.bodyLarge,
            color = if (danger) c.error else c.onSurface,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f),
        )
        if (chevron) {
            Spacer(Modifier.width(10.dp))
            // 箭头的转动跟展开状态一起走，展开时朝下
            val turn by animateFloatAsState(if (expanded) 90f else 0f, label = "chevron")
            Icon(
                Icons.Outlined.ChevronRight,
                null,
                tint = c.onSurfaceVariant.copy(alpha = 0.7f),
                modifier = Modifier
                    .size(16.dp)
                    .rotate(turn),
            )
        }
    }
}

/** 分组之间只用一根细分隔线（0.5dp、白 8%），左端缩进到文字位置，不画框 */
@Composable
private fun MenuDivider() {
    HorizontalDivider(
        modifier = Modifier.padding(start = 54.dp, end = 18.dp),
        thickness = 0.5.dp,
        color = Color.White.copy(alpha = 0.08f),
    )
}

@Composable
private fun SubPage(title: String, onBack: () -> Unit, content: @Composable () -> Unit) {
    Row(
        Modifier
            .padding(start = 4.dp, end = 12.dp)
            .height(56.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Outlined.ArrowBack, stringResource(R.string.back)) }
        Text(title, style = MaterialTheme.typography.titleMedium)
    }
    content()
}

private data class Combo(val label: Int, val codes: List<String>)

private fun combos(os: OsKind): List<Combo> = when (os) {
    OsKind.MAC -> listOf(
        Combo(R.string.combo_cmd_tab, listOf("MetaLeft", "Tab")),
        Combo(R.string.combo_spotlight, listOf("MetaLeft", "Space")),
        Combo(R.string.combo_mission_control, listOf("ControlLeft", "ArrowUp")),
        Combo(R.string.combo_cmd_w, listOf("MetaLeft", "KeyW")),
        Combo(R.string.combo_cmd_q, listOf("MetaLeft", "KeyQ")),
        Combo(R.string.combo_force_quit, listOf("MetaLeft", "AltLeft", "Escape")),
        Combo(R.string.combo_lock_mac, listOf("ControlLeft", "MetaLeft", "KeyQ")),
        Combo(R.string.combo_screenshot_mac, listOf("MetaLeft", "ShiftLeft", "Digit5")),
        Combo(R.string.combo_copy_mac, listOf("MetaLeft", "KeyC")),
        Combo(R.string.combo_paste_mac, listOf("MetaLeft", "KeyV")),
        Combo(R.string.combo_undo_mac, listOf("MetaLeft", "KeyZ")),
    )
    else -> listOf(
        Combo(R.string.combo_ctrl_alt_del, listOf("ControlLeft", "AltLeft", "Delete")),
        Combo(R.string.combo_alt_tab, listOf("AltLeft", "Tab")),
        Combo(R.string.combo_win, listOf("MetaLeft")),
        Combo(R.string.combo_win_d, listOf("MetaLeft", "KeyD")),
        Combo(R.string.combo_win_e, listOf("MetaLeft", "KeyE")),
        Combo(R.string.combo_win_l, listOf("MetaLeft", "KeyL")),
        Combo(R.string.combo_alt_f4, listOf("AltLeft", "F4")),
        Combo(R.string.combo_task_manager, listOf("ControlLeft", "ShiftLeft", "Escape")),
        Combo(R.string.combo_copy, listOf("ControlLeft", "KeyC")),
        Combo(R.string.combo_paste, listOf("ControlLeft", "KeyV")),
        Combo(R.string.combo_undo, listOf("ControlLeft", "KeyZ")),
        Combo(R.string.combo_print_screen, listOf("PrintScreen")),
    )
}

/** 控制 Mac 时互换外接键盘的 Ctrl 和 ⌘：只换键盘上的键，下面的快捷键和键盘上方的特殊键不变。按设备记住 */
@Composable
private fun SwapCtrlCommand(session: RemoteSession) {
    val on by session.swapCtrlCommand.collectAsState()
    ToggleRow(
        title = stringResource(R.string.swap_ctrl_command),
        desc = stringResource(R.string.swap_ctrl_command_desc),
        checked = on,
    ) { session.setSwapCtrlCommand(it) }
}

@Composable
private fun Shortcuts(os: OsKind, onSend: (List<String>) -> Unit) {
    combos(os).forEach { c ->
        Text(
            stringResource(c.label),
            style = MaterialTheme.typography.bodyLarge,
            modifier = Modifier
                .fillMaxWidth()
                .clickable { onSend(c.codes) }
                .padding(start = 18.dp, end = 18.dp, top = 13.dp, bottom = 13.dp),
        )
    }
}

/** 系统操作的名字 */
@Composable
fun actionLabel(a: SystemAction): String = stringResource(
    when (a) {
        SystemAction.BACK -> R.string.action_back
        SystemAction.HOME -> R.string.action_home
        SystemAction.RECENTS -> R.string.action_recents
        SystemAction.NOTIFICATIONS -> R.string.action_notifications
        SystemAction.QUICK_SETTINGS -> R.string.action_quick_settings
        SystemAction.SCREENSHOT -> R.string.action_screenshot
        SystemAction.LOCK_SCREEN -> R.string.action_lock_screen
        SystemAction.POWER_MENU -> R.string.action_power_menu
        SystemAction.VOLUME_UP -> R.string.action_volume_up
        SystemAction.VOLUME_DOWN -> R.string.action_volume_down
    },
)

@Composable
private fun SystemActions(actions: List<SystemAction>, onSend: (SystemAction) -> Unit) {
    actions.forEach { a ->
        Text(
            actionLabel(a),
            style = MaterialTheme.typography.bodyLarge,
            modifier = Modifier
                .fillMaxWidth()
                .clickable { onSend(a) }
                .padding(start = 18.dp, end = 18.dp, top = 13.dp, bottom = 13.dp),
        )
    }
}

@Composable
private fun Displays(session: RemoteSession, onDone: () -> Unit) {
    val displays by session.displays.collectAsState()
    val current by session.currentDisplay.collectAsState()
    displays.forEach { d ->
        Row(
            Modifier
                .fillMaxWidth()
                .clickable {
                    session.selectDisplay(d.index)
                    onDone()
                }
                .padding(horizontal = 16.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            RadioButton(selected = d.index == current, onClick = null)
            Spacer(Modifier.width(12.dp))
            Column {
                Text(
                    stringResource(R.string.display_n, d.index + 1) + if (d.primary) " · " + stringResource(R.string.display_primary) else "",
                    style = MaterialTheme.typography.bodyLarge,
                )
                Text("${d.width} × ${d.height}", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun Quality(session: RemoteSession) {
    val q by session.quality.collectAsState()
    val hello by session.hello.collectAsState()
    val encoder by session.encoder.collectAsState()
    val current = Preset.match(q)
    // 第 6 档「自定义」是否摊开：点它只开合下面三项手动设置，不偷偷改当前值
    // （当前值对不上任何预设时它本来就是选中态，这时默认摊开）
    var customOpen by remember { mutableStateOf(false) }
    // 预设：五档 + 第 6 档「自定义」一行分段，和 iOS 的「声音与画质」面板、桌面端的画质面板同一形态。
    // 原来每档各带一行说明（五档十行），面板矮，先看到的应该是按钮；说明只给选中的那一档留一行摘要
    FlowRow(
        Modifier.padding(horizontal = 18.dp),
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Preset.entries.forEach { p ->
            FilterChip(
                selected = p == current,
                onClick = {
                    session.setQuality(p.quality(q.codec).copy(manualCodec = q.manualCodec))
                    customOpen = false
                },
                label = { Text(presetName(p)) },
            )
        }
        FilterChip(
            selected = current == null,
            onClick = { customOpen = !customOpen },
            label = { Text(stringResource(R.string.preset_custom)) },
        )
    }
    Text(
        current?.let { presetDesc(it) } ?: customDesc(q.maxShort, q.fps, q.kbps),
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        maxLines = 1,
        modifier = Modifier.padding(start = 18.dp, end = 18.dp, top = 6.dp, bottom = 2.dp),
    )
    if (customOpen || current == null) {
        // 自定义的三项：改哪项发哪项，其余保持当前值（编码格式的选择方式也不动）
        QualitySeg(
            R.string.quality_res,
            listOf("720p", "1080p", "1440p", stringResource(R.string.quality_res_original)),
            listOf(720, 1080, 1440, 0), q.maxShort,
        ) { session.setQuality(q.copy(maxShort = it)) }
        QualitySeg(R.string.quality_fps, listOf("60", "90", "120"), listOf(60, 90, 120), q.fps) {
            session.setQuality(q.copy(fps = it))
        }
        QualitySeg(
            R.string.quality_kbps, listOf("1.2", "4", "8", "16", "30"),
            listOf(1200, 4000, 8000, 16000, 30000), q.kbps,
        ) { session.setQuality(q.copy(kbps = it)) }
    }
    MenuDivider()
    Text(stringResource(R.string.codec), style = MaterialTheme.typography.titleSmall, modifier = Modifier.padding(start = 18.dp, end = 18.dp, top = 10.dp, bottom = 4.dp))
    val hostCodecs = hello?.codecs ?: listOf(Codec.H264)
    FlowRow(Modifier.padding(horizontal = 18.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Codec.PRIORITY.reversed().forEach { c ->
            val ok = c in hostCodecs && c in VideoDecoder.decodable
            FilterChip(
                selected = q.codec == c,
                onClick = { session.setQuality(q.copy(codec = c)) },
                enabled = ok,
                label = { Text(c.label) },
            )
        }
    }
    encoder?.let { e ->
        Text(
            stringResource(R.string.encoder_info, e.codec.label, e.width, e.height, e.name, stringResource(if (e.hardware) R.string.hardware else R.string.software)),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.padding(start = 18.dp, end = 18.dp, top = 8.dp, bottom = 8.dp),
        )
    }
}

/** 「自定义」选中时的摘要：把当前三项值列出来（和 iOS、桌面端同一写法） */
@Composable
private fun customDesc(maxShort: Int, fps: Int, kbps: Int): String {
    val res = if (maxShort == 0) stringResource(R.string.quality_res_original) else "${maxShort}p"
    val mbps = kbps / 1000.0
    val rate = if (mbps >= 10) "${(mbps + 0.5).toInt()} Mbps" else "%.1f Mbps".format(mbps)
    return "$res · $fps fps · $rate"
}

/** 「自定义」展开后的一行：小标题 + 一排分段（当前值不在选项里就都不选中） */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun QualitySeg(title: Int, labels: List<String>, values: List<Int>, value: Int,
                       onPick: (Int) -> Unit) {
    val sel = values.indexOf(value)
    Column(Modifier.padding(start = 18.dp, end = 18.dp, top = 6.dp)) {
        Text(
            stringResource(title),
            style = MaterialTheme.typography.labelMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        FlowRow(Modifier.padding(top = 4.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            labels.forEachIndexed { k, label ->
                FilterChip(
                    selected = k == sel,
                    onClick = { onPick(values[k]) },
                    label = { Text(label) },
                )
            }
        }
    }
}

/** 分类 1：视频与画面（状态浮窗、适应当前画面、画质/编码、多屏切换、防窥模式） */
@Composable
private fun VideoCategoryPage(
    session: RemoteSession,
    view: RemoteView,
    os: OsKind,
    settings: Settings,
    onUpdate: ((Settings) -> Settings) -> Unit,
    onClose: () -> Unit,
) {
    val displays by session.displays.collectAsState()
    val privacy by session.privacyState.collectAsState()

    ToggleRow(
        title = stringResource(R.string.show_stats),
        desc = stringResource(R.string.show_stats_desc),
        checked = settings.showStats,
    ) { v -> onUpdate { it.copy(showStats = v) } }
    // 横竖屏跟着系统那把锁（系统的自动旋转 / 旋转锁定）走，App 不再自己判断，所以这里没有「自动旋转」开关。
    // 自适应分辨率开着时，手动转完屏（或者觉得画面尺寸不对）用它按当前方向重报一次尺寸。
    // 这是一段动作、不是一项状态，所以做成一颗整行按钮（原来那行标题 + 说明看着像设置项）
    if (settings.adaptiveRes) {
        Button(
            onClick = {
                session.fitViewport()
                onClose()
            },
            modifier = Modifier
                .fillMaxWidth()
                .padding(start = 18.dp, end = 18.dp, top = 4.dp, bottom = 6.dp),
            shape = RoundedCornerShape(10.dp),
            contentPadding = PaddingValues(vertical = 8.dp),
        ) {
            Text(stringResource(R.string.fit_now), style = MaterialTheme.typography.bodyMedium)
        }
    }
    if (view.zoomed) {
        MenuRow(stringResource(R.string.menu_fit), stringResource(R.string.menu_fit_desc)) {
            view.fit()
            onClose()
        }
    }

    MenuSection(stringResource(R.string.menu_quality))
    Quality(session)

    if (displays.size > 1) {
        MenuSection(stringResource(R.string.menu_displays))
        Displays(session, onDone = onClose)
    }

    if (privacy != null) {
        MenuSection(stringResource(R.string.privacy_toggle))
        Privacy(session, os)
    }
}

/** 分类 2：音频（声音开关、音画同步、同步缓冲档位） */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun AudioCategoryPage(session: RemoteSession) {
    val audioOn by session.audioOn.collectAsState()
    val avSyncOn by session.avSyncOn.collectAsState()
    val bufferMs by session.avBufferMs.collectAsState()
    ToggleRow(
        title = stringResource(R.string.play_audio),
        desc = stringResource(R.string.play_audio_desc),
        checked = audioOn,
    ) { v -> session.setAudio(v) }
    // 采集时对方静音：对方是 macOS 14.2 以上才有这一项（它自己会说），没有就不显示
    val muteLocal by session.muteLocal.collectAsState()
    muteLocal?.let { on ->
        ToggleRow(
            title = stringResource(R.string.mute_local_toggle),
            desc = stringResource(R.string.mute_local_desc),
            checked = on,
        ) { v -> session.setMuteLocal(v) }
    }
    ToggleRow(
        title = stringResource(R.string.av_sync),
        desc = stringResource(R.string.av_sync_desc),
        checked = avSyncOn,
        enabled = audioOn,
    ) { v -> session.setAvSync(v) }
    // 缓冲档位：和桌面、iOS、TV 一致，打开音画同步才出现这一行；声音没开时同步本身不生效，档位置灰
    if (avSyncOn) BufferRow(bufferMs, enabled = audioOn) { session.setAvBufferMs(it) }

    // 远程解锁屏幕：对方开着那个开关时才出现（见 RemoteSession.unlockState）
    val unlockable by session.unlockable.collectAsState()
    val unlockState by session.unlockState.collectAsState()
    val locked by session.locked.collectAsState()
    if (unlockable) {
        val ctx = LocalContext.current
        MenuSection(stringResource(R.string.unlock_toggle))
        Text(
            UnlockText.status(ctx, locked, unlockState),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.padding(start = 18.dp, end = 18.dp, bottom = 6.dp),
        )
        MenuRow(
            title = stringResource(R.string.unlock_menu),
            desc = stringResource(R.string.unlock_menu_desc),
        ) { session.askUnlock(null) }
        var saved by remember(unlockState) { mutableStateOf(session.hasSavedUnlock()) }
        if (saved) {
            MenuRow(
                title = stringResource(R.string.unlock_clear),
                desc = stringResource(R.string.unlock_clear_desc),
            ) {
                session.forgetUnlockPassword()
                saved = false
                android.widget.Toast.makeText(ctx, R.string.unlock_cleared, android.widget.Toast.LENGTH_SHORT).show()
            }
        }
    }
}

/** 同步缓冲档位：一排小按钮，和桌面端喇叭菜单、iOS 悬浮菜单一致 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun BufferRow(current: Int, enabled: Boolean, onPick: (Int) -> Unit) {
    Column(
        Modifier
            .fillMaxWidth()
            .alpha(if (enabled) 1f else 0.45f)
            .padding(start = 18.dp, end = 12.dp, top = 4.dp, bottom = 12.dp),
    ) {
        Text(stringResource(R.string.av_buffer), style = MaterialTheme.typography.bodyLarge)
        Text(
            stringResource(R.string.av_buffer_desc),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Spacer(Modifier.height(8.dp))
        FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            AvSync.BUFFER_LEVELS_MS.forEach { ms ->
                FilterChip(
                    selected = current == ms,
                    enabled = enabled,
                    onClick = { onPick(ms) },
                    label = { Text(if (ms == 0) stringResource(R.string.av_buffer_off) else stringResource(R.string.av_buffer_value, ms)) },
                )
            }
        }
    }
}

/** 分类 3：鼠标与触控（操作方式、锁定鼠标、本地光标、外接鼠标滚轮、屏幕双指滑动） */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun MouseTouchCategoryPage(
    session: RemoteSession,
    os: OsKind,
    mode: UiMode,
    settings: Settings,
    onMode: (UiMode) -> Unit,
    onUpdate: ((Settings) -> Settings) -> Unit,
) {
    val mouseLock by session.mouseLock.collectAsState()
    val lockable = os != OsKind.ANDROID && os != OsKind.IOS

    Column(Modifier.padding(vertical = 4.dp)) {
        ModeCard(
            Icons.Outlined.Mouse,
            stringResource(R.string.mode_trackpad),
            stringResource(R.string.mode_trackpad_short),
            mode == UiMode.TRACKPAD,
        ) { onMode(UiMode.TRACKPAD) }
        ModeCard(
            Icons.Outlined.TouchApp,
            stringResource(R.string.mode_touch),
            stringResource(if (os == OsKind.ANDROID) R.string.mode_touch_phone_short else R.string.mode_touch_short),
            mode == UiMode.TOUCH,
        ) { onMode(UiMode.TOUCH) }
    }
    if (lockable) {
        ToggleRow(
            title = stringResource(if (mouseLock) R.string.menu_mouse_lock_on else R.string.menu_mouse_lock_off),
            desc = stringResource(R.string.menu_mouse_lock_desc),
            checked = mouseLock,
        ) { v -> session.mouseLock.value = v }
    }
    ToggleRow(
        title = stringResource(R.string.local_cursor),
        desc = stringResource(R.string.local_cursor_desc),
        checked = settings.localCursor,
    ) { v -> onUpdate { it.copy(localCursor = v) } }

    MenuSection(stringResource(R.string.scroll_section_mouse))
    PercentSliderRow(
        label = stringResource(R.string.wheel_speed),
        value = settings.wheelSpeed,
        min = Settings.WHEEL_SPEED_MIN,
        max = Settings.WHEEL_SPEED_MAX,
        step = Settings.WHEEL_SPEED_STEP,
    ) { v -> onUpdate { it.copy(wheelSpeed = v) } }
    Text(
        stringResource(R.string.wheel_mode),
        style = MaterialTheme.typography.bodyMedium,
        modifier = Modifier.padding(start = 18.dp, end = 18.dp, top = 8.dp, bottom = 6.dp),
    )
    FlowRow(Modifier.padding(horizontal = 18.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        WheelMode.entries.forEach { m ->
            FilterChip(
                selected = settings.wheelMode == m,
                onClick = { onUpdate { it.copy(wheelMode = m) } },
                label = { Text(wheelModeName(m)) },
            )
        }
    }
    Text(
        wheelModeDesc(settings.wheelMode),
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier.padding(start = 18.dp, end = 18.dp, top = 2.dp, bottom = 4.dp),
    )
    ToggleRow(
        title = stringResource(R.string.smooth_wheel),
        desc = stringResource(R.string.smooth_wheel_desc),
        checked = settings.smoothWheel,
    ) { v -> onUpdate { it.copy(smoothWheel = v) } }
    ToggleRow(
        title = stringResource(R.string.reverse_wheel),
        desc = stringResource(R.string.reverse_wheel_desc),
        checked = settings.reverseWheel,
    ) { v -> onUpdate { it.copy(reverseWheel = v) } }

    MenuSection(stringResource(R.string.scroll_section_touch))
    PercentSliderRow(
        label = stringResource(R.string.touch_scroll_speed),
        value = settings.touchScrollSpeed,
        min = Settings.TOUCH_SCROLL_MIN,
        max = Gestures.maxScrollPercent(LocalDensity.current.density, Settings.TOUCH_SCROLL_STEP),
        step = Settings.TOUCH_SCROLL_STEP,
    ) { v -> onUpdate { it.copy(touchScrollSpeed = v) } }
    ToggleRow(
        title = stringResource(R.string.touch_scroll_fling),
        desc = stringResource(R.string.touch_scroll_fling_desc),
        checked = settings.touchScrollFling,
    ) { v -> onUpdate { it.copy(touchScrollFling = v) } }
}

/** 分类 4：键盘与输入（双击浮标开关键盘、剪贴板、Mac 互换 Ctrl/⌘、快捷键/系统操作） */
@Composable
private fun KeyboardCategoryPage(
    session: RemoteSession,
    os: OsKind,
    actions: List<SystemAction>,
    settings: Settings,
    onUpdate: ((Settings) -> Settings) -> Unit,
    onSendCombo: (List<String>) -> Unit,
    onSendAction: (SystemAction) -> Unit,
    onClose: () -> Unit,
) {
    ToggleRow(
        title = stringResource(R.string.double_tap_keyboard),
        desc = stringResource(R.string.double_tap_keyboard_desc),
        checked = settings.doubleTapKeyboard,
    ) { v -> onUpdate { it.copy(doubleTapKeyboard = v) } }

    MenuSection(stringResource(R.string.menu_clipboard))
    ClipboardActions(session, onDone = onClose)

    MenuSection(stringResource(R.string.menu_shortcuts))
    if (actions.isNotEmpty()) {
        SystemActions(actions, onSendAction)
    } else {
        if (os == OsKind.MAC) SwapCtrlCommand(session)
        Shortcuts(os, onSendCombo)
    }
}

/** 菜单二级页里的一节：细分隔线加标题 */
@Composable
private fun MenuSection(title: String) {
    MenuDivider()
    Text(
        title,
        style = MaterialTheme.typography.titleSmall,
        color = MaterialTheme.colorScheme.primary,
        modifier = Modifier.padding(start = 18.dp, end = 18.dp, top = 10.dp, bottom = 4.dp),
    )
}

/**
 * 百分比滑块（[min]..[max]，按 [step] 取整）。拖动时只改显示的值，松手才交给 [onChange]：
 * 设置每改一次就写一次文件，拖一下不该写几十次
 */
@Composable
private fun PercentSliderRow(label: String, value: Int, min: Int, max: Int, step: Int, onChange: (Int) -> Unit) {
    var shown by remember(value, min, max) { mutableIntStateOf(value.coerceIn(min, max)) }
    Column(Modifier.fillMaxWidth().padding(start = 18.dp, end = 18.dp, top = 10.dp, bottom = 4.dp)) {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
            Text(label, style = MaterialTheme.typography.bodyMedium)
            Text(
                stringResource(R.string.percent, shown),
                style = MaterialTheme.typography.labelLarge,
                color = MaterialTheme.colorScheme.primary,
            )
        }
        Slider(
            value = shown.toFloat(),
            onValueChange = { shown = snapPercent(it, min, max, step) },
            onValueChangeFinished = { if (shown != value) onChange(shown) },
            valueRange = min.toFloat()..max.toFloat(),
        )
    }
}

/** 开关行：一行「标题/说明 + 右侧开关」，和菜单行同一套左右边距，没有框也没有卡片底色 */
@Composable
private fun ToggleRow(title: String, desc: String, checked: Boolean, enabled: Boolean = true, onChange: (Boolean) -> Unit) {
    Row(
        Modifier
            .fillMaxWidth()
            .alpha(if (enabled) 1f else 0.45f)
            .clickable(enabled = enabled) { onChange(!checked) }
            .padding(start = 18.dp, end = 12.dp, top = 12.dp, bottom = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Text(title, style = MaterialTheme.typography.bodyLarge)
            Text(desc, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        Spacer(Modifier.width(12.dp))
        Switch(checked = checked, onCheckedChange = onChange, enabled = enabled)
    }
}

@Composable
private fun ClipboardActions(session: RemoteSession, onDone: () -> Unit) {
    val app = AirhandApp.instance
    val ctx = LocalContext.current
    fun withText(f: (String) -> Unit) {
        val t = app.clipboard.read()
        if (t.isNullOrEmpty()) {
            android.widget.Toast.makeText(ctx, R.string.problem_no_clipboard_text, android.widget.Toast.LENGTH_SHORT).show()
        } else {
            f(t)
            onDone()
        }
    }
    MenuRow(stringResource(R.string.clipboard_send), stringResource(R.string.clipboard_send_desc)) {
        withText {
            session.sendClipboard(it)
            android.widget.Toast.makeText(ctx, R.string.clipboard_sent, android.widget.Toast.LENGTH_SHORT).show()
        }
    }
    MenuRow(stringResource(R.string.clipboard_type), stringResource(R.string.clipboard_type_desc)) {
        withText { session.typeText(it) }
    }
}

/**
 * 防窥模式：对方所有的显示器黑屏、键盘鼠标不起作用，只有控制端看得到、操作得了（和桌面版工具栏的盾牌菜单一样）。
 * 开关下面写着现在怎么样：正在打开、开着、没能打开的原因、开不了的原因
 */
@Composable
private fun Privacy(session: RemoteSession, os: OsKind) {
    val state by session.privacyState.collectAsState()
    val detail by session.privacyDetail.collectAsState()
    // 会话断了：对方还没重新说（重连上了接着显示，要不要开着已经在握手里告诉它了）
    val s = state ?: run {
        Text(
            stringResource(R.string.session_reconnecting),
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.padding(start = 18.dp, end = 18.dp, top = 12.dp, bottom = 12.dp),
        )
        return
    }
    val mac = os == OsKind.MAC
    val hint = when (s) {
        PrivacyState.UNAVAILABLE -> stringResource(if (mac) R.string.privacy_unavailable_mac else R.string.privacy_unavailable)
        PrivacyState.NOT_ALLOWED -> stringResource(R.string.privacy_not_allowed)
        PrivacyState.STARTING -> stringResource(if (mac) R.string.privacy_starting_mac else R.string.privacy_starting)
        PrivacyState.ON -> stringResource(R.string.privacy_on)
        PrivacyState.FAILED -> stringResource(R.string.privacy_failed, detail ?: "—")
        PrivacyState.OFF -> stringResource(if (mac) R.string.privacy_off_mac else R.string.privacy_off)
    }
    ListItem(
        headlineContent = { Text(stringResource(R.string.privacy_toggle)) },
        supportingContent = {
            Text(hint, color = if (s == PrivacyState.FAILED) MaterialTheme.colorScheme.error else Color.Unspecified)
        },
        trailingContent = { Switch(checked = s.active, onCheckedChange = session::setPrivacy, enabled = s.usable) },
        colors = ListItemDefaults.colors(containerColor = Color.Transparent),
        modifier = Modifier
            .fillMaxWidth()
            .clickable(enabled = s.usable) { session.setPrivacy(!s.active) }
            .padding(horizontal = 2.dp),
    )
    if (s.usable) {
        MenuDivider()
        Text(
            stringResource(R.string.privacy_note),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.padding(start = 18.dp, end = 18.dp, top = 8.dp, bottom = 4.dp),
        )
    }
}

// ───────────────────────────── 远程解锁屏幕 ─────────────────────────────

/** 解锁相关的文案：状态（锁没锁、上次成败）和失败原因 */
private object UnlockText {
    fun status(ctx: Context, locked: Boolean?, state: UnlockState): String = when (state) {
        is UnlockState.Sending -> ctx.getString(R.string.unlock_sending)
        is UnlockState.Done -> ctx.getString(R.string.unlock_done)
        is UnlockState.Failed -> reason(ctx, state.reason)
        else -> if (locked == true) ctx.getString(R.string.unlock_locked) else ctx.getString(R.string.unlock_unlocked)
    }

    fun reason(ctx: Context, r: UnlockFailure): String = ctx.getString(
        when (r) {
            UnlockFailure.NOT_LOCKED -> R.string.unlock_not_locked
            UnlockFailure.UNSUPPORTED -> R.string.unlock_unsupported
            UnlockFailure.DENIED -> R.string.unlock_denied
            UnlockFailure.TIMEOUT -> R.string.unlock_timeout
        },
    )
}

/** 输解锁密码（对方的锁屏密码）：勾上"记住"就存进 Keystore，下次连上自动解锁 */
@Composable
private fun UnlockDialog(session: RemoteSession, reason: UnlockFailure?) {
    val ctx = LocalContext.current
    // 默认填上本机存着的密码：失败后重试、或手点"解锁屏幕"时，不动输入框直接点"解锁"就是用原密码再试一次；
    // 用户改成新的才用新的（和桌面端 UnlockDialog、iOS UnlockDialog 一样）
    var password by remember { mutableStateOf(session.savedUnlockPassword() ?: "") }
    var remember by remember { mutableStateOf(true) }
    AlertDialog(
        onDismissRequest = { session.cancelUnlock() },
        title = { Text(stringResource(R.string.unlock_title)) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text(
                    if (reason == null) ctx.getString(R.string.unlock_body) else UnlockText.reason(ctx, reason),
                    style = MaterialTheme.typography.bodyMedium,
                )
                OutlinedTextField(
                    value = password,
                    onValueChange = { password = it },
                    singleLine = true,
                    label = { Text(stringResource(R.string.unlock_field)) },
                    visualTransformation = PasswordVisualTransformation(),
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
                    modifier = Modifier.fillMaxWidth(),
                )
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Checkbox(checked = remember, onCheckedChange = { remember = it })
                    Text(stringResource(R.string.unlock_remember), style = MaterialTheme.typography.bodySmall)
                }
            }
        },
        confirmButton = {
            TextButton(onClick = { session.unlock(password, remember) }, enabled = password.isNotEmpty()) {
                Text(stringResource(R.string.unlock_send))
            }
        },
        dismissButton = {
            TextButton(onClick = { session.cancelUnlock() }) { Text(stringResource(android.R.string.cancel)) }
        },
    )
}

@Composable
private fun MenuRow(title: String, desc: String, onClick: () -> Unit) {
    Column(
        Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(start = 18.dp, end = 18.dp, top = 12.dp, bottom = 12.dp),
    ) {
        Text(title, style = MaterialTheme.typography.bodyLarge)
        Text(desc, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

// ───────────────────────────── 手势说明 ─────────────────────────────

private fun gestureList(mode: Gestures.Mode): List<Pair<Int, Int>> = when (mode) {
    Gestures.Mode.TRACKPAD -> listOf(
        R.string.g_slide to R.string.g_move_pointer,
        R.string.g_tap to R.string.g_left_click,
        R.string.g_long_press to R.string.g_right_click,
        R.string.g_tap_then_drag to R.string.g_drag,
        R.string.g_two_tap to R.string.g_right_click,
        R.string.g_two_slide to R.string.g_scroll,
        R.string.g_pinch to R.string.g_zoom,
        R.string.g_three_tap to R.string.g_keyboard,
    )
    Gestures.Mode.TOUCH -> listOf(
        R.string.g_tap to R.string.g_click_there,
        R.string.g_long_press to R.string.g_right_click_there,
        R.string.g_slide to R.string.g_drag,
        R.string.g_two_slide to R.string.g_scroll,
        R.string.g_pinch to R.string.g_zoom_pan,
        R.string.g_two_tap to R.string.g_right_click,
        R.string.g_three_tap to R.string.g_keyboard,
    )
    Gestures.Mode.PASSTHROUGH -> listOf(
        R.string.g_touch to R.string.g_same_as_phone,
        R.string.g_pinch to R.string.g_zoom_pan_local,
        R.string.g_nav_keys to R.string.g_nav_keys_desc,
        R.string.g_three_tap to R.string.g_keyboard,
    )
    Gestures.Mode.MULTITOUCH -> listOf(
        R.string.g_touch to R.string.g_same_as_phone,
        R.string.g_fingers to R.string.g_fingers_desc,
        R.string.g_nav_keys to R.string.g_nav_keys_desc,
        R.string.g_menu_keyboard to R.string.g_keyboard,
    )
}

@Composable
private fun GestureHelp(mode: Gestures.Mode) {
    gestureList(mode).forEach { (g, a) ->
        Row(Modifier.padding(start = 18.dp, end = 18.dp, top = 8.dp, bottom = 8.dp)) {
            Text(stringResource(g), style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold, modifier = Modifier.width(130.dp))
            Text(stringResource(a), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}

/** 第一次用某种操作方式时的手势说明 */
@Composable
private fun GestureTips(mode: Gestures.Mode, onDone: () -> Unit) {
    Box(
        Modifier
            .fillMaxSize()
            .background(Color.Black.copy(alpha = 0.6f))
            .clickable(onClick = onDone),
        contentAlignment = Alignment.Center,
    ) {
        Surface(shape = RoundedCornerShape(24.dp), color = MaterialTheme.colorScheme.surfaceContainerHigh, modifier = Modifier.widthIn(max = 420.dp).padding(24.dp)) {
            Column(Modifier.padding(vertical = 20.dp)) {
                Text(
                    stringResource(
                        when (mode) {
                            Gestures.Mode.TRACKPAD -> R.string.tips_trackpad
                            Gestures.Mode.TOUCH -> R.string.tips_touch
                            Gestures.Mode.PASSTHROUGH, Gestures.Mode.MULTITOUCH -> R.string.tips_passthrough
                        },
                    ),
                    style = MaterialTheme.typography.titleMedium,
                    modifier = Modifier.padding(horizontal = 24.dp),
                )
                Spacer(Modifier.height(8.dp))
                GestureHelp(mode)
                Text(
                    stringResource(R.string.tips_menu),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(horizontal = 24.dp, vertical = 8.dp),
                )
                Button(onClick = onDone, modifier = Modifier.align(Alignment.End).padding(horizontal = 20.dp)) {
                    Text(stringResource(R.string.got_it))
                }
            }
        }
    }
}

// ───────────────────────────── 键盘上方的特殊键 / 手机导航键 ─────────────────────────────

@Composable
private fun KeysBar(kb: KeyboardController, os: OsKind, compact: Boolean = false, onHide: () -> Unit, modifier: Modifier) {
    val meta = if (os == OsKind.MAC) "⌘" else if (os == OsKind.ANDROID) "◯" else "Win"
    Row(
        modifier
            .fillMaxWidth()
            .background(Color(0xFF202020)),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Row(
            Modifier
                .weight(1f)
                .horizontalScroll(rememberScrollState())
                .padding(horizontal = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Key("Esc", compact) { kb.press("Escape") }
            Key("Tab", compact) { kb.press("Tab") }
            ModKey("Ctrl", kb, KeyboardController.Mod.CTRL, compact)
            ModKey(if (os == OsKind.MAC) "⌥" else "Alt", kb, KeyboardController.Mod.ALT, compact)
            ModKey("⇧", kb, KeyboardController.Mod.SHIFT, compact)
            ModKey(meta, kb, KeyboardController.Mod.META, compact)
            Key("←", compact) { kb.press("ArrowLeft") }
            Key("↑", compact) { kb.press("ArrowUp") }
            Key("↓", compact) { kb.press("ArrowDown") }
            Key("→", compact) { kb.press("ArrowRight") }
            Key("Del", compact) { kb.press("Delete") }
            Key("Home", compact) { kb.press("Home") }
            Key("End", compact) { kb.press("End") }
            Key("PgUp", compact) { kb.press("PageUp") }
            Key("PgDn", compact) { kb.press("PageDown") }
            for (i in 1..12) Key("F$i", compact) { kb.press("F$i") }
        }
        IconButton(onClick = onHide, modifier = Modifier.size(if (compact) 36.dp else 44.dp)) {
            Icon(Icons.Outlined.KeyboardHide, stringResource(R.string.hide_keyboard), tint = Color.White)
        }
    }
}

@Composable
private fun Key(label: String, compact: Boolean = false, onClick: () -> Unit) {
    Box(
        Modifier
            .padding(horizontal = 2.dp, vertical = if (compact) 3.dp else 4.dp)
            .widthIn(min = if (compact) 40.dp else 44.dp)
            .height(if (compact) 30.dp else 36.dp)
            .clip(RoundedCornerShape(8.dp))
            .background(Color(0xFF2C2C2C))
            .clickable(onClick = onClick)
            .padding(horizontal = if (compact) 8.dp else 10.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(label, color = Color.White, fontSize = if (compact) 13.sp else 14.sp)
    }
}

@Composable
private fun ModKey(label: String, kb: KeyboardController, m: KeyboardController.Mod, compact: Boolean = false) {
    val st = kb.state(m)
    Box(
        Modifier
            .padding(horizontal = 2.dp, vertical = if (compact) 3.dp else 4.dp)
            .widthIn(min = if (compact) 44.dp else 48.dp)
            .height(if (compact) 30.dp else 36.dp)
            .clip(RoundedCornerShape(8.dp))
            .background(
                when (st) {
                    KeyboardController.Sticky.LOCK -> Brand.accent
                    KeyboardController.Sticky.ONCE -> Brand.accent.copy(alpha = 0.45f)
                    KeyboardController.Sticky.OFF -> Color(0xFF2C2C2C)
                },
            )
            .then(if (st == KeyboardController.Sticky.LOCK) Modifier.border(2.dp, Color.White.copy(alpha = 0.7f), RoundedCornerShape(8.dp)) else Modifier)
            .clickable { kb.toggle(m) }
            .padding(horizontal = if (compact) 8.dp else 10.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(label, color = Color.White, fontSize = if (compact) 13.sp else 14.sp, fontWeight = if (st != KeyboardController.Sticky.OFF) FontWeight.Bold else FontWeight.Normal)
    }
}

/** 控制手机时的返回 / 主页 / 最近任务（对方能执行哪些就显示哪些） */
@Composable
private fun AndroidNavBar(actions: List<SystemAction>, onAction: (SystemAction) -> Unit, modifier: Modifier) {
    Row(
        modifier
            .fillMaxWidth()
            .background(Color.Black)
            .windowInsetsPadding(WindowInsets.navigationBars),
        horizontalArrangement = Arrangement.SpaceEvenly,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        for (a in actions) {
            val symbol = when (a) {
                SystemAction.BACK -> "◁"
                SystemAction.HOME -> "○"
                else -> "▢"
            }
            NavKey(symbol, actionLabel(a)) { onAction(a) }
        }
    }
}

@Composable
private fun NavKey(symbol: String, desc: String, onClick: () -> Unit) {
    Box(
        Modifier
            .size(width = 72.dp, height = 44.dp)
            .clip(RoundedCornerShape(22.dp))
            .clickable(onClickLabel = desc, onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        Text(symbol, color = Color.White, fontSize = 22.sp)
    }
}

/**
 * 横竖切换时画面中央的那枚玻璃球：外圈一段品牌紫的短弧顺时针转、内圈一段青色的短弧逆时针转，
 * 中心是转去的方向图标，中间一行切换后的画面尺寸，最下面只有一句进度。
 *
 * 风格和 iOS 的 `TurnOrb`、桌面端的 `.turn-orb` 对齐：深色玻璃、极细的弧、不铺满屏幕、不出白字。
 * [size] 是切换后的画面尺寸（远端还没按新方向报上来时先按宽高互换给出预期）。
 */
@Composable
internal fun TurnOrb(icon: ImageVector, size: String?, connecting: Boolean = false) {
    val spin = rememberInfiniteTransition(label = "turn")
    val outer by spin.animateFloat(
        initialValue = 0f,
        targetValue = 360f,
        animationSpec = infiniteRepeatable(tween(1050, easing = LinearEasing), RepeatMode.Restart),
        label = "outer",
    )
    val inner by spin.animateFloat(
        initialValue = 360f,
        targetValue = 0f,
        animationSpec = infiniteRepeatable(tween(1450, easing = LinearEasing), RepeatMode.Restart),
        label = "inner",
    )
    val shape = RoundedCornerShape(22.dp)
    Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        // 固定尺寸之后内容要在卡片里居中（原来高度是内容撑的，居中与否看不出来）
        verticalArrangement = Arrangement.spacedBy(10.dp, Alignment.CenterVertically),
        modifier = Modifier
            // 卡片固定成正方形（172dp，和 iOS 的 `TurnOrb`、桌面端的 `.turn-orb` 同一个尺寸）：
            // 长宽不再跟着文案和尺寸那行的长短走
            .size(172.dp)
            .background(
                Brush.verticalGradient(
                    0f to Color.White.copy(alpha = 0.10f),
                    0.38f to Color.White.copy(alpha = 0.04f),
                    1f to Color.Transparent,
                ),
                shape = shape,
            )
            .background(Color(0xFF12121A).copy(alpha = 0.58f), shape = shape)
            .border(
                1.dp,
                Brush.linearGradient(
                    listOf(Color.White.copy(alpha = 0.18f), Color.White.copy(alpha = 0.05f)),
                ),
                shape,
            )
            .padding(horizontal = 22.dp, vertical = 18.dp),
    ) {
        Box(Modifier.size(72.dp), contentAlignment = Alignment.Center) {
            ArcRing(outer, Brand.c1, Modifier.size(64.dp), start = 0f, sweep = 92f, width = 2.dp)
            ArcRing(inner, Brand.c3, Modifier.size(44.dp), start = 150f, sweep = 74f, width = 1.5.dp)
            Icon(
                icon,
                contentDescription = null,
                tint = Home.text,
                modifier = Modifier.size(20.dp),
            )
        }
        // 尺寸那行和进度那行装进固定高度的槽：有没有尺寸、文案换没换，卡片都不跟着改大小
        Column(
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(4.dp),
            modifier = Modifier.height(40.dp),
        ) {
            if (size != null) {
                Text(
                    size,
                    color = Home.text,
                    fontSize = 15.sp,
                    fontWeight = FontWeight.Medium,
                    letterSpacing = 0.5.sp,
                    maxLines = 1,
                )
            }
            Text(
                stringResource(
                    when {
                        // 首次连接不是"在适配屏幕"，而是还在等对面第一帧
                        connecting -> R.string.turn_connecting
                        // 过场里始终只留一句：原来等久了会把「正在调整屏幕」换成「还在适配，稍等…」，
                        // 同一件事换个说法再讲一遍，反而像卡住了
                        else -> R.string.turn_fitting
                    },
                ),
                color = Home.text2,
                style = MaterialTheme.typography.labelSmall,
                letterSpacing = 1.sp,
                maxLines = 1,
            )
        }
    }
}


/** 一段圆弧，整个画布按 [angle] 转（[start] / [sweep] 决定弧本身在圆上占哪一段） */
@Composable
private fun ArcRing(angle: Float, color: Color, modifier: Modifier, start: Float, sweep: Float, width: Dp) {
    Canvas(modifier.rotate(angle)) {
        val stroke = width.toPx()
        val w = this.size.width - stroke
        val h = this.size.height - stroke
        drawArc(
            color = color,
            startAngle = start,
            sweepAngle = sweep,
            useCenter = false,
            topLeft = Offset(stroke / 2, stroke / 2),
            size = Size(w, h),
            style = Stroke(width = stroke, cap = StrokeCap.Round),
        )
    }
}

@Composable
private fun NoticePill(
    text: String,
    action: Pair<String, () -> Unit>? = null,
    onDismiss: () -> Unit,
    icon: ImageVector = Icons.Outlined.WarningAmber,
    accent: Color = Brand.warn,
    solidAction: Boolean = false,
) {
    AnimatedVisibility(true, enter = fadeIn(), exit = fadeOut()) {
        Surface(shape = RoundedCornerShape(14.dp), color = Color(0xE6261E10)) {
            Row(Modifier.padding(start = 12.dp, top = 6.dp, bottom = 6.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                Icon(icon, null, tint = accent, modifier = Modifier.size(18.dp))
                Spacer(Modifier.width(8.dp))
                Text(text, color = Color.White, style = MaterialTheme.typography.bodySmall, modifier = Modifier.weight(1f, fill = false))
                // 有的提示后面跟一颗按钮（比如"对方锁着"后面的「解锁」、"没能解锁"后面的「重试」）：
                // 点了就地把事情办掉，不用翻悬浮菜单。solidAction 时按钮是实心胶囊，和参考 app 那颗一样醒目
                action?.let { (label, onClick) ->
                    Spacer(Modifier.width(6.dp))
                    if (solidAction) {
                        Surface(
                            shape = RoundedCornerShape(50),
                            color = accent,
                            modifier = Modifier.clickable(onClick = onClick),
                        ) {
                            Text(
                                label,
                                color = Color.White,
                                style = MaterialTheme.typography.labelLarge,
                                modifier = Modifier.padding(horizontal = 14.dp, vertical = 6.dp),
                            )
                        }
                    } else {
                        TextButton(onClick = onClick, contentPadding = PaddingValues(horizontal = 10.dp)) {
                            Text(label, color = accent, style = MaterialTheme.typography.labelLarge)
                        }
                    }
                }
                IconButton(onClick = onDismiss, modifier = Modifier.size(32.dp)) {
                    Icon(Icons.Outlined.Close, stringResource(R.string.close), tint = Color.White, modifier = Modifier.size(16.dp))
                }
            }
        }
    }
}
