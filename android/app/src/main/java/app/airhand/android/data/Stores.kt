package app.airhand.android.data

import android.content.Context
import android.os.Build
import android.provider.Settings as SystemSettings
import android.util.AtomicFile
import android.util.Log
import app.airhand.android.BuildConfig
import app.airhand.android.controller.AvSync
import app.airhand.android.core.optStringOrNull
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

/**
 * 应用的全部数据：都是 JSON 文件，放在应用自己的数据目录（`filesDir`）里。
 * 没有别的地方存东西：卸载时系统把这个目录整个删掉；清单里也关掉了备份和设备迁移。
 */
internal object JsonFile {
    fun read(file: File): String? = try {
        if (file.exists()) String(AtomicFile(file).readFully(), Charsets.UTF_8) else null
    } catch (e: Exception) {
        Log.w("airhand", "can't read ${file.name}: $e")
        null
    }

    fun write(file: File, text: String) {
        val af = AtomicFile(file)
        val out = af.startWrite()
        try {
            out.write(text.toByteArray(Charsets.UTF_8))
            af.finishWrite(out)
        } catch (e: Exception) {
            af.failWrite(out)
            Log.w("airhand", "can't write ${file.name}: $e")
        }
    }
}

/** 操作方式：自动（电脑用触控板，手机用触屏）/ 触控板 / 触屏 */
enum class TouchMode(val id: String) {
    AUTO("auto"), TRACKPAD("trackpad"), TOUCH("touch");

    companion object {
        fun of(id: String?) = entries.firstOrNull { it.id == id } ?: AUTO
    }
}

/** 电视上画面怎样放进屏幕：完整显示（比例不同时有黑边）/ 铺满（保持比例，裁掉超出的部分）/ 拉伸（填满，不保持比例） */
enum class ScaleMode(val id: String) {
    FIT("fit"), FILL("fill"), STRETCH("stretch");

    companion object {
        fun of(id: String?) = entries.firstOrNull { it.id == id } ?: FIT
    }
}

/** 外接鼠标滚轮怎么换算：自适应（慢滚一格只走一半、连着快滚加速到两倍，贴近 macOS 的手感）/ 固定（每格一样远） */
enum class WheelMode(val id: String) {
    ADAPTIVE("adaptive"), LINEAR("linear");

    companion object {
        fun of(id: String?) = entries.firstOrNull { it.id == id } ?: ADAPTIVE
    }
}

