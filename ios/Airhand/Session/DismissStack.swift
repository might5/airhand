import SwiftUI

/// 「退出当前层」的统一栈：整个应用只有这一个"退一层"的入口，三端（macOS / Android / iOS）语义一致。
///
/// 桌面端见 `client/src/lib/dismiss.ts`，Android 见 `ui/DismissStack.kt`。三处都是一套规则：
///
/// * 每一层（二级面板、快捷键页、画质页、游戏编辑器、确认框、sheet）进来时用自己的
///   [close] 登记一层，视图消失时自动摘掉；
/// * 层级用 [Level] 的数字表示，**数字大的先关**：确认框盖在面板上，就先关确认框；
/// * [dismissTop] 一次只关一层；栈顶那层返回 false 表示"现在关不掉"（例如编辑器里有未保存的改动，
///   自己弹了确认框），就继续往下问一层；
/// * 栈空时才真的做"退出这一屏"（会话浮层收起、会话断开）。
///
/// iOS 上没有系统返回键，所以入口是：浮层上的返回 / 关闭按钮、点画面空白处、以及 `dismissTop` 的
/// 显式调用。硬件键盘的 Esc 不归这里管 —— 它照原样发给对方电脑（游戏、编辑器都要用）。
@MainActor
final class DismissStack: ObservableObject {
    static let shared = DismissStack()

    /// 层级：数字大的先关（和桌面端 dismiss.ts、Android DismissStack.Level 一一对应）
    enum Level {
        static let toast = 0
        /// 一整屏（设置页、连接中）
        static let screen = 10
        /// 顶部状态条 / 工具栏
        static let bar = 20
        static let tab = 25
        /// 二级面板：快捷键、画质、显示器、游戏布局……
        static let panel = 30
        /// 贴在按钮旁边的小浮层（菜单、下拉）
        static let popover = 40
        /// 确认框、输入框、解锁键盘
        static let dialog = 50
    }

    private struct Layer {
        let id: UUID
        let level: Int
        let close: () -> Bool
    }

    private var layers: [Layer] = []

    /// 现在有几层。界面里可以读它来画返回箭头 / 决定要不要显示遮罩
    @Published private(set) var depth = 0

    private func publish() {
        depth = layers.count
    }

    func push(id: UUID, level: Int, close: @escaping () -> Bool) {
        remove(id: id)
        layers.append(Layer(id: id, level: level, close: close))
        publish()
    }

    func remove(id: UUID) {
        guard let i = layers.firstIndex(where: { $0.id == id }) else { return }
        layers.remove(at: i)
        publish()
    }

    /// 关掉最上面一层，返回是否关掉了东西。
    /// 一次只关一层：栈顶那层返回 false 就继续往下问（它自己又弹了个确认框，或者它觉得还轮不到它）。
    @discardableResult
    func dismissTop() -> Bool {
        // 层级大的在上；同一层里后登记的在上（后开的先关）
        for layer in layers.sorted(by: { $0.level > $1.level }).reversed() {
            // 上一层在关的过程中可能已经把下面的摘掉了（例如关确认框顺带关掉面板）
            guard layers.contains(where: { $0.id == layer.id }) else { continue }
            if layer.close() { return true }
        }
        return false
    }

    /// 有没有比给定层级更高的层（例如"面板开着时不要直接退出会话"）
    func hasLayer(above level: Int) -> Bool {
        layers.contains { $0.level > level }
    }
}

@MainActor
private struct DismissLayerModifier: ViewModifier {
    let level: Int
    let enabled: Bool
    let close: () -> Bool
    @State private var id = UUID()

    func body(content: Content) -> some View {
        content
            .onAppear { sync() }
            // 层开 / 关（例如 page 从有到无）时重新登记：闭包里改的都是 @State，
            // 换一份新闭包只是让读到的是最新状态，旧闭包指向的仍是同一份存储
            .onChange(of: enabled) { _, _ in sync() }
            .onChange(of: level) { _, _ in sync() }
            .onDisappear { DismissStack.shared.remove(id: id) }
    }

    private func sync() {
        if enabled {
            DismissStack.shared.push(id: id, level: level, close: close)
        } else {
            DismissStack.shared.remove(id: id)
        }
    }
}

extension View {
    /// 把「这一层可以关掉」登记进 [DismissStack]。
    ///
    /// ```swift
    /// panel.dismissLayer(DismissStack.Level.panel) { page = nil; return true }
    /// ```
    ///
    /// 返回 true 表示这一层关掉了；返回 false 表示现在关不了（例如已经弹了确认框），让"退一层"继续往下走。
    func dismissLayer(_ level: Int, enabled: Bool = true, close: @escaping () -> Bool) -> some View {
        modifier(DismissLayerModifier(level: level, enabled: enabled, close: close))
    }
}
