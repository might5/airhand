package app.airhand.android.controller

import kotlin.math.abs
import kotlin.math.roundToInt

/** 音频 / 视频共用的采集时钟映射；本地时间统一用 System.nanoTime（与 AudioTimestamp 相同）。 */
class AvSync {
    private data class VideoSample(val atNs: Long, val offsetNs: Long)

    @Volatile var enabled = false
        private set
    @Volatile var extraMs = 0
        private set

    /**
     * 同步时声音至少额外缓冲这么久（毫秒，档位见 [BUFFER_LEVELS_MS]，0 = 关闭）。extraMs 的下限：
     * 声音多缓冲 B，画面 due 也跟着后移 B，音画差不变，多出来的是吸收网络抖动的余量。
     */
    @Volatile var bufferMs = 0
        private set
    private var audioNs: Long? = null
    private var audioBaseNs: Long? = null
    private var audioAtNs = Long.MIN_VALUE
    private val video = ArrayDeque<VideoSample>()
    private var lastUpdateNs = Long.MIN_VALUE
    private var generation = 0L

    /** 每次启停声音换一代，已经退出的播放器不能污染新会话的时钟。 */
    @Synchronized
    fun reset(): Long {
        generation++
        audioNs = null
        audioBaseNs = null
        audioAtNs = Long.MIN_VALUE
        video.clear()
        extraMs = 0
        lastUpdateNs = Long.MIN_VALUE
        return generation
    }

    @Synchronized
    fun setEnabled(value: Boolean) {
        if (enabled == value) return
        enabled = value
        extraMs = 0
        video.clear()
        lastUpdateNs = Long.MIN_VALUE
    }

    @Synchronized
    fun onAudioClock(token: Long, hostUs: Long, localNs: Long, appliedMs: Double, nowNs: Long) {
        if (token != generation) return
        // 平滑的是去掉额外延迟之后的偏移：延迟本身变了（例如换缓冲档位）是立刻生效的，
        // 对齐不该跟着慢慢飘过去（平滑它会让声音换档位后有几秒的错位）
        val off = localNs - hostUs * 1000 - (appliedMs * MS).toLong()
        val old = audioBaseNs
        audioBaseNs = if (old == null || abs(off - old) > 40 * MS) off else old + (off - old) / 10
        audioNs = audioBaseNs!! + (appliedMs * MS).toLong()
        audioAtNs = nowNs
    }

    /** 换缓冲档位：下一帧起就按新下限算（不用等下一次调整窗口）。 */
    @Synchronized
    fun setBufferMs(ms: Int) {
        val next = ms.coerceIn(0, MAX_EXTRA_MS)
        if (next == bufferMs) return
        bufferMs = next
        lastUpdateNs = Long.MIN_VALUE
    }

    @Synchronized
    fun onVideo(hostUs: Long, arrivalNs: Long, decodeNs: Long): Long {
        video.addLast(VideoSample(arrivalNs, arrivalNs + decodeNs + DISPLAY_NS - hostUs * 1000))
        while (video.isNotEmpty() && (video.first().atNs < arrivalNs - 3_000 * MS || video.size > 600)) video.removeFirst()
        update(arrivalNs)
        return decodeTimeNs(hostUs, arrivalNs, decodeNs)
    }

    @Synchronized
    fun decodeTimeNs(hostUs: Long, nowNs: Long, decodeNs: Long): Long {
        val audio = currentAudio(nowNs) ?: return nowNs
        return (hostUs * 1000 + audio - decodeNs - DISPLAY_NS).coerceIn(nowNs, nowNs + MAX_VIDEO_DELAY_NS)
    }

    /** 解码前承担大部分等待；Surface 只承担剩余的少量延迟，避免耗尽解码器输出缓冲。 */
    @Synchronized
    fun renderTimeNs(hostUs: Long, nowNs: Long): Long {
        val audio = currentAudio(nowNs) ?: return nowNs
        return (hostUs * 1000 + audio).coerceIn(nowNs, nowNs + 50 * MS)
    }

    private fun currentAudio(nowNs: Long): Long? =
        if (enabled && audioNs != null && nowNs - audioAtNs in 0..500 * MS) audioNs else null

    private fun update(nowNs: Long) {
        // 缓冲档位：打开同步时声音至少多等这么久（关掉同步时立即归零，不让缓冲留着）
        val floor = if (enabled) bufferMs else 0
        val base = audioBaseNs
        if (currentAudio(nowNs) == null || base == null) {
            extraMs = 0
            return
        }
        val next = if (video.size < 10 || (lastUpdateNs != Long.MIN_VALUE && nowNs - lastUpdateNs < 2_000 * MS)) {
            // 还没测够（或者刚换了档位）：先按档位缓冲，画面照样对齐
            maxOf(extraMs, floor)
        } else {
            val offsets = video.map { it.offsetNs }.sorted()
            // 下限是缓冲档位：画面比声音快也至少多缓冲这么久（画面 due 跟着后移同样多，音画差不变）
            val want = ((offsets[(offsets.size * 0.9).toInt()] - base).toDouble() / MS).coerceIn(floor.toDouble(), MAX_EXTRA_MS.toDouble())
            when {
                want > extraMs + 15 -> (want + 5).roundToInt().coerceAtMost(MAX_EXTRA_MS)
                want < extraMs - 30 -> if (want > 0) (want + 5).roundToInt().coerceAtMost(MAX_EXTRA_MS) else 0
                else -> extraMs
            }
        }
        if (next != extraMs) {
            extraMs = next
            lastUpdateNs = nowNs
        }
    }

    companion object {
        /** 同步缓冲的档位（毫秒，0 = 关闭）：和控制台 avsync.ts 的 BUFFER_LEVELS、iOS 的 AvBuffer 一致 */
        /** 四档：关 / 120 / 300 / 500 ms（原来 80、150 两档和相邻档差不到一帧的抖动余量，合并） */
        val BUFFER_LEVELS_MS = intArrayOf(0, 120, 300, 500)

        /** 默认档位：120 ms（声音多缓冲 120 ms 吸收网络抖动，画面跟着推迟同样多，音画仍然对齐） */
        const val DEFAULT_BUFFER_MS = 120

        /** 把任意值收成档位（设置里读出来的旧值、界面传错的值） */
        fun clampBufferMs(value: Int): Int =
            BUFFER_LEVELS_MS.minBy { abs(it - value) }

        private const val MS = 1_000_000L
        private const val DISPLAY_NS = 8 * MS
        /** 声音最多为画面额外等这么久（≥ 最大的缓冲档位 500 ms，不能把档位钳掉） */
        const val MAX_EXTRA_MS = 1200

        /**
         * 画面最多推迟这么久：必须容得下最大的缓冲档位（500 ms）加自适应余量，
         * 否则高延迟档下画面被这个上限截断、只能提前显示，音画差就露出来了
         */
        const val MAX_VIDEO_DELAY_NS = 1500 * MS
    }
}