data class Settings(
    /** 中转服务器 host:port */
    val server: String = BuildConfig.DEFAULT_SERVER,
    /** 服务器证书指纹，空字符串表示第一次连上时记下服务器的证书（[trustedFp]），之后只认它 */
    val fingerprint: String = BuildConfig.DEFAULT_SERVER_FP,
    /** 没有填指纹时，第一次连上服务器时记下的指纹（Rust 的 serverTrust 事件），和记下它时的服务器地址 */
    val trustedServer: String = "",
    val trustedFp: String = "",
    /** 告诉对方的本机名称，空字符串表示用系统里的设备名称 */
    val deviceName: String = "",
    /** 默认画质预设 */
    val preset: String = "balanced",
    val touchMode: TouchMode = TouchMode.AUTO,
    /** 连接后播放对方的声音 */
    val audio: Boolean = true,
    /** 看视频时让画面与声音对齐，关闭时优先操作延迟。 */
    val avSync: Boolean = false,
    /** 音画同步时的缓冲（毫秒，0 = 关闭，档位见 AvSync.BUFFER_LEVELS_MS）：声音多缓冲这么久，画面跟着后移，音画仍对齐 */
    val avBufferMs: Int = AvSync.DEFAULT_BUFFER_MS,
    /** 视频编码格式：空字符串表示自动（双方都支持的压缩率最高的格式），否则是 `Codec.wire` */
    val codec: String = "",
    /** 电视上画面的缩放方式 */
    val tvScale: ScaleMode = ScaleMode.FIT,
    /** 控制手机时显示返回 / 主页 / 最近任务按钮 */
    val navKeys: Boolean = true,
    /** 远程画面上方显示状态信息（走的路、编码格式、帧率、分辨率、码率、解码器、解码耗时、延迟、抖动、卡顿帧） */
    val showStats: Boolean = false,
    /** 双击悬浮圆钮直接呼出或收起虚拟键盘（单击仍打开菜单） */
    val doubleTapKeyboard: Boolean = false,
    /**
     * 对方把光标画进了画面里时（拖动、缩放窗口等）也画本机的光标：跟手，只是和画面里的那个一起有两个。
     * 关掉时只看画面里的（见 [app.airhand.android.ui.session.RemoteView]）
     */
    val localCursor: Boolean = true,
    /**
     * 自适应分辨率（控制端的开关，见 [Commands.adaptive]）：对方是电脑时，补屏用的虚拟显示器按本机屏幕的大小建，
     * 画面不用再缩放；关掉就固定 1920×1080。默认打开
     */
    val adaptiveRes: Boolean = true,
    /**
     * 补屏要不要 HiDPI（控制端的开关，默认打开，见 [app.airhand.android.ui.session.RemoteSession.reportViewport]）：
     * 打开时报本机屏幕的物理像素，对方把点数取一半建成 2 倍屏——字大又清楚，代价是帧缓冲是点数的平方。
     * 不是每块屏都吃得消（弱机、弱网、对方显示器配得乱）：关掉就报一半的像素、比例按 1 倍说，
     * 对方建出来的点数一样、帧缓冲只剩四分之一，画面放大后略软，码率和解码压力都下来
     */
    val hidpi: Boolean = true,
    /** 外接鼠标的滚轮反过来滚（屏幕上的双指滑动不变） */
    val reverseWheel: Boolean = false,
    /** 外接鼠标滚轮的速度：百分比，[WHEEL_SPEED_MIN]..[WHEEL_SPEED_MAX] */
    val wheelSpeed: Int = 100,
    /** 外接鼠标滚轮怎么换算 */
    val wheelMode: WheelMode = WheelMode.ADAPTIVE,
    /** 外接鼠标平滑滚动：每一格拆成几小步、约 16 ms 一步发出去（加起来不变），控制 Mac 时更像触控板 */
    val smoothWheel: Boolean = false,
    /**
     * 屏幕上双指滑动的速度：百分比，100 是每 dp 1.5（见 Gestures.WHEEL_PER_DP），[TOUCH_SCROLL_MIN] 起，
     * 最多到按 dp 换算之前的速度（每像素 3），能设到多少要看屏幕密度（Gestures.maxScrollPercent）
     */
    val touchScrollSpeed: Int = 100,
    /** 屏幕上双指滑动松手后接着滚一会儿（惯性） */
    val touchScrollFling: Boolean = false,
    /** 已经看过的手势说明（trackpad / touch / tv） */
    val tipsSeen: Set<String> = emptySet(),
    /**
     * 远程菜单里被收起的低频按钮（见 [app.airhand.android.ui.session.PhoneSession.ToolbarChip]）：
     * 空集合 = 全部显示。设置 → 远程控制栏里一个个开 / 关
     */
    val hiddenChips: Set<String> = emptySet(),
    /**
     * 本机的端到端加密身份：64 位十六进制的私钥（X25519，见 Rust 的 `airhand_link::secure::Identity`）。
     * 做被控端和做控制端用同一个；配对过的电脑靠它认出本机。空字符串表示还没有（见 [SettingsStore.identity]）
     */
    val identity: String = "",
) {
    /** 为现在的服务器记下的指纹（换了服务器就不算） */
    val learnedFp: String? get() = trustedFp.takeIf { it.isNotBlank() && trustedServer.trim() == server.trim() }

    /** 传给 Rust 的 `trust`（`airhand_android::ctl::LinkSettings`） */
    fun trustJson(): Any =
        if (trustedFp.isBlank()) JSONObject.NULL else JSONObject().put("server", trustedServer).put("fp", trustedFp)

    fun toJson(): JSONObject = JSONObject()
        .put("server", server)
        .put("fingerprint", fingerprint)
        .put("trustedServer", trustedServer)
        .put("trustedFp", trustedFp)
        .put("deviceName", deviceName)
        .put("preset", preset)
        .put("touchMode", touchMode.id)
        .put("audio", audio)
        .put("avSync", avSync)
        .put("avBufferMs", avBufferMs)
        .put("codec", codec)
        .put("tvScale", tvScale.id)
        .put("navKeys", navKeys)
        .put("showStats", showStats)
        .put("doubleTapKeyboard", doubleTapKeyboard)
        .put("localCursor", localCursor)
        .put("adaptiveRes", adaptiveRes)
        .put("hidpi", hidpi)
        .put("reverseWheel", reverseWheel)
        .put("wheelSpeed", wheelSpeed)
        .put("wheelMode", wheelMode.id)
        .put("smoothWheel", smoothWheel)
        .put("touchScrollSpeed", touchScrollSpeed)
        .put("touchScrollFling", touchScrollFling)
        .put("tipsSeen", JSONArray(tipsSeen.toList()))
        .put("hiddenChips", JSONArray(hiddenChips.toList()))
        .put("identity", identity)

    companion object {
        const val WHEEL_SPEED_MIN = 5
        const val WHEEL_SPEED_MAX = 200
        const val WHEEL_SPEED_STEP = 5
        const val TOUCH_SCROLL_MIN = 5
        const val TOUCH_SCROLL_STEP = 5

        /** 存着的双指滑动速度认到多少（屏幕密度 5 的上限）；这台能设到多少见 Gestures.maxScrollPercent */
        const val TOUCH_SCROLL_MAX = 1000

        fun parse(o: JSONObject): Settings {
            val d = Settings()
            val tips = o.optJSONArray("tipsSeen")
            val chips = o.optJSONArray("hiddenChips")
            return Settings(
                server = o.optString("server", d.server).ifBlank { d.server },
                fingerprint = o.optString("fingerprint", d.fingerprint),
                trustedServer = o.optString("trustedServer", ""),
                trustedFp = o.optString("trustedFp", ""),
                deviceName = o.optString("deviceName", ""),
                preset = o.optString("preset", d.preset),
                touchMode = TouchMode.of(o.optStringOrNull("touchMode")),
                audio = o.optBoolean("audio", d.audio),
                avSync = o.optBoolean("avSync", d.avSync),
                // 存着的值可能来自旧版本或被手改过：收成最近的档位
                avBufferMs = AvSync.clampBufferMs(o.optInt("avBufferMs", d.avBufferMs)),
                codec = o.optString("codec", d.codec),
                tvScale = ScaleMode.of(o.optStringOrNull("tvScale")),
                navKeys = o.optBoolean("navKeys", d.navKeys),
                showStats = o.optBoolean("showStats", d.showStats),
                doubleTapKeyboard = o.optBoolean("doubleTapKeyboard", d.doubleTapKeyboard),
                localCursor = o.optBoolean("localCursor", d.localCursor),
                adaptiveRes = o.optBoolean("adaptiveRes", d.adaptiveRes),
                hidpi = o.optBoolean("hidpi", d.hidpi),
                reverseWheel = o.optBoolean("reverseWheel", d.reverseWheel),
                wheelSpeed = o.optInt("wheelSpeed", d.wheelSpeed).takeIf { it in WHEEL_SPEED_MIN..WHEEL_SPEED_MAX } ?: d.wheelSpeed,
                wheelMode = WheelMode.of(o.optStringOrNull("wheelMode")),
                smoothWheel = o.optBoolean("smoothWheel", d.smoothWheel),
                touchScrollSpeed = o.optInt("touchScrollSpeed", d.touchScrollSpeed).takeIf { it in TOUCH_SCROLL_MIN..TOUCH_SCROLL_MAX } ?: d.touchScrollSpeed,
                touchScrollFling = o.optBoolean("touchScrollFling", d.touchScrollFling),
                tipsSeen = if (tips == null) emptySet() else (0 until tips.length()).map { tips.getString(it) }.toSet(),
                hiddenChips = chips?.let { a -> (0 until a.length()).map { a.getString(it) }.toSet() } ?: d.hiddenChips,
                identity = o.optString("identity", ""),
            )
        }
    }
}

