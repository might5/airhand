package app.airhand.android.controller

import android.graphics.Bitmap
import android.graphics.Color
import android.os.Build
import android.os.SystemClock
import android.util.Log
import android.view.Surface
import android.view.WindowInsets
import android.view.WindowManager
import app.airhand.android.AirhandApp
import app.airhand.android.core.ClipFiles
import app.airhand.android.core.Codec
import app.airhand.android.core.DecoderStats
import app.airhand.android.core.DisplayInfo
import app.airhand.android.core.EncoderInfo
import app.airhand.android.core.HostHello
import app.airhand.android.core.Native
import app.airhand.android.core.Notice
import app.airhand.android.core.OsKind
import app.airhand.android.core.Preset
import app.airhand.android.core.PrivacyState
import app.airhand.android.core.Problem
import app.airhand.android.core.Quality
import app.airhand.android.core.ServerState
import app.airhand.android.core.Stats
import app.airhand.android.core.SystemAction
import app.airhand.android.core.UnlockFailure
import app.airhand.android.core.UnlockState
import app.airhand.android.core.optStringOrNull
import app.airhand.android.data.UnlockStore
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.atomic.AtomicLong
import kotlin.concurrent.thread

/**
 * 远端光标：形状由被控端发来，位置由本机决定（触控板模式下本机画出来）。
 * 隐藏了（游戏里转视角等）时鼠标改发相对移动（见 [Input.delta]）；
 * [inFrame]：已经画在画面里了（对方拖动、缩放窗口等），鼠标照常用绝对坐标，本机画不画看设置（Settings.localCursor）
 */
data class CursorState(
    val visible: Boolean = true,
    val bitmap: Bitmap? = null,
    val hotX: Int = 0,
    val hotY: Int = 0,
    val inFrame: Boolean = false,
)

/**
 * 一个远程会话（看 / 操作一台设备）。连接、断线重连、等对方上线都在这里，界面只观察 [phase] 等状态。
 *
 * * 第一次连接失败（控制码不对、对方不在线、要配对码……）：[Phase.Failed]，回到首页显示原因；
 * * 连上之后断了：带着重连凭证自动重连（[Phase.Reconnecting]）；对方离线了就等它上线（[Phase.WaitingHost]）；
 * * 对方断开了我们 / 换了控制码：[Phase.Ended]，不再重连。
 *
 * 开始会话时把设备（和重连凭证）记进"我的设备"，下次点一下就能连；对方不在线时也能等它上线。
 */
