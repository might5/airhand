package app.airhand.android.ui.session

import android.os.Build
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.ui.unit.dp

/**
 * 转屏 / 换屏过场的参数，三端同一套（手机看着一样，电视换屏、桌面端 resize 也是这个观感）：
 *
 * * iOS：`ios/Airhand/Session/SessionController.swift` 里的 `TurnMotion`
 * * Android：本文件（[PhoneSession]、[TvSession] 共用）
 * * 桌面端：`client/src/styles.css` 里的 `--turn-*`
 *
 * 收场一律不按固定时长：等被控端按新尺寸重建了画面、**新尺寸下的第一帧真的显示出来**、
 * 尺寸再稳住 [TURN_SETTLE_MS] 才算切换完成，然后由模糊转清晰渐隐。
 */

/** 进场：一下糊住，用时短、曲线前段陡 */
internal const val TURN_IN_MS = 260

/** 收场：由模糊转清晰，比进场慢，收尾才叫"渐渐" */
internal const val TURN_OUT_MS = 520

/** 过场期间探「新尺寸的帧到了没有」的间隔 */
internal const val TURN_POLL_MS = 60L

/**
 * 新画面「静下来」这么久才算切换完成：这段时间里尺寸没再变、也没有新帧上来。
 *
 * 原来是 250ms，且只看尺寸：被控端报"新补屏第一帧出来了"和显示链路真的把它合成上屏之间还有一小截，
 * 250ms 经常不够——过场散开时屏幕上还是调整前那张旧画面，要再等一会儿新画面才顶上来。
 * 判据用「一段时间没有新帧」而不是「一直在来新帧」：画面完全静止时编码器本来就不发帧。
 */
internal const val TURN_SETTLE_MS = 500L

/** 超过这么久还没轮到新画面，文案换成「还在适配」 */
internal const val TURN_LINGER_MS = 1600L

/** 兜底：等这么久还没好也把画面放出来（宁可看见旧画面，也不能一直糊着不放） */
internal const val TURN_GIVE_UP_MS = 8000L

/**
 * 连接放弃的时限：从连上（握手完成）算起，等这么久还没等到第一帧就**停掉这次连接**，
 * 只提示一次并给重试入口（见 `SessionStatus` 的 timedOut）。
 *
 * 三端同一档（iOS 见 `AppModel.connectTimeout`、桌面端见 `CONNECT_GIVE_UP_MS`）。
 * 以前用的是 [TURN_GIVE_UP_MS] 那一档 8 秒，且只是"把盖着的那层撤掉"：撤掉之后底下是黑屏，
 * 既不说明也不停连接，用户只能干等。20 秒比被控端建屏、唤醒显示器、解锁后恢复采集这些
 * 最慢的正常路径都长，不会在"其实快好了"的时候误判
 */
internal const val CONNECT_GIVE_UP_MS = 20_000L

/** 画面糊到什么程度 */
internal val TURN_BLUR = 26.dp

/** 进场的缓动：陡起、柔和收（对应 iOS 的 (0.22, 0.61, 0.36, 1)） */
internal val TURN_IN_CURVE = CubicBezierEasing(0.22f, 0.61f, 0.36f, 1f)

/** 收场的缓动：easeOutQuint，尾巴拖得长，模糊慢慢散开（对应 iOS 的 (0.16, 1, 0.30, 1)） */
internal val TURN_OUT_CURVE = CubicBezierEasing(0.16f, 1f, 0.30f, 1f)

/**
 * 本机能不能做实时模糊：`Modifier.blur` 底下是 RenderEffect，只有 Android 12（API 31）起才有效。
 * 更老的机器上它是个空操作，画面一点都不会糊。
 */
internal fun canBlurLive(): Boolean = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S

/**
 * 过场时压暗的深度。
 *
 * 能实时模糊时只用 [TURN_DIM_BLURRED]：细节交给模糊遮住，画面还留一点层次，看着不闷；
 * 不能模糊时压到 [TURN_DIM_SOLID]：切换没成功之前，旧画面一个像素的细节都不该让人看见，
 * 哪怕代价是整块发黑，也不能拿旧画面凑数。
 */
internal fun turnDimTarget(liveBlur: Boolean): Float = if (liveBlur) TURN_DIM_BLURRED else TURN_DIM_SOLID

/** 有实时模糊时压暗的深度 */
internal const val TURN_DIM_BLURRED = 0.55f

/** 没有实时模糊（API < 31）时压暗的深度：替模糊挡住旧画面 */
internal const val TURN_DIM_SOLID = 0.92f