class SettingsStore(context: Context) {
    private val file = File(context.filesDir, "settings.json")
    private val _flow = MutableStateFlow(load())
    val flow: StateFlow<Settings> = _flow.asStateFlow()
    val value: Settings get() = _flow.value

    private val systemName: String = defaultDeviceName(context)

    private fun load(): Settings =
        JsonFile.read(file)?.let { runCatching { Settings.parse(JSONObject(it)) }.getOrNull() } ?: Settings()

    @Synchronized
    fun update(f: (Settings) -> Settings) {
        val next = f(_flow.value)
        if (next == _flow.value) return
        _flow.value = next
        JsonFile.write(file, next.toJson().toString())
    }

    /** 第一次连上服务器时记下的证书指纹（Rust 的 serverTrust 事件）。设置里填了指纹时用不到，也照样记着 */
    fun learnTrust(server: String, fp: String) {
        if (server.isBlank() || fp.isBlank()) return
        update { it.copy(trustedServer = server, trustedFp = fp) }
    }

    /** 告诉对方的本机名称 */
    fun deviceName(): String = value.deviceName.trim().ifEmpty { systemName }

    /** 本机的端到端加密身份（传给 Rust 的 `identity`）。还没有就生成一个并保存：X25519 的私钥就是 32 个随机字节 */
    @Synchronized
    fun identity(): String {
        value.identity.takeIf { it.length == 64 }?.let { return it }
        val bytes = ByteArray(32).also { java.security.SecureRandom().nextBytes(it) }
        val hex = bytes.joinToString("") { "%02x".format(it) }
        update { it.copy(identity = hex) }
        return hex
    }