class RemoteSession(
    private val app: AirhandApp,
    val code: String,
    resume: String?,
    /** 只看画面（电视）：不发送任何输入 */
    val viewOnly: Boolean,
    /** 之前记下的对方公钥（我的设备）：只认它，对不上是 hostKeyChanged。null：第一次连 */
    hostKey: String? = null,
    /** 配对码（对方要求配对、或者对方的身份变了要重新配对时用户输入的），只用于这一次连接 */
    pairing: String? = null,
) {
    sealed interface Phase {
        data object Connecting : Phase
        data object Live : Phase
        data class Reconnecting(val reason: Problem) : Phase
        data class WaitingHost(val reason: Problem?) : Phase
        data class Failed(val reason: Problem) : Phase
        data class Ended(val reason: Problem) : Phase
        data object Closed : Phase
    }

    private val client = app.controller
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)

    private val _phase = MutableStateFlow<Phase>(Phase.Connecting)
    val phase: StateFlow<Phase> = _phase.asStateFlow()

    private val saved = app.devices.get(code)
    val hostName = MutableStateFlow(saved?.title() ?: "")
    val hostOs = MutableStateFlow(saved?.hostOs ?: "")
    val hello = MutableStateFlow<HostHello?>(null)
    val displays = MutableStateFlow<List<DisplayInfo>>(emptyList())
    val currentDisplay = MutableStateFlow(0)
    val encoder = MutableStateFlow<EncoderInfo?>(null)
    val stats = MutableStateFlow<Stats?>(null)
    val decoderStats = MutableStateFlow<DecoderStats?>(null)

    /** 被控端的提示，按类别（capture / audio / permissions / other）各保留一条 */
    val notices = MutableStateFlow<Map<String, Notice>>(emptyMap())
    val videoSize = MutableStateFlow<Pair<Int, Int>?>(null)
    /**
     * 累计显示到屏幕上的帧数。转屏过场靠它判断「新尺寸下的第一帧真的到了」——
     * 只认这个数往上涨，不拿旧画面凑数（iOS 的 `decoder.framesShown`、桌面端的 firstFrame 同理）。
     */
    val framesShown = AtomicLong(0)
    /**
     * 画面真的画到屏幕上了（第一次 [framesShown] 往上涨）：`Phase.Live` 只说明会话建好了，
     * 这一刻到第一帧解码上屏之间画面还是空的。界面上那层"正在连接 / 正在接画面"要一直盖到这里
     * （iOS 的 `painted`、桌面端的 `painted` 同理），重连时清空。
     */
    val painted = MutableStateFlow(false)
    /** 这一轮连接从第几帧开始算上屏（[framesShown] 是累计的，重连后不归零，见 [resetPainted]） */
    @Volatile
    private var paintBase = 0L
    val cursor = MutableStateFlow(CursorState())
    val audioOn = MutableStateFlow(app.settings.value.audio)
    val avSyncOn = MutableStateFlow(app.settings.value.avSync)
    val avBufferMs = MutableStateFlow(AvSync.clampBufferMs(app.settings.value.avBufferMs))

    /** 锁定鼠标：鼠标一直只发移动了多少、不发位置（被控端隐藏光标时会自动这样，这是手动打开的） */
    val mouseLock = MutableStateFlow(false)

    /** 控制 Mac 时互换外接键盘的 Ctrl 和 ⌘（见 KeyboardController）：按设备记住，默认关闭 */
    val swapCtrlCommand = MutableStateFlow(saved?.swapCtrlCommand == true)

    fun setSwapCtrlCommand(on: Boolean) {
        swapCtrlCommand.value = on
        app.devices.setSwapCtrlCommand(code, on)
    }

    /** 本机播放声音出错 */
    val audioError = MutableStateFlow<String?>(null)

    /**
     * 对方的防窥模式（Hello 之后对方会说，之后有变化再说）。对方不支持（Linux、手机、旧版本）、还没说、
     * 重连的间隙里为 null：不显示这个开关。整台被控端一个状态，别的控制端打开 / 关掉了这里也跟着变
     */
    val privacyState = MutableStateFlow<PrivacyState?>(null)

    /** 没能打开防窥的原因（英文技术信息，对方给的） */
    val privacyDetail = MutableStateFlow<String?>(null)

    /**
     * 对方的「采集声音时本机静音」开着没有（对方是 macOS 14.2 以上才有这一项，Hello 之后说一次、有变化再说）。
     * null：对方没有这一项（不是 Mac、系统太旧、版本旧），界面上不显示这个开关
     */
    val muteLocal = MutableStateFlow<Boolean?>(null)

    /** 对方开着"允许远程解锁本机屏幕"（见 [HostHello.unlock]）：锁屏时才有解锁入口，见 [unlockState] */
    val unlockable = MutableStateFlow(false)

    /** 对方的屏幕锁着没有：null 表示对方没说（版本旧），按"没锁"处理 */
    val locked = MutableStateFlow<Boolean?>(null)

    /** 解锁的界面状态：等输密码 / 发出去了 / 失败 / 刚解开（状态条显示几秒） */
    val unlockState = MutableStateFlow<UnlockState>(UnlockState.Idle)

    /** 这一次连上之后（同一段锁屏里）自动试过几次，见 [MAX_UNLOCK_TRIES] */
    private var unlockTries = 0

    /** 要防窥模式（开关）：重连时在连接选项里带上，对方就一直保持着。跟着对方说的状态变 */
    @Volatile
    private var privacyWanted = false
    val quality = MutableStateFlow(
        Preset.of(app.settings.value.preset).quality(
            VideoDecoder.decodable.firstOrNull { it in Codec.PRIORITY } ?: Codec.H264,
        ),
    )

    private val _clipboard = MutableSharedFlow<String>(extraBufferCapacity = 4)

    /** 被控端复制了文本（已经写进本机剪贴板），界面提示一下 */
    val clipboardIn: SharedFlow<String> = _clipboard.asSharedFlow()

    /** 对方的平台：连上之后以对方报告的为准，之前按系统名称猜 */
    val os: OsKind get() = hello.value?.platform?.takeIf { it != OsKind.UNKNOWN } ?: OsKind.of(hostOs.value)

    @Volatile
    private var resume: String? = resume

    /** 对方的端到端加密公钥：连上时确认过的（之后重连只认它） */
    @Volatile
    private var hostKey: String? = hostKey

    /** 配对码：连上之后就不要了 */
    @Volatile
    private var pairing: String? = pairing

    /** 安全码（连上之后才有）：对方屏幕上显示的是同一个，不一样就是中间有人 */
    val safety = MutableStateFlow<String?>(null)

    @Volatile
    private var handle = 0L

    @Volatile
    private var sid = -1

    @Volatile
    private var closed = false

    @Volatile
    private var background = false
    private var connectedOnce = false

    /** 被控端按槽位缓存的光标形状（动画光标反复用到的那几帧只传一次，见 [Media]）。只在一个会话里有效，只在会话线程上用 */
    private val cursorSlots = HashMap<Int, CursorState>()
    private val wake = Object()
    private var woken = false

    private val sync = AvSync()
    private val decoder = VideoDecoder(
        sync,
        requestKeyframe = { command { Commands.keyframe(it) } },
        onTooLarge = { c, w, h -> onTooLarge(c, w, h) },
        onStats = { decoderStats.value = it },
        onFrame = {
            // 第一帧真的上屏了：界面上那层"正在接画面"到这会儿才撤（见 painted）。
            // framesShown 是累计的，重连后不会回到 0，所以拿这一轮的基线比（见 resetPainted）
            if (framesShown.incrementAndGet() > paintBase) painted.value = true
        },
    )

    /** 收到过本机解码器放不下的画面：按画面尺寸算出的短边上限（只对那种格式有效；对方换了屏幕 / 转了屏就作废） */
    @Volatile
    private var frameLimit: Pair<Codec, Int>? = null

    /** 双指放大着：整个画面显示多大（本机像素），按它向对方要更清楚的画面（见 [setZoom]）；没放大时为 null */
    @Volatile
    private var zoomShown: Pair<Float, Float>? = null

    /** 最近一次 [setZoom] 要的（等手指停下来才生效），只在主线程上用 */
    private var zoomWanted: Pair<Float, Float>? = null
    private var zoomJob: Job? = null

    /** 最近发给对方的画质设置 */
    @Volatile
    private var sentSettings: Quality? = null
    /** 已经报过本机屏幕的尺寸（[Commands.viewport]）：对方开着自适应分辨率时，第一个连上来的控制端决定它那块虚拟屏的大小 */
    @Volatile
    private var sentViewport = false
    /** 上一次报出去的可用画面尺寸（物理像素，按当时的方向）：方向没变就不重复报 */
    @Volatile
    private var lastViewport: Triple<Int, Int, Int>? = null
    /** 上次把画质发给对方的时刻：这之后两秒内收到的编码器报告可能是换格式之前那个编码器的 */
    private var settingsSentAt = 0L

    /** 这次连接在握手里让对方发声音了没有 */
    @Volatile
    private var sentAudio = false
    @Volatile private var audio: AudioPlayer? = null
    private var audioToken = 0L
    private val sender = InputSender { events ->
        if (!viewOnly) command { Commands.input(it, events) }
    }

    fun start() {
        // 等的被控端上线了 / 与服务器重新连上了：叫醒等待中的连接线程
        scope.launch {
            client.hostOnline.collect { if (it == code) signal() }
        }
        scope.launch {
            var was: ServerState? = null
            client.server.collect {
                if (it is ServerState.Connected && was !is ServerState.Connected) signal()
                was = it
            }
        }
        thread(name = "airhand-session") { run() }
    }

    // ───────────────────────────── 连接 ─────────────────────────────

    private fun signal() = synchronized(wake) {
        woken = true
        wake.notifyAll()
    }

    /** 最多等 `ms`，被 [signal] 叫醒时提前返回 */
    private fun sleep(ms: Long) = synchronized(wake) {
        if (!woken && !closed) wake.wait(ms)
        woken = false
    }

    private fun run() {
        client.acquire()
        try {
            var attempts = 0
            while (!closed) {
                val serverProblem = waitServer(if (connectedOnce) Long.MAX_VALUE else FIRST_SERVER_WAIT_MS)
                if (closed) break
                if (serverProblem != null) {
                    _phase.value = Phase.Failed(serverProblem)
                    break
                }
                val h = client.handle()
                val settings = currentSettings()
                sentSettings = settings
                // 开始时的画质和要不要声音在端到端握手里就告诉对方：它一开始就按这个建编码器
                val withAudio = audioOn.value && !background
                sentAudio = withAudio
                // 防窥模式也在握手里就说：断线重连时对方一直保持着，它的屏幕不会在重连的间隙露出来
                val cmd = Commands.connect(code, resume, settings, hostKey, pairing, withAudio, privacyWanted)
                val r = runCatching { JSONObject(Native.ctlCall(h, cmd.toString())) }
                    .getOrElse { JSONObject().put("err", JSONObject().put("kind", "failed").put("detail", it.toString())) }
                if (closed) {
                    r.optJSONObject("ok")?.let { Native.ctlCall(h, Commands.disconnect(it.getInt("sid")).toString()) }
                    break
                }
                val ok = r.optJSONObject("ok")
                if (ok != null) {
                    attempts = 0
                    onConnected(h, ok)
                    val end = pump(h, ok.getInt("sid")) ?: break
                    sid = -1
                    resetPrivacy()
                    decoder.resetStream()
                    stats.value = null
                    stopAudio()
                    if (closed) break
                    if (!end.second) {
                        // 对方拒绝 / 没回应 / 断开了我们：第一次就没进去的话回到首页说明原因
                        _phase.value = if (connectedOnce) Phase.Ended(end.first) else Phase.Failed(end.first)
                        break
                    }
                    resetUnlock()
                    _phase.value = Phase.Reconnecting(end.first)
                    sleep(RETRY_MS)
                    continue
                }
                val p = Problem.parse(r.optJSONObject("err"))
                attempts++
                when (p.kind) {
                    // 带着凭证（我的设备里保存的、或者断线重连）而对方不在线：等它。凭证作废了的话服务器回答的是
                    // kicked（见下面），所以不用再拿控制码试一次——那样会算一次猜错，占掉这个 IP 的额度
                    "hostOffline" -> {
                        _phase.value = Phase.WaitingHost(p)
                        // 对方上线时服务器通知（signal）；保险起见隔一会儿也再问一次
                        sleep(OFFLINE_RECHECK_MS)
                    }
                    // 重连凭证作废了（对方断开过所有控制端，或者换了控制码）：还没连上过（从我的设备打开）就丢掉凭证、
                    // 用控制码直接连；连上过就不再自动重连
                    "kicked" -> {
                        val retryPlain = resume != null && !connectedOnce
                        resume = null
                        if (retryPlain) continue
                        _phase.value = if (connectedOnce) Phase.Ended(p) else Phase.Failed(p)
                        break
                    }
                    "notConnected", "serverTimeout", "serverLost" -> {
                        if (!connectedOnce && attempts >= 3) {
                            _phase.value = Phase.Failed(p)
                            break
                        }
                        if (connectedOnce) _phase.value = Phase.Reconnecting(p)
                        sleep(RETRY_MS * 2)
                    }
                    else -> {
                        _phase.value = if (connectedOnce) Phase.Ended(p) else Phase.Failed(p)
                        break
                    }
                }
            }
        } catch (e: Exception) {
            Log.e(TAG, "session thread failed", e)
            _phase.value = Phase.Failed(Problem("failed", e.toString()))
        } finally {
            stopAudio()
            client.release()
            if (closed) _phase.value = Phase.Closed
        }
    }

    /** 等到连上服务器。返回 null 表示连上了；第一次连接时等不到就返回原因 */
    private fun waitServer(limitMs: Long): Problem? {
        val start = SystemClock.elapsedRealtime()
        while (!closed) {
            when (val s = client.server.value) {
                is ServerState.Connected -> if (client.handle() != 0L) return null
                is ServerState.Disconnected -> {
                    // 版本不一致、证书不对、设置写错了：等下去也不会好
                    if (!connectedOnce && s.reason.kind in listOf("incompatible", "certMismatch", "failed")) return s.reason
                    if (SystemClock.elapsedRealtime() - start > limitMs) return s.reason
                }
                else -> if (SystemClock.elapsedRealtime() - start > limitMs) return Problem("serverTimeout")
            }
            Thread.sleep(100)
        }
        return null
    }

    /** 服务器给出的对方名称和系统，开始会话时记进"我的设备" */
    private var grantName = ""
    private var grantOs = ""

    /** 连上了被控端（还没开始：对方可能要先问它的用户，见 [onHello]） */
    private fun onConnected(h: Long, ok: JSONObject) {
        handle = h
        sid = ok.getInt("sid")
        // 新的一次连接：这一次的第一帧还没来（界面上的"正在接画面"要一直盖到它出来，见 painted）
        resetPainted()
        // 光标的槽位是被控端为一个会话分配的：新的会话从头开始
        cursorSlots.clear()
        // 防窥模式：对方在 Hello 之后重新说（要不要开着已经在握手里告诉它了）
        resetPrivacy()
        resume = Resume.fromJson(ok.optJSONArray("resume")) ?: resume
        // 端到端握手确认过的对方公钥：之后重连只认它；配对码用过了
        ok.optString("hostKey").takeIf { it.isNotBlank() }?.let { hostKey = it }
        safety.value = ok.optString("safety").takeIf { it.isNotBlank() }
        pairing = null
        grantName = ok.optString("hostName")
        grantOs = ok.optString("hostOs")
        if (grantName.isNotBlank() && saved?.alias.isNullOrBlank()) hostName.value = grantName
        hostOs.value = grantOs
        // 开始时要不要声音已经在握手里告诉对方了；连接期间变了（例如切到了后台）再告诉它（对方同意之前只是记下来）
        if (audioOn.value && !background) startAudio(tell = !sentAudio) else if (sentAudio) command { Commands.audio(it, false) }
        if (background) applyBackground()
        Log.i(TAG, "connected to $code ($grantName, $grantOs)")
    }

    /** 会话开始（对方同意了，或者不需要同意） */
    private fun onHello() {
        app.devices.connected(code, grantName, grantOs, resume ?: "", hostKey)
        connectedOnce = true
        // 会话真建起来了，按现在的窗口尺寸**无条件**重报一次（和桌面端 hello 分支一样）：
        // 被控端是连上之后才按这个尺寸建补屏用的虚拟显示器，而首连那次上报（见 sendSettings 的
        // 首次上报）往往发生在画面区还没量出来的时候，报的是整屏扣系统栏的近似值——只报一次的话
        // 首连就留黑边；重连时对方可能是新起的进程，更得重新知道一次。手动模式下也照报，对方同样
        // 得知道窗口多大，只是界面上的过场不归它管（见 fitViewport）
        sentViewport = true
        reportViewport(force = true)
        _phase.value = Phase.Live
    }

    /** 读会话数据直到会话结束。返回 (原因, 是否重连)；用户关闭时返回 null */
    private fun pump(h: Long, sid: Int): Pair<Problem, Boolean>? {
        var quickNulls = 0
        while (!closed) {
            if (client.handle() != h) return Problem("serverLost", "connection restarted") to true
            val t0 = SystemClock.elapsedRealtime()
            val b = Native.ctlPollSession(h, sid, 250)
            if (b == null) {
                // 队列不在了（不应该发生）：别空转
                if (SystemClock.elapsedRealtime() - t0 < 50 && ++quickNulls > 20) return Problem("sessionEnded") to true
                continue
            }
            quickNulls = 0
            if (b.isEmpty()) continue
            if (b[0] == '{'.code.toByte()) {
                val e = runCatching { JSONObject(String(b, Charsets.UTF_8)) }.getOrNull() ?: continue
                if (e.optString("type") == "closed") {
                    Native.ctlCall(h, Commands.disconnect(sid).toString())
                    return Problem.parse(e.optJSONObject("reason")) to e.optBoolean("retry", true)
                }
                handleEvent(e)
            } else {
                handlePacket(h, sid, b)
            }
        }
        return null
    }

    /** 媒体包（格式见 [Media]） */
    private fun handlePacket(h: Long, sid: Int, b: ByteArray) {
        when (Media.kind(b)) {
            Media.VIDEO -> {
                val v = Media.video(b) ?: run {
                    // 不认识的编码格式：丢掉，但照样确认（否则对方的在途帧满了就不再发画面）
                    Native.ctlAck(h, sid, Media.seq(b))
                    return
                }
                if (videoSize.value != v.width to v.height) videoSize.value = v.width to v.height
                decoder.submit(
                    VideoPacket(
                        seq = v.seq,
                        key = v.key,
                        codec = v.codec,
                        width = v.width,
                        height = v.height,
                        ptsUs = v.captureUs,
                        data = b,
                        // 负载从头里写的长度处开始（以后的版本可能把头加长）
                        offset = Media.payload(b),
                        length = b.size - Media.payload(b),
                        ack = { Native.ctlAck(h, sid, v.seq) },
                    ),
                )
            }
            Media.CURSOR -> {
                val c = Media.cursor(b)
                val s = c.shape
                // 新的形状存进槽位；只带槽位的（例如动画光标的下一帧）用槽位里已有的，万一没有就保持原样
                val shape = when {
                    s != null -> cursorBitmap(b, s.width, s.height)
                        ?.let { CursorState(c.visible, it, s.hotX, s.hotY) }
                        ?.also { cursorSlots[c.slot] = it }
                    c.cached -> cursorSlots[c.slot]
                    else -> null
                }
                cursor.value = (shape ?: cursor.value).copy(visible = c.visible, inFrame = c.inFrame)
            }
            Media.AUDIO -> {
                val a = Media.audio(b)
                val o = Media.payload(b)
                audio?.submit(AudioPacket(a.start, a.captureUs, b, o, b.size - o, System.nanoTime()))
            }
        }
    }

    private fun handleEvent(e: JSONObject) {
        when (e.optString("type")) {
            "hello" -> {
                val codecs = e.optJSONArray("codecs").strings().mapNotNull { Codec.fromWire(it) }
                val h = HostHello(
                    hostname = e.optString("hostname"),
                    os = e.optString("os"),
                    version = e.optString("version"),
                    displays = DisplayInfo.parseList(e.optJSONArray("displays")),
                    current = e.optInt("current"),
                    codecs = codecs,
                    platform = OsKind.fromWire(e.optString("platform")),
                    touch = e.optBoolean("touch"),
                    actions = e.optJSONArray("actions").strings().mapNotNull { SystemAction.fromWire(it) },
                    unlock = e.optBoolean("unlock"),
                )
                hello.value = h
                onHello()
                displays.value = h.displays
                currentDisplay.value = h.current
                if (h.hostname.isNotBlank() && saved?.alias.isNullOrBlank()) hostName.value = h.hostname
                // 用户选的格式；自动时选双方都支持的压缩率最高的格式（对方能编码、本机能硬件解码）
                unlockable.value = h.unlock
                unlockTries = 0
                val best = pickCodec(codecs)
                if (quality.value.codec != best) setQuality(quality.value.copy(codec = best)) else refreshSettings()
            }
            "encoder" -> {
                val info = EncoderInfo(
                    Codec.fromWire(e.optString("codec")) ?: Codec.H264,
                    e.optString("name"),
                    e.optBoolean("hardware"),
                    e.optInt("width"),
                    e.optInt("height"),
                )
                encoder.value = info
                // 报上来的格式和这里请求的不一样：被控端那台机器出不了请求的格式（回退到别的了，
                // 见 host/pipeline.rs 的 degrade_codec），跟着改成实际在用的，
                // 否则每次改画质都会重新请求一遍它出不了的格式、白黑一次。
                // 刚发过设置的两秒内不算：那可能是换格式之前那个编码器的报告
                val asked = quality.value.codec
                if (info.codec != asked && System.currentTimeMillis() - settingsSentAt > 2000) {
                    Log.w(TAG, "host fell back to ${info.codec.wire} (asked for ${asked.wire})")
                    setQuality(quality.value.copy(codec = info.codec, manualCodec = false))
                }
            }
            "displays" -> {
                displays.value = DisplayInfo.parseList(e.optJSONArray("displays"))
                currentDisplay.value = e.optInt("current")
                // 转了屏 / 换了屏幕：按新的尺寸重新算解码器放不放得下
                frameLimit = null
                refreshSettings()
            }
            "stats" -> stats.value = Stats(
                fps = e.optDouble("fps").toFloat(),
                kbps = e.optDouble("kbps").toFloat(),
                rttMs = if (e.isNull("rttMs")) null else e.optDouble("rttMs").toFloat(),
                width = e.optInt("width"),
                height = e.optInt("height"),
                direct = e.optBoolean("direct"),
                jitterMs = if (e.isNull("jitterMs")) null else e.optDouble("jitterMs").toFloat(),
                stallPct = e.optDouble("stallPct").toFloat(),
            )
            "notice" -> {
                val o = e.optJSONObject("notice") ?: return
                val n = Notice(
                    o.optString("kind"), o.optStringOrNull("detail"), o.optBoolean("screen"), o.optBoolean("input"),
                    o.optBoolean("active"),
                )
                val m = notices.value.toMutableMap()
                when (n.kind) {
                    "captureRecovered" -> m.remove("capture")
                    "audioRecovered" -> m.remove("audio")
                    // 采集失败 / 无法采集声音一律不出提示（和桌面端、iOS 同一口径）：断线重连、重建画面、
                    // 换分辨率、转屏时采集链本来就要断一下再拉起来，这期间报的"采集失败""无法采集声音"
                    // 是预期内的。原因只留在日志里给排查用
                    "captureFailed" -> {
                        Log.i(TAG, "host capture failed: ${n.detail ?: "-"}")
                        m.remove("capture")
                    }
                    "audioFailed" -> {
                        Log.i(TAG, "host audio capture failed: ${n.detail ?: "-"}")
                        m.remove("audio")
                    }
                    "missingPermissions" -> if (!n.screen && !n.input) m.remove("permissions") else m["permissions"] = n
                    // 对方 Mac 走 Wi-Fi、AWDL 开着：插上网线、暂停了 AWDL 时撤下
                    "awdl" -> if (n.active) m["awdl"] = n else m.remove("awdl")
                    else -> m[n.kind] = n
                }
                notices.value = m
            }
            "clipboard" -> {
                val text = e.optString("text")
                if (text.isNotEmpty()) {
                    scope.launch {
                        app.clipboard.write(text)
                        _clipboard.tryEmit(text)
                    }
                }
            }
            // 对方复制了文件：换一个 key，放进手机的剪贴板（别的应用读的时候才取），通知里可以保存到下载
            "clipboardFiles" -> {
                val h = handle
                val s = sid
                val items = e.optJSONArray("items") ?: return
                if (h == 0L || s < 0) return
                scope.launch(Dispatchers.IO) {
                    val cmd = JSONObject().put("cmd", "remoteFiles").put("sid", s).put("clip", e.optInt("clip"))
                    val r = runCatching { JSONObject(Native.ctlCall(h, cmd.toString())) }.getOrNull() ?: return@launch
                    if (r.has("ok")) ClipFiles.apply(app, r.getLong("ok"), items)
                }
            }
            "fileError" -> Log.w(TAG, "a clipboard file couldn't be transferred: ${e.optString("name")} (${e.optString("error")})")
            "lock" -> {
                locked.value = e.optBoolean("locked")
                unlockable.value = e.optBoolean("unlockable")
                onLockChanged()
            }
            "unlockResult" -> {
                if (e.optBoolean("ok")) {
                    unlockTries = 0
                    unlockState.value = UnlockState.Done
                    scope.launch {
                        delay(UNLOCK_DONE_MS)
                        if (unlockState.value == UnlockState.Done) unlockState.value = UnlockState.Idle
                    }
                } else {
                    unlockState.value = UnlockState.Failed(UnlockFailure.fromWire(e.optStringOrNull("reason")))
                }
            }
            "privacy" -> {
                val s = PrivacyState.fromWire(e.optStringOrNull("state"))
                // 开关跟着对方说的变：别的控制端打开 / 关掉了、没能打开，都以对方的为准
                privacyWanted = s.active
                privacyDetail.value = e.optStringOrNull("detail")
                privacyState.value = s
            }
            "muteLocal" -> {
                // 开关跟着对方说的变：别的控制端改过、它自己菜单里改过，都以对方的为准
                muteLocal.value = e.optBoolean("on")
            }
        }
    }

    /** 新的会话、会话断了：对方还没说它的防窥模式（不显示开关）。要不要开着（[privacyWanted]）留着，重连时告诉对方 */
    private fun resetPrivacy() {
        privacyState.value = null
        privacyDetail.value = null
        // "采集时本机静音"：对方在 Hello 之后重新说
        muteLocal.value = null
    }

    /**
     * 对方的「采集声音时本机静音」：开着时对方在给这边采声音的期间自己不出声，声音只到这。
     * 对方说过它有这一项之后才有用；先按用户点的显示，对方回话说新的值再以它为准
     */
    fun setMuteLocal(on: Boolean) {
        if (muteLocal.value == null) return
        val h = handle
        val s = sid
        if (h == 0L || s < 0 || closed) return
        muteLocal.value = on
        Native.ctlCall(h, Commands.muteLocal(s, on).toString())
    }

    /** 现在能不能把手机上的文件放进对方的剪贴板（连着） */
    fun canOfferFiles() = handle != 0L && sid >= 0 && !closed && _phase.value == Phase.Live

    /**
     * 手机上分享给 Airhand 的文件（[ClipFiles.offer]）：放进对方的剪贴板。文件描述符不管成不成都归这里：
     * 交给 Rust 就由 Rust 关（出错时也是），没连着时在这里关。没放成返回 false
     */
    fun offerFiles(files: JSONArray): Boolean {
        val h = handle
        val s = sid
        if (h == 0L || s < 0 || closed) {
            ClipFiles.closeFds(files)
            return false
        }
        val cmd = JSONObject().put("cmd", "offerFiles").put("sid", s).put("files", files)
        return !Native.ctlCall(h, cmd.toString()).contains("\"err\"")
    }

    private fun currentSettings(): Quality {
        val q = quality.value.let { it.copy(maxShort = decodableMaxShort(it)) }
        return if (background) q.copy(fps = BACKGROUND_FPS) else q
    }

    /**
     * 本机解码器放得下的短边上限。电视的硬件解码器常常只到 1080p，或者不认竖着的尺寸，
     * 竖屏手机原样的 1080×2400 发过来就一直黑屏：按对方屏幕的尺寸（和收到过的放不下的画面）缩小一些。
     * 双指放大着时先放宽到放大后需要的（见 [setZoom]，不会比画质设置里的低）。界面上的画质选择不变。
     */
    private fun decodableMaxShort(q: Quality): Int {
        var s = q.maxShort
        displays.value.firstOrNull { it.index == currentDisplay.value }?.let { d ->
            zoomShown?.let { (w, h) -> s = VideoFit.looser(s, VideoFit.zoomMaxShort(d.width, d.height, w, h)) }
            s = VideoDecoder.fitMaxShort(q.codec, d.width, d.height, s)
        }
        frameLimit?.let { (c, limit) -> if (c == q.codec) s = VideoFit.stricter(s, limit) }
        return s
    }

    /** 画面太大、本机解码器放不下（对方报的屏幕尺寸可能是逻辑尺寸，比实际画面小）：请对方缩小 */
    private fun onTooLarge(c: Codec, w: Int, h: Int) {
        val limit = VideoDecoder.fitMaxShort(c, w, h, 0)
        if (limit == 0) return
        val prev = frameLimit?.takeIf { it.first == c }?.second ?: 0
        frameLimit = c to VideoFit.stricter(prev, limit)
        Log.i(TAG, "${w}x$h doesn't fit the ${c.label} decoder, asking for a short side of at most ${frameLimit?.second}")
        refreshSettings()
    }

    /** 实际要发的设置变了（对方屏幕变了、解码器放不下）就发给对方 */
    private fun refreshSettings() {
        if (currentSettings() != sentSettings) sendSettings()
    }

    private fun sendSettings() {
        val s = currentSettings()
        sentSettings = s
        settingsSentAt = System.currentTimeMillis()
        command { Commands.settings(it, s) }
        // 对方开着自适应分辨率时，第一个连上来的控制端决定它那块虚拟屏的大小：连上之后报一次本机的屏幕尺寸
        if (!sentViewport) {
            sentViewport = true
            reportViewport()
            pushAdaptive()
        }
    }

    /**
     * 画面区（[app.airhand.android.ui.session.RemoteView]）现在的实际像素尺寸，布局变了由界面侧告诉这里。
     *
     * 它比"整屏 + 系统栏 insets"准：导航键条、刘海这些在界面上是真的从画面里抠掉的，
     * 报出去的宽高和最后显示的那块一致，被控端建出来的虚拟屏才正好铺满。
     */
    @Volatile
    private var viewportPx: Pair<Int, Int>? = null

    /** 界面侧报告画面区尺寸（主线程，[RemoteView] 每次尺寸变化都会来） */
    fun setViewportPx(w: Int, h: Int) {
        if (w <= 0 || h <= 0) return
        val next = w to h
        if (viewportPx == next) return
        viewportPx = next
        Log.i(TAG, "screen box changed to ${w}x$h")
        // 已经报过一次的：按新尺寸再报一次（首连那次可能报在布局稳定之前，就是首连不满屏的原因）
        if (sentViewport) viewportChanged()
    }

    /** 本机界面还在变（横竖屏切换、键盘收起、分屏拖动）时暂存的这次上报（见 [scheduleViewportChanged]） */
    private var viewportJob: Job? = null

    /**
     * 把本机**可用画面的**物理像素尺寸报给对方，跟着当前横竖报（竖着拿报"窄高"，横着拿报"宽窄"）
     *
     * 报的是扣掉系统栏与挖孔之后的尺寸：远程画面整屏铺满，状态栏 / 导航条 / 前摄挖孔
     * 会压住画面的上下边缘，按整屏尺寸建虚拟屏，桌面最上沿和最下沿正好被这几处挡住。
     * 用 [WindowInsets] 取到这些遮挡的高度并让出去，被控端建出来的宽高比就等于真正能看见的那块。
     */
    private fun reportViewport(force: Boolean = false, once: Boolean = false) {
        val m = app.resources.displayMetrics
        val insets = usableInsets()
        // 有画面区自己的尺寸时以它为准：它扣掉了导航键条、刘海等一切实际压住画面的东西，
        // 报它才和被控端最后显示出来的那块一模一样（按整屏扣系统栏会多算一条导航键条，
        // 建出来的虚拟屏比画面窄，首连时左右各留一条黑边）
        val box = viewportPx
        // 补屏要不要 2 倍 HiDPI（见 [Settings.hidpi]）：像素永远报本机屏幕的**物理像素**，
        // 档位只由比例决定——要 HiDPI 就把本机倍率报上去，被控端把点数取一半建成 2 倍屏
        // （点数少一半 = 界面与字大一倍，帧缓冲仍是全像素，最清楚）；不要就报 1 倍比例，
        // 被控端按像素建 1x 桌面，点数等于像素（桌面空间大一倍、字小一半，一像素对一像素）。
        // 以前"关闭时把像素除以 2"是错的：除完点数照样是像素一半，两档观感一模一样，只是关闭那档糊
        val hidpi = app.settings.value.hidpi
        // 偶数：帧缓冲按像素算，奇数的模式系统不一定给（见 Rust 侧 Shape::fixed）
        val even: (Int) -> Int = { max(2, it) / 2 * 2 }
        val w = even(box?.first?.takeIf { it > 0 } ?: max(1, m.widthPixels - insets.first))
        val h = even(box?.second?.takeIf { it > 0 } ?: max(1, m.heightPixels - insets.second))
        // 本机屏幕的缩放比例（百分之一）：被控端按它挑补屏那块虚拟显示器的档位（2 倍屏建成 HiDPI）
        val scale = if (hidpi) (m.density * 100).roundToInt().coerceIn(1, 65535) else 100
        if (!force && lastViewport?.let { it.first == w && it.second == h && it.third == scale } == true) return
        lastViewport = Triple(w, h, scale)
        Log.i(
            TAG,
            "reporting this screen's usable size ${w}x$h @${scale}% to the host (insets ${insets.first}x${insets.second})"
        )
        command { Commands.viewport(it, w, h, scale, once) }
    }

    /**
     * 横竖屏切换、键盘收起、分屏变动之后按新的可用画面尺寸重报一次
     *
     * 自适应分辨率开着才自动重报：对方按新尺寸重建补屏，画面就铺满新方向，这就是「横竖屏自动适配」。
     * 开关关着时不打扰对方的显示器布局，用户要在设置里手动点「适配当前画面」（见 [fitViewport]）。
     */
    fun viewportChanged() {
        if (!app.settings.value.adaptiveRes) return
        scheduleViewportChanged()
    }

    /**
     * 画面区尺寸变了：等它**稳定下来**再报（见 [VIEWPORT_SETTLE_MS]）
     *
     * 转屏动画、键盘收起、分屏拖动时 [setViewportPx] 会连着来好几回，每回都报的话被控端就要
     * 重建好几回补屏（画面来回闪）。这里每次来都把上一次的推掉重来，最后一回安静下来才真的发。
     * 用户手动点「适配当前画面」（[fitViewport]）、切 HiDPI 开关（[hidpiChanged]）不走这里，立即发。
     */
    private fun scheduleViewportChanged() {
        viewportJob?.cancel()
        viewportJob = scope.launch {
            delay(VIEWPORT_SETTLE_MS)
            if (!app.settings.value.adaptiveRes) return@launch
            reportViewport()
            pushAdaptive()
        }
    }

    /**
     * 手动「适配当前画面」：不管自适应开关，按现在的方向重报一次尺寸
     *
     * 开关关着的时候这一报也带 `once`：对方只按这一次建，窗口后面怎么变都不再跟着
     * （不然关了开关点它，对方那边根本没动静——它只认开着自适应的会话报的尺寸）
     */
    fun fitViewport() {
        reportViewport(force = true, once = true)
        pushAdaptive()
    }

    /**
     * HiDPI 开关变了（见 [Settings.hidpi]）：按新开关重报一次尺寸，对方的补屏跟着重建
     *
     * 和尺寸变了一个道理：自适应开着对方才采纳；关着的时候等用户手动点「适配当前画面」
     */
    fun hidpiChanged() {
        reportViewport(force = true)
        pushAdaptive()
    }

    /** 系统栏 + 挖孔在横 / 竖两个方向各占掉多少像素（取不到就按 0 算，不影响原来的行为） */
    private fun usableInsets(): Pair<Int, Int> {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
            // Android 11 之前拿不到统一的 insets 接口：退回状态栏高度 + 导航条高度
            val res = app.resources
            val status = res.getIdentifier("status_bar_height", "dimen", "android")
                .takeIf { it > 0 }?.let { res.getDimensionPixelSize(it) } ?: 0
            return status to 0
        }
        val wm = app.getSystemService(WindowManager::class.java) ?: return 0 to 0
        val metrics = wm.currentWindowMetrics
        val i = metrics.windowInsets.getInsetsIgnoringVisibility(
            WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout()
        )
        return (i.left + i.right) to (i.top + i.bottom)
    }

    /** 把"自适应分辨率"开关的状态发给对方（见 [Settings.adaptiveRes]）。连上、开关变了时发 */
    fun pushAdaptive() {
        val on = app.settings.value.adaptiveRes
        Log.i(TAG, "adaptive resolution: ${if (on) "on" else "off"}")
        command { Commands.adaptive(it, on) }
    }

    // ───────────────────────────── 命令 ─────────────────────────────

    /** 给当前会话发命令（[Commands]，`make` 拿到会话的 sid）。没连上时丢掉 */
    private fun command(make: (sid: Int) -> JSONObject) {
        val h = handle
        val s = sid
        if (h == 0L || s < 0 || closed) return
        val cmd = make(s)
        val r = Native.ctlCall(h, cmd.toString())
        if (r.contains("\"err\"")) Log.w(TAG, "${cmd.optString("cmd")} failed: $r")
    }

    fun setSurface(surface: Surface?) = decoder.setSurface(surface)

    /** 输入事件（触控、键盘）。`now=false` 的会和后面的鼠标移动合并 */
    fun input(events: List<Any>, now: Boolean = true) {
        if (!viewOnly && _phase.value == Phase.Live) sender.send(events, now)
    }

    fun setQuality(q: Quality) {
        quality.value = q
        sendSettings()
    }

    /**
     * 画面放大了 / 缩回去了（[RemoteView] 每次移动、缩放都会告诉这里，在主线程上）。
     * 放大时向对方要放大后看得清的分辨率（按档位，最多到原始分辨率，还要本机解码器放得下；码率上限不变，
     * 画面静止时几帧之内就补清楚），缩回去之后恢复画质设置里的。手指停下来一会儿才发，免得对方一直重建编码器
     */
    fun setZoom(zoomed: Boolean, shownW: Float, shownH: Float) {
        val want = if (zoomed) shownW to shownH else null
        if (want == zoomWanted) return
        zoomWanted = want
        zoomJob?.cancel()
        zoomJob = scope.launch {
            delay(ZOOM_SETTLE_MS)
            zoomShown = want
            refreshSettings()
        }
    }

    /** 双方都支持的编码格式（对方能编码、本机能硬件解码），压缩率从高到低；还没连上时为空 */
    fun usableCodecs(): List<Codec> = usableCodecs(hello.value?.codecs ?: emptyList())

    private fun usableCodecs(host: List<Codec>): List<Codec> = Codec.PRIORITY.filter { it in host && it in VideoDecoder.decodable }

    /** 要用的格式：用户在设置里选的（双方都支持时），否则双方都支持的压缩率最高的 */
    private fun pickCodec(host: List<Codec>): Codec {
        val usable = usableCodecs(host)
        val preferred = Codec.fromWire(app.settings.value.codec)
        return preferred?.takeIf { it in usable } ?: usable.firstOrNull() ?: Codec.H264
    }

    /** 选编码格式（null = 自动）：记进设置，以后的会话（包括重连）也用它 */
    fun setCodec(c: Codec?) {
        app.updateSettings { it.copy(codec = c?.wire ?: "") }
        val host = hello.value?.codecs ?: return
        val next = pickCodec(host)
        // 选了具体格式就是手动选的（被控端要优先保住它），"自动"这一项不算
        val manual = c != null
        if (quality.value.codec != next || quality.value.manualCodec != manual) {
            setQuality(quality.value.copy(codec = next, manualCodec = manual))
        }
    }

    fun selectDisplay(index: Int) {
        command { Commands.display(it, index) }
    }

    fun setAudio(on: Boolean) {
        audioOn.value = on
        if (on) startAudio() else stopAudio()
    }

    /**
     * 打开 / 关闭对方的防窥模式：对方所有的显示器黑屏、键盘鼠标不起作用，只有控制端看得到、操作得了。
     * 先显示成正在打开 / 已关闭，对方换好了再说（Windows 换成虚拟显示器要几秒）。对方还没说它的状态时只记下来
     */
    fun setPrivacy(on: Boolean) {
        if (viewOnly) return
        val s = privacyState.value
        if (s != null && !s.usable) return
        privacyWanted = on
        if (s == null || handle == 0L || sid < 0 || closed) return
        command { Commands.privacy(it, on) }
        privacyDetail.value = null
        privacyState.value = if (on) PrivacyState.STARTING else PrivacyState.OFF
    }

    // ───────────────────────────── 远程解锁屏幕 ─────────────────────────────

    /**
     * 对方的屏幕状态变了（连上时一次，之后有变化再来）：锁着、对方又开着"允许远程解锁本机屏幕"时，
     * 有存下来的密码就直接解锁，没有就问用户（见方案文档的"远程解锁"）。同一次锁屏最多试 [MAX_UNLOCK_TRIES] 次
     */
    /**
     * 等画面稳住：首帧已经上屏（[painted]），并且画面尺寸 [SCREEN_STABLE_MS] 里没再变。
     *
     * 等不到（断了、对方一直不出画面）最多等 [SCREEN_STABLE_WAIT_MS]，之后照样投一次，
     * 失败了用户还能在悬浮菜单里手动重试——不能让解锁一直悬着。
     */
    private suspend fun waitScreenStable() {
        val until = SystemClock.elapsedRealtime() + SCREEN_STABLE_WAIT_MS
        var size = videoSize.value
        var since = SystemClock.elapsedRealtime()
        while (SystemClock.elapsedRealtime() < until) {
            if (closed || phase.value !is Phase.Live) return
            val now = SystemClock.elapsedRealtime()
            val next = videoSize.value
            if (next != size) {
                size = next
                since = now
            }
            if (painted.value && now - since >= SCREEN_STABLE_MS) return
            delay(80)
        }
    }

    private fun onLockChanged() {
        val isLocked = locked.value == true
        if (!isLocked) {
            unlockTries = 0
            if (unlockState.value !is UnlockState.Done) unlockState.value = UnlockState.Idle
            return
        }
        if (!unlockable.value || closed) return
        // 已经发出去了、正在等用户输密码、刚解开：不重复发起
        when (unlockState.value) {
            is UnlockState.Sending, is UnlockState.Asking, is UnlockState.Done -> return
            else -> Unit
        }
        if (unlockTries >= MAX_UNLOCK_TRIES) {
            unlockState.value = UnlockState.Failed(UnlockFailure.DENIED)
            return
        }
        // 读 Keystore 放到 IO：拿到的是明文，只在这一小段里用
        scope.launch {
            val saved = withContext(Dispatchers.IO) { UnlockStore.load(app, hostKey) }
            if (unlockState.value is UnlockState.Asking || unlockState.value is UnlockState.Sending) return@launch
            if (saved == null) {
                unlockState.value = UnlockState.Asking(null)
                return@launch
            }
            // 锁屏状态常在刚连上、对方还在建屏 / 采集还没起来的时候就到了：那时候投过去，对方锁屏那一侧
            // 根本没有能接输入的画面，投一次失败一次。等画面稳住再投（桌面端 waitScreenStable 同一口径）
            waitScreenStable()
            if (closed || locked.value != true) return@launch
            if (unlockState.value is UnlockState.Asking || unlockState.value is UnlockState.Sending) return@launch
            sendUnlock(saved)
        }
    }

    /**
     * 用户要输密码（`reason` 是上一次失败的原因）：悬浮菜单的"解锁屏幕"、失败后的"重试"都走这里。
     *
     * 人一介入就把这一轮的自动尝试次数清零（和 iOS 的 `askUnlock`、桌面端的 `askUnlock` 一样），试满
     * [MAX_UNLOCK_TRIES] 之后还能由人再点一次；弹窗里默认填着 [savedUnlockPassword]，不改它就是拿原密码再试
     */
    fun askUnlock(reason: UnlockFailure? = null) {
        if (closed || !unlockable.value) return
        unlockTries = 0
        unlockState.value = UnlockState.Asking(reason)
    }

    /**
     * 上一次没能解锁、用户点了画面上那条提示的「重试」：存着密码就直接拿它再投一次（不弹窗），
     * 没存着、或者这一轮已经试满 [MAX_UNLOCK_TRIES] 次了才问用户。
     * 桌面端的 `retryUnlock`、iOS 的 `retryUnlock` 都是这个意思——重试不该先把输密码的框怼到脸上。
     */
    fun retryUnlock(reason: UnlockFailure? = null) {
        if (closed || !unlockable.value) return
        if (unlockTries >= MAX_UNLOCK_TRIES) {
            askUnlock(reason)
            return
        }
        // 读 Keystore 放到 IO：拿到的是明文，只在这一小段里用
        scope.launch {
            val saved = withContext(Dispatchers.IO) { UnlockStore.load(app, hostKey) }
            if (closed || !unlockable.value) return@launch
            // 这中间已经发出去了、或者已经弹了输密码的框：不重复发起
            when (unlockState.value) {
                is UnlockState.Asking, is UnlockState.Sending -> return@launch
                else -> Unit
            }
            if (saved != null) sendUnlock(saved) else askUnlock(reason)
        }
    }

    /** 用户不输了 */
    fun cancelUnlock() {
        if (unlockState.value is UnlockState.Asking) unlockState.value = UnlockState.Idle
    }

    /** 用户把画面上那条"没能解锁"的提示关掉了（提示条右侧的叉），下次锁屏变化再重新提示 */
    fun dismissUnlockFailure() {
        if (unlockState.value is UnlockState.Failed) unlockState.value = UnlockState.Idle
    }

    /**
     * 用密码解锁对方的屏幕：`remember` 为真时存进 Keystore（下次连上自动解锁）。
     * 结果由事件 `unlockResult` 回执，这里只负责发出去
     */
    fun unlock(password: String, remember: Boolean) {
        if (password.isEmpty() || closed) return
        if (remember) UnlockStore.save(app, hostKey, password)
        sendUnlock(password)
    }

    /** 删掉存下来的密码（"清除本机已存的密码"） */
    fun forgetUnlockPassword() {
        UnlockStore.forget(app, hostKey)
        if (unlockState.value is UnlockState.Failed) unlockState.value = UnlockState.Idle
    }

    /** 本机存着这台设备的解锁密码 */
    fun hasSavedUnlock(): Boolean = UnlockStore.load(app, hostKey) != null

    /**
     * 存着的那条密码：重试的弹窗拿它预填，用户不改就直接用原密码再投一次。
     * 只能在非主线程或极短的 UI 场景里调（要解 Keystore、读文件），和 [hasSavedUnlock] 一样不进日志
     */
    fun savedUnlockPassword(): String? = UnlockStore.load(app, hostKey)

    private fun sendUnlock(password: String) {
        if (handle == 0L || sid < 0 || closed) return
        unlockTries++
        unlockState.value = UnlockState.Sending
        command { Commands.unlock(it, password) }
    }

    /**
     * 这一轮连接的第一帧还没上屏（见 [painted]）：每次连接建立时重置。
     * [framesShown] 是累计的、重连后不归零，所以基线挪到当前的帧数。
     */
    private fun resetPainted() {
        paintBase = framesShown.get()
        painted.value = false
    }

    /** 新的会话、会话断了：解锁状态清空（存下来的密码留着） */
    private fun resetUnlock() {
        unlockable.value = false
        locked.value = null
        unlockState.value = UnlockState.Idle
        unlockTries = 0
    }

    @Synchronized
    fun setAvSync(on: Boolean) {
        avSyncOn.value = on
        app.updateSettings { it.copy(avSync = on) }
        sync.setEnabled(on && audio != null)
        decoder.refreshTiming()
    }

    /** 同步缓冲档位（毫秒，0 = 关闭）：声音至少多缓冲这么久，画面跟着后移，音画仍然对齐 */
    @Synchronized
    fun setAvBufferMs(ms: Int) {
        val next = AvSync.clampBufferMs(ms)
        if (avBufferMs.value == next) return
        avBufferMs.value = next
        app.updateSettings { it.copy(avBufferMs = next) }
        sync.setBufferMs(next)
        decoder.refreshTiming()
    }

    /** `tell`：告诉对方开始发声音（连上的时候对方已经按握手里说的开始了，不用） */
    @Synchronized
    private fun startAudio(tell: Boolean = true) {
        if (closed || background || !audioOn.value) return
        if (audio == null) {
            audioError.value = null
            val token = sync.reset()
            audioToken = token
            sync.setBufferMs(avBufferMs.value)
            sync.setEnabled(avSyncOn.value)
            audio = AudioPlayer(sync, token) { error ->
                synchronized(this) {
                    if (audioToken == token) {
                        audioError.value = error
                        audio = null
                        audioToken = sync.reset()
                        sync.setEnabled(false)
                        decoder.refreshTiming()
                    }
                }
            }
        }
        if (tell) command { Commands.audio(it, true) }
    }

    @Synchronized
    private fun stopAudio() {
        command { Commands.audio(it, false) }
        audio?.release()
        audio = null
        audioToken = sync.reset()
        sync.setEnabled(false)
        decoder.refreshTiming()
    }

    /** 把文本同步到对方的剪贴板（对方之后可以粘贴） */
    /** 系统操作（只有对方在 Hello 里列出的才发） */
    fun system(action: SystemAction) {
        if (hello.value?.actions?.contains(action) == true) input(listOf(Input.system(action)))
    }

    fun sendClipboard(text: String) {
        if (text.isNotEmpty()) command { Commands.clipboard(it, text) }
    }

    /** 以键盘输入的方式把文本打到对方当前的输入框里 */
    fun typeText(text: String) {
        text.chunked(512).forEach { input(listOf(Input.text(it))) }
    }

    /** 立即重试（等对方上线时用户点了"重试"） */
    fun retryNow() = signal()

    /** 画面不在屏幕上（应用切到后台）：降到很低的帧率，回来时恢复并要一个关键帧 */
    fun setBackground(bg: Boolean) {
        if (background == bg) return
        background = bg
        applyBackground()
    }

    private fun applyBackground() {
        sendSettings()
        if (background) stopAudio() else if (audioOn.value) startAudio()
    }

    fun close() {
        if (closed) return
        closed = true
        signal()
        val (h, s) = handle to sid
        sender.release()
        if (h != 0L && s >= 0) {
            thread(name = "airhand-close") {
                Native.ctlCall(h, Commands.disconnect(s).toString())
            }
        }
        stopAudio()
        decoder.release()
        scope.cancel()
        if (_phase.value !is Phase.Failed) _phase.value = Phase.Closed
    }

    companion object {
        private const val TAG = "airhand"
        private const val FIRST_SERVER_WAIT_MS = 12_000L
        private const val RETRY_MS = 800L
        private const val OFFLINE_RECHECK_MS = 60_000L
        private const val BACKGROUND_FPS = 2

        /** 放大的手势停下来这么久才按新的大小要分辨率 */
        private const val ZOOM_SETTLE_MS = 400L

        /**
         * 画面区尺寸停下来这么久才报给对方（见 [scheduleViewportChanged]）：
         * 转屏动画、键盘收起、分屏拖动时尺寸会连着变好几回，每回都报对方就要重建好几回补屏
         */
        private const val VIEWPORT_SETTLE_MS = 300L

        /** 同一段锁屏最多自动试几次（用尽后要用户自己点"解锁屏幕"，见 [onLockChanged]） */
        const val MAX_UNLOCK_TRIES = 3

        /** 画面尺寸稳住这么久才算「画面稳了」（自动投递密码要等它，见 [waitScreenStable]） */
        private const val SCREEN_STABLE_MS = 500L

        /** 自动投递密码最多等画面稳住这么久 */
        private const val SCREEN_STABLE_WAIT_MS = 8_000L

        /** "已解开"的状态条显示多久 */
        private const val UNLOCK_DONE_MS = 3_000L

        /** 光标形状：头后面的 RGBA（非预乘）→ Bitmap */
        fun cursorBitmap(b: ByteArray, w: Int, h: Int): Bitmap? {
            var o = Media.payload(b)
            if (w == 0 || h == 0 || b.size < o + w * h * 4) return null
            val px = IntArray(w * h)
            for (i in px.indices) {
                px[i] = Color.argb(b[o + 3].toInt() and 0xff, b[o].toInt() and 0xff, b[o + 1].toInt() and 0xff, b[o + 2].toInt() and 0xff)
                o += 4
            }
            return Bitmap.createBitmap(px, w, h, Bitmap.Config.ARGB_8888)
        }
    }
}

private fun JSONArray?.strings(): List<String> = if (this == null) emptyList() else (0 until length()).map { optString(it) }
