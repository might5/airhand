package app.airhand.android.ui.session

import android.app.Activity
import android.content.pm.ActivityInfo
import android.view.OrientationEventListener
import kotlin.math.abs

/**
 * 断开连接回到设备列表时把画面掰回竖屏。
 *
 * 远程画面会跟着对方的画面横过来，用户也可能在菜单里手动切成横屏（见 [ScreenOrientation]）；
 * 断开之后如果就这么回到设备列表，列表会带着横屏的颜色留在那，手机还横着拿时更是回不去竖屏。
 * 所以离开远程画面时先跟列表说一声（[request]），列表一露头就把自己掰成竖屏（[apply]），
 * 等手机不再横着拿了再把方向还给系统（[release]）——之后照样能自由旋转。
 *
 * 和 iOS 的 PortraitRestore 是同一条路：先压成竖屏，设备不再横握时才放开方向锁。
 */
object PortraitRestore {
    /** 手机还横着拿的判定：离横握（90° / 270°）差不到这么多度就算还横着 */
    private const val LANDSCAPE_DEG = 45

    /** 下一次回到设备列表要把画面掰回竖屏 */
    private var pending = false

    /** 现在正掰着：手机还横着拿就不放开，免得刚掰回来又立刻转回去 */
    private var locking = false

    private var watcher: OrientationEventListener? = null

    /** 离开远程画面（确认断开、会话结束）时调用：回到设备列表要把画面掰回竖屏 */
    fun request() {
        pending = true
    }

    /**
     * 回到设备列表时调用（每次 [Activity.onStart] 都调）。
     * 掰着的时候界面可能因为转屏重建，重建后再调一次也照样掰在竖屏上，等手机竖直了才放开
     */
    fun apply(activity: Activity) {
        if (!pending && !locking) return
        pending = false
        locking = true
        activity.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
        if (watcher != null) return
        val w = object : OrientationEventListener(activity) {
            override fun onOrientationChanged(orientation: Int) {
                // 平放时系统给不出角度，等它给出为止
                if (orientation == ORIENTATION_UNKNOWN) return
                val fromLandscape = minOf(abs(orientation - 90), abs(orientation - 270))
                // 手机不再横着拿了：把方向还给系统，用户可以自由旋转
                if (fromLandscape > LANDSCAPE_DEG) release(activity)
            }
        }
        if (w.canDetectOrientation()) {
            w.enable()
            watcher = w
        } else {
            // 没有方向传感器（少数平板 / 电视盒子）：掰一下就放开，别把方向一直锁住
            release(activity)
        }
    }

    /** 设备列表退到后台时停掉传感器监听（回来时 [apply] 会重新挂上） */
    fun stop() {
        watcher?.disable()
        watcher = null
    }

    private fun release(activity: Activity) {
        locking = false
        watcher?.disable()
        watcher = null
        // 清单里没有写死方向，UNSPECIFIED 就是"跟着系统和用户的旋转设置走"
        activity.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
    }
}