    /** Rust 生成了身份（没有传给它时的 identity 事件）：还没有的话记下来 */
    @Synchronized
    fun learnIdentity(key: String) {
        if (value.identity.length != 64 && key.length == 64) update { it.copy(identity = key) }
    }

    companion object {
        fun defaultDeviceName(context: Context): String {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N_MR1) {
                runCatching {
                    SystemSettings.Global.getString(context.contentResolver, SystemSettings.Global.DEVICE_NAME)
                }.getOrNull()?.takeIf { it.isNotBlank() }?.let { return it }
            }
            val model = Build.MODEL ?: ""
            val maker = Build.MANUFACTURER ?: ""
            return if (model.startsWith(maker, ignoreCase = true)) model
            else "${maker.replaceFirstChar { it.uppercase() }} $model".trim()
        }
    }
}

/** 连接过的设备 */
data class SavedDevice(
    /** 6 位控制码 */
    val code: String,
    /** 用户起的名字，null 表示用对方的设备名 */
    val alias: String? = null,
    val hostName: String = "",
    val hostOs: String = "",
    /** 重连凭证（32 位十六进制）：对方不在线时可以等它上线，不算猜码 */
    val resume: String? = null,
    val lastUsed: Long = 0,
    /** 对方的端到端加密公钥（64 位十六进制，第一次连上时记下）：之后只认它 */
    val hostKey: String? = null,
    /** 控制这台 Mac 时互换外接键盘的 Ctrl 和 ⌘（会话菜单的快捷键页里开关，和桌面控制台一样按设备记住） */
    val swapCtrlCommand: Boolean = false,
) {
    fun title(): String = alias?.takeIf { it.isNotBlank() } ?: hostName.takeIf { it.isNotBlank() } ?: ""

    fun toJson(): JSONObject = JSONObject()
        .put("code", code)
        .put("alias", alias ?: JSONObject.NULL)
        .put("hostName", hostName)
        .put("hostOs", hostOs)
        .put("resume", resume ?: JSONObject.NULL)
        .put("lastUsed", lastUsed)
        .put("hostKey", hostKey ?: JSONObject.NULL)
        .put("swapCtrlCommand", swapCtrlCommand)

    companion object {
        fun parse(o: JSONObject) = SavedDevice(
            code = o.getString("code"),
            alias = o.optStringOrNull("alias"),
            hostName = o.optString("hostName"),
            hostOs = o.optString("hostOs"),
            resume = o.optStringOrNull("resume"),
            lastUsed = o.optLong("lastUsed"),
            hostKey = o.optStringOrNull("hostKey"),
            swapCtrlCommand = o.optBoolean("swapCtrlCommand"),
        )
    }
}

class DeviceStore(context: Context) {
    private val file = File(context.filesDir, "devices.json")
    private val _flow = MutableStateFlow(load())
    val flow: StateFlow<List<SavedDevice>> = _flow.asStateFlow()

    private fun load(): List<SavedDevice> {
        val text = JsonFile.read(file) ?: return emptyList()
        return runCatching {
            val a = JSONArray(text)
            (0 until a.length()).mapNotNull { runCatching { SavedDevice.parse(a.getJSONObject(it)) }.getOrNull() }
        }.getOrDefault(emptyList()).sortedByDescending { it.lastUsed }
    }

    @Synchronized
    private fun set(list: List<SavedDevice>) {
        val sorted = list.sortedByDescending { it.lastUsed }.take(MAX)
        _flow.value = sorted
        JsonFile.write(file, JSONArray(sorted.map { it.toJson() }).toString())
    }

    fun get(code: String): SavedDevice? = _flow.value.firstOrNull { it.code == code }

