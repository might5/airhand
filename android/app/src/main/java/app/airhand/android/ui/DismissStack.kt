package app.airhand.android.ui

import androidx.activity.compose.BackHandler
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.remember

/**
 * 「退出当前层」的统一栈：整个应用的返回键（以及界面上的返回箭头）只有这一个入口。
 *
 * 以前每个界面各自挂一个 [BackHandler]，各自在回调里写一长串 `if` 判断「现在关哪个」：
 * 设置页、菜单、编辑器、确认框各管一段，界面上同时开着几层时谁先关完全看 Compose 里
 * 谁后注册，加了新面板还得回头改别人那段判断。这里改成和桌面端
 * `client/src/lib/dismiss.ts` 同一套语义：
 *
 * * 每一层进来时用 [DismissLayer] 把自己的「关掉自己」登记进来，离开时自动摘掉；
 * * 层级用 [DismissLevel] 的数字表示，**数字大的先关**（确认框盖在菜单上，就先关确认框）；
 * * [dismissTop] 一次只关一层：栈顶那层说「关不掉」就往下问一层，
 *   所以「编辑器里有未保存的改动」可以自己弹确认框，而不是让调用方去猜；
 * * 栈空时才把返回键交还给系统（退出会话页 / 回桌面）。
 *
 * 界面里的返回箭头、返回键、手势返回都走 [dismissTop]，行为一致。
 */
object DismissStack {
    /** 层级：数字大的先关（和桌面端 dismiss.ts 的 DismissLevel 一一对应） */
    object Level {
        const val TOAST = 0
        const val SCREEN = 10
        const val BAR = 20
        const val TAB = 25
        const val PANEL = 30
        const val POPOVER = 40
        const val DIALOG = 50
    }

    private class Layer(val key: Any, val level: Int, val close: () -> Boolean)

    // 用 Compose 的快照列表：登记 / 摘掉时，挂在 BackHandler 上的界面自动重组，enabled 跟着变
    private val layers = mutableStateListOf<Layer>()

    /** 现在有没有可关的层（在组合里读，栈一变就重组） */
    @Composable
    fun hasLayers(): Boolean = layers.isNotEmpty()

    /** 在组合外用（手势回调、按键处理）：问一次当前有没有层 */
    fun any(): Boolean = layers.isNotEmpty()

    fun push(key: Any, level: Int, close: () -> Boolean) {
        remove(key)
        layers.add(Layer(key, level, close))
    }

    fun remove(key: Any) {
        val i = layers.indexOfFirst { it.key == key }
        if (i >= 0) layers.removeAt(i)
    }

    /**
     * 关掉最上面一层，返回是否关掉了东西。
     * 一次只关一层：栈顶那层返回 false（它自己又弹了个确认框、或者它觉得还轮不到它）就继续往下问。
     */
    fun dismissTop(): Boolean {
        // 层级大的在上；同一层里后登记的在上（后开的先关）。sortedByDescending 是稳定排序，
        // 反转后同一层里正好是「后登记的先关」
        for (layer in layers.sortedByDescending { it.level }.asReversed()) {
            // 上一层在关的过程中可能已经把下面的摘掉了（例如关确认框顺带关掉菜单）
            if (layers.none { it.key == layer.key }) continue
            if (layer.close()) return true
        }
        return false
    }
}

/**
 * 把「这一层可以关掉」登记进 [DismissStack]。通常在界面里包一层：
 *
 * ```
 * DismissLayer(enabled = menu, level = DismissStack.Level.PANEL) { menu = false; true }
 * ```
 *
 * 返回 true 表示这一层关掉了；返回 false 表示现在关不了（例如有未保存的改动，已经弹了确认框），
 * 让返回键继续交给下面一层。
 */
@Composable
fun DismissLayer(
    enabled: Boolean = true,
    level: Int = DismissStack.Level.PANEL,
    close: () -> Boolean,
) {
    val key = remember { Any() }
    // close 每次重组都是新的闭包（捕获了最新的状态），登记时换成最新的那份
    DisposableEffect(enabled, level, close) {
        if (enabled) DismissStack.push(key, level, close) else DismissStack.remove(key)
        onDispose { DismissStack.remove(key) }
    }
}

/**
 * 页面级的返回键：整个界面只挂这一个（每屏一个，别在子面板里再挂）。
 * 栈里有层就关一层；栈空时 [onEmpty]（会话页问「是否断开」、设置页回上一级……），
 * 不给 [onEmpty] 就交回系统（Activity 的默认行为）。
 */
@Composable
fun BackToDismiss(onEmpty: (() -> Boolean)? = null) {
    BackHandler(enabled = DismissStack.hasLayers() || onEmpty != null) {
        if (DismissStack.dismissTop()) return@BackHandler
        onEmpty?.invoke()
    }
}