    /** 连上了：记下（或者更新）这台设备。`hostKey` 是这次确认过的对方公钥（第一次连上、或者用户信任了新的身份） */
    @Synchronized
    fun connected(code: String, hostName: String, hostOs: String, resume: String, hostKey: String?) {
        val old = get(code)
        val d = (old ?: SavedDevice(code)).copy(
            hostName = hostName.ifBlank { old?.hostName ?: "" },
            hostOs = hostOs.ifBlank { old?.hostOs ?: "" },
            resume = resume,
            lastUsed = System.currentTimeMillis(),
            hostKey = hostKey?.takeIf { it.isNotBlank() } ?: old?.hostKey,
        )
        set(_flow.value.filter { it.code != code } + d)
    }

    @Synchronized
    fun rename(code: String, alias: String?) {
        set(_flow.value.map { if (it.code == code) it.copy(alias = alias?.trim()?.ifEmpty { null }) else it })
    }

    @Synchronized
    fun setSwapCtrlCommand(code: String, on: Boolean) {
        set(_flow.value.map { if (it.code == code) it.copy(swapCtrlCommand = on) else it })
    }

    @Synchronized
    fun delete(code: String) = set(_flow.value.filter { it.code != code })

    /** 撤销删除 */
    @Synchronized
    fun restore(d: SavedDevice) = set(_flow.value.filter { it.code != d.code } + d)

    @Synchronized
    fun clear() = set(emptyList())

    companion object {
        const val MAX = 50
    }
}

/** 本机作为被控端时服务器分配的控制码和取回它用的密钥 */
data class HostCode(val code: Int, val secret: String)

class HostCodeStore(context: Context) {
    private val file = File(context.filesDir, "host.json")

    @Synchronized
    fun load(): HostCode? = JsonFile.read(file)?.let {
        runCatching {
            val o = JSONObject(it)
            HostCode(o.getInt("code"), o.getString("secret"))
        }.getOrNull()
    }

    @Synchronized
    fun save(c: HostCode?) {
        if (c == null) {
            AtomicFile(file).delete()
        } else {
            JsonFile.write(file, JSONObject().put("code", c.code).put("secret", c.secret).toString())
        }
    }
}

/** 配对过的一个控制端（`key`：它在端到端握手里的公钥；`since`：配对的时间，Unix 毫秒） */
data class PairedDevice(val key: String, val name: String, val since: Long)

/**
 * 本机作为被控端的配对状态：配对码、有人多次输错之后暂停了没有、配对过的控制端。
 * JSON 的格式和 Rust 的 `airhand_link::host::PairingState` 一样：规则都在 Rust 那边，这里只保存和显示
 */
data class Pairing(val code: String, val locked: Boolean, val paired: List<PairedDevice>) {
    fun toJson(): JSONObject = JSONObject()
        .put("code", code)
        .put("locked", locked)
        .put("paired", JSONArray(paired.map { JSONObject().put("key", it.key).put("name", it.name).put("since", it.since) }))

    companion object {
        fun parse(o: JSONObject): Pairing {
            val list = o.optJSONArray("paired") ?: JSONArray()
            return Pairing(
                code = o.optString("code"),
                locked = o.optBoolean("locked"),
                paired = (0 until list.length()).mapNotNull { i ->
                    list.optJSONObject(i)?.let { PairedDevice(it.optString("key"), it.optString("name"), it.optLong("since")) }
                },
            )
        }
    }
}

/**
 * 配对状态（`pairing.json`）。共享的时候由 Rust 维护：每次变化发 `pairing` 事件，这里保存下来，下次开始共享时传回去。
 * 没在共享时才直接改它（忘掉配对过的、更换控制码时一起重来）
 */
class PairingStore(context: Context) {
    private val file = File(context.filesDir, "pairing.json")
    private val _flow = MutableStateFlow(load())
    val flow: StateFlow<Pairing?> = _flow.asStateFlow()
    val value: Pairing? get() = _flow.value

    private fun load(): Pairing? = JsonFile.read(file)?.let { runCatching { Pairing.parse(JSONObject(it)) }.getOrNull() }

    /** `null`：全部重来（下次开始共享时生成新的配对码，配对过的都忘掉） */
    @Synchronized
    fun save(p: Pairing?) {
        if (p == null) AtomicFile(file).delete() else JsonFile.write(file, p.toJson().toString())
        _flow.value = p
    }

    /** 忘掉配对过的控制端（配对码不变） */
    @Synchronized
    fun forget() {
        value?.let { save(it.copy(paired = emptyList())) }
    }
}
