import SwiftUI
import UIKit

/// 配色和图标的渐变一致（#7B5CFF → #4C7DFF → #12D3EE），深色界面，和 Android 版一样
/// 全 App 的底色与层级：**一套中性灰**，和首页 `Home.bg` 的 #1C1C1C 同族。
///
/// 以前这里是一套偏蓝的深色（#0B0D14 / #151925 / #1D2231），首页换成 #1C1C1C 之后，
/// 设置、共享本机、会话菜单、解锁这几页还是蓝的，点进弹层就换了套色板。
/// 现在底色直接取首页那一档，菜单 / 弹层只靠**明暗**（card / cardHi）和描边分层，
/// 不再出现任何一种独立配色的「蓝板」。可读性靠文字三级色（text / sub / faint）保证。
enum Theme {
    static let c1 = Color(hex: 0x7B5CFF)
    static let c2 = Color(hex: 0x4C7DFF)
    static let c3 = Color(hex: 0x12D3EE)
    static let accent = Color(hex: 0x5B7CFF)
    static let good = Color(hex: 0x4FB98A)
    static let warn = Color(hex: 0xE0A94A)
    static let bad = Color(hex: 0xF26574)
    /// 页面底色：与首页 `Home.bg` 同一档 #1C1C1C
    static let bg = Color(hex: 0x1C1C1C)
    /// 一级面（卡片 / 菜单）：比底色亮一档，中性灰
    static let card = Color(hex: 0x232323)
    /// 二级面（弹层 / 对话框）：再亮一档
    static let cardHi = Color(hex: 0x2A2A2A)
    static let stroke = Color.white.opacity(0.07)
    /// 文字三级：与首页 `Home.text / text2 / text3` 完全一致
    static let text = Color(hex: 0xF1F0ED)
    static let sub = Color(hex: 0xA2A19C)
    static let faint = Color(hex: 0x6B6A65)

    static let gradient = LinearGradient(colors: [c1, c2, c3], startPoint: .topLeading, endPoint: .bottomTrailing)
    static let softGradient = LinearGradient(colors: [c1.opacity(0.28), c2.opacity(0.18), c3.opacity(0.10)], startPoint: .topLeading, endPoint: .bottomTrailing)
}

extension Color {
    init(hex: UInt32, alpha: Double = 1) {
        self.init(.sRGB, red: Double((hex >> 16) & 0xff) / 255, green: Double((hex >> 8) & 0xff) / 255,
                  blue: Double(hex & 0xff) / 255, opacity: alpha)
    }
}

// ───────────────────────────── App 图标 ─────────────────────────────

/// 取 App 的真实图标（Assets 里的 `AppIcon`），不再自己另画一个。
///
/// app icon 不参与 `Image("...")` 的图片命名空间，所以按系统自己给的名字依次找：
/// 先试 `AppIcon`（Xcode 15 之后 asset 里的单尺寸图标可以按名字取到），
/// 取不到再从 Bundle 的 `CFBundleIcons → CFBundlePrimaryIcon → CFBundleIconFiles` 里取最后一个名字。
/// 两者都没有（预览、单元测试这类没有宿主 App 的环境）才退回 `Logo` 图，保证不会画出空白。
enum AppIconAsset {
    static let image: UIImage? = {
        if let img = UIImage(named: "AppIcon") { return img }
        let info = Bundle.main.infoDictionary ?? [:]
        for key in ["CFBundleIcons", "CFBundleIcons~ipad"] {
            guard let icons = info[key] as? [String: Any],
                  let primary = icons["CFBundlePrimaryIcon"] as? [String: Any],
                  let files = primary["CFBundleIconFiles"] as? [String],
                  let name = files.last,
                  let img = UIImage(named: name) else { continue }
            return img
        }
        return nil
    }()
}

/// 首页左上角的 App 图标：真实图标资源 + iOS 图标的圆角比例（22.37%），
/// 描一道极细的白色边，压在深色背景上有边缘但不显脏
struct AppMark: View {
    var size: CGFloat = 34

    private var radius: CGFloat { size * 0.2237 }

    var body: some View {
        Group {
            if let icon = AppIconAsset.image {
                Image(uiImage: icon).resizable().interpolation(.high)
            } else {
                Image("Logo").resizable()
            }
        }
        .frame(width: size, height: size)
        .clipShape(RoundedRectangle(cornerRadius: radius, style: .continuous))
        .overlay {
            RoundedRectangle(cornerRadius: radius, style: .continuous).strokeBorder(Color.white.opacity(0.12), lineWidth: 0.6)
        }
    }
}

// ───────────────────────────── 液态玻璃 ─────────────────────────────

/// 全 App **唯一**的玻璃渲染入口：悬浮球、首页三处（状态药丸 / 粘贴胶囊 / dock）、
/// 会话页状态条与二级面板、提示条、键盘工具条、游戏布局编辑条，全部走这一个 View。
///
/// 严格按苹果 Liquid Glass 规范（WWDC25「Meet Liquid Glass」/「Build a SwiftUI app with Liquid Glass」）：
/// 1. **只用系统 API 生成玻璃**：`Color.clear.glassEffect(_:in:)`，变体一律 `Glass.regular`。
///    不手写 opacity、不叠白色高光渐变、不给玻璃描边、不给玻璃加投影——那些都是自绘模拟。
/// 2. **不染色**：不使用 `Glass.tint`。染色只应用于表达语义（强调某个按钮），不用来压明暗。
///    历史上的 `tint(0.5)` 就是拿染色替玻璃撑场面，已删除。
/// 3. **玻璃底下不垫任何衬底**：垫层会被系统认作「玻璃下的内容层」，backdrop 缓冲常驻有效，
///    静态画面也在维持离屏合成（无会话首页发热的主因之一）。历史上的 `dim` 垫层已删除。
/// 4. **同屏相邻玻璃必须进 `GlassGroup`（`GlassEffectContainer`）**统一采样，不要每块各自采样一遍。
/// 5. **需要展开 / 收起的玻璃传 `glassID` + `namespace`**，由系统负责 morph 形变，不自己写 scale/opacity 过渡。
/// 6. **可交互玻璃**（整块可点）传 `interactive: true`，交给 `Glass.interactive()` 出按压高光与形变；
///    玻璃上的图标按钮**不再叠第二块玻璃**（玻璃套玻璃违规），改用按压缩放（`DockIconButtonStyle`）。
///
/// 老系统（无 Liquid Glass）退回**单层** `.ultraThinMaterial` + 一根细描边：材质由系统给，
/// 不是自绘高光，也不再叠第二层着色。
struct OrbGlassSurface<S: InsettableShape>: View {
    let shape: S
    /// 可交互玻璃：整块都可点的区域传 `true`（如粘贴胶囊、悬浮球）
    var interactive: Bool = false
    /// 参与容器 morph 的标识（配合 `namespace` 使用），如状态条 → 二级面板的展开
    var glassID: String? = nil
    var namespace: Namespace.ID? = nil

    var body: some View {
        #if compiler(>=6.2)
            if #available(iOS 26.0, *) {
                liquid
            } else {
                fallback
            }
        #else
            fallback
        #endif
    }

    #if compiler(>=6.2)
        /// iOS 26 系统液态玻璃：不染色、不垫层、不描边、不投影，明暗与透明度全归系统，
        /// 跟随「设置 → 显示与亮度 → Liquid Glass → 透明 / 色调」的用户偏好。
        @available(iOS 26.0, *)
        @ViewBuilder
        private var liquid: some View {
            let base: Glass = interactive ? .regular.interactive() : .regular
            if let glassID, let namespace {
                Color.clear
                    .glassEffect(base, in: shape)
                    .glassEffectID(glassID, in: namespace)
            } else {
                Color.clear.glassEffect(base, in: shape)
            }
        }
    #endif

    /// 老系统兜底：只有一层材质 + 一根定边描边，不叠着色层、不叠高光层。
    private var fallback: some View {
        shape
            .fill(.ultraThinMaterial)
            .overlay {
                shape.strokeBorder(Color.white.opacity(0.16), lineWidth: 0.8)
            }
    }
}

// ─────────────────── 玻璃的正确用法：玻璃在内容下面，内容在玻璃上面 ───────────────────

/// **所有玻璃界面都必须走这两个入口**，不要自己写 `.background { OrbGlassSurface(...) }`。
///
/// 为什么要有这一层：`Color.clear.glassEffect(...)` 单独作为 `.background` 的兄弟视图时，
/// 系统把这块玻璃当成一个独立渲染层合成，玻璃会被画到**内容之上**——文字、图标全被压在玻璃底下，
/// 看上去就是「东西沉进玻璃里，看不见了」。原来 8 处就是这么写的，全线中招。
///
/// 按苹果的标准做法，玻璃是**内容自身的背景**，要贴着内容一起提交：
/// - `.orbGlass(shape)`：内容 + 玻璃，玻璃由系统画在内容**下面**（`glassEffect` 贴到内容视图本身）；
/// - `.orbGlassBackdrop(shape)`：确实需要「玻璃铺满、内容浮在上面」时用这个显式分层版本，
///   ZStack 里玻璃在前、内容在后，层级由代码写死，不依赖系统合成顺序。
///
/// 老系统（无 Liquid Glass）两套都退回单层 `.ultraThinMaterial` + 一根细描边。
extension View {
    /// 内容自带一块玻璃底：系统把玻璃画在这段内容**下面**（推荐用法）
    @ViewBuilder
    func orbGlass<S: InsettableShape>(_ shape: S, interactive: Bool = false) -> some View {
        #if compiler(>=6.2)
            if #available(iOS 26.0, *) {
                self.glassEffect(interactive ? .regular.interactive() : .regular, in: shape)
            } else {
                self.background { LegacyGlassShape(shape: shape) }
            }
        #else
            self.background { LegacyGlassShape(shape: shape) }
        #endif
    }

    /// 内容自带玻璃底，且参与容器 morph（状态条 ↔ 二级面板那样由系统做形变过渡）
    ///
    /// 老系统没有 morph，退回材质底。
    @ViewBuilder
    func orbGlassMorph<S: InsettableShape>(_ shape: S, id: String, namespace: Namespace.ID) -> some View {
        #if compiler(>=6.2)
            if #available(iOS 26.0, *) {
                self.glassEffect(.regular, in: shape).glassEffectID(id, in: namespace)
            } else {
                self.background { LegacyGlassShape(shape: shape) }
            }
        #else
            self.background { LegacyGlassShape(shape: shape) }
        #endif
    }

    /// 玻璃铺底 + 内容浮在上面：显式 ZStack 分层，玻璃一定在内容之下
    @ViewBuilder
    func orbGlassBackdrop<S: InsettableShape>(_ shape: S,
                                             interactive: Bool = false,
                                             glassID: String? = nil,
                                             namespace: Namespace.ID? = nil) -> some View {
        ZStack {
            OrbGlassSurface(shape: shape, interactive: interactive, glassID: glassID, namespace: namespace)
            self
        }
    }
}

/// 老系统兜底的玻璃底：单层材质 + 一根细描边（不自绘高光、不叠着色）
private struct LegacyGlassShape<S: InsettableShape>: View {
    let shape: S

    var body: some View {
        shape
            .fill(.ultraThinMaterial)
            .overlay { shape.strokeBorder(Color.white.opacity(0.16), lineWidth: 0.8) }
    }
}

/// 悬浮球底：直接复用共享玻璃，球不再自己画深色实底 + 白色描边 + 0.9 半透明
///
/// 形状取 `Capsule` 而不是 `Circle`：宽高相等时胶囊画出来就是一个正圆（圆态观感不变），
/// 球延展成药丸（宽 > 高）时同一份玻璃、同一档染色自然变成两端半圆的长条，
/// 不用为药丸再写第二套渲染，也不会有两套参数漂掉的问题。
struct OrbBallSurface: View {
    var body: some View {
        // 不染色 + interactive：和首页三处、菜单卡片同一套 Dock 标准。
        // 球是整块可点的区域（点击开菜单、拖动换位），交给系统玻璃给按压高光与形变。
        OrbGlassSurface(shape: Capsule(), interactive: true)
    }
}

/// 多处玻璃的**合并容器**：iOS 26 规范要求把同屏相邻的玻璃放进 `GlassEffectContainer`，
/// 由系统合并成一批采样/合成，而不是每块玻璃各自对背景采样一遍。老系统没有这个类型，直接透传。
struct GlassGroup<Content: View>: View {
    var spacing: CGFloat
    let content: Content

    init(spacing: CGFloat = 12, @ViewBuilder content: () -> Content) {
        self.spacing = spacing
        self.content = content()
    }

    var body: some View {
        #if compiler(>=6.2)
            if #available(iOS 26.0, *) {
                GlassEffectContainer(spacing: spacing) { content }
            } else {
                content
            }
        #else
            content
        #endif
    }
}

/// 圆角卡片
///
/// 只开了颜色口子（`fill` / `line`）：首页传和设备行同一套的 `Home.cardFill`（白光渐变叠在 #1C1C1C 上）+ 细描边，
/// 其它页面不传就走实色 `Theme.card`。**卡片本身不是玻璃**——按苹果规范，玻璃只给浮在内容之上的
/// 控件层（dock、工具栏、菜单、悬浮球、提示条），铺在背景上的大面积内容容器用实色，避免为「透出背景」
/// 维持一份常驻背景采样。
struct Card<Content: View>: View {
    var padding: CGFloat = 16
    /// 卡面填充：传 `Home.cardFill` 这类渐变也行（设备行同款），不传走实色 `Theme.card`
    var fill: AnyShapeStyle?
    var line: Color = Theme.stroke
    @ViewBuilder var content: Content

    var body: some View {
        content
            .padding(padding)
            .frame(maxWidth: .infinity, alignment: .leading)
            // iOS 26 上卡片原本也是液态玻璃，但**只有首页传了 fill**；不传 fill 的管理页（如「共享本机」）
            // 底下是静态深色背景，玻璃透不出任何内容、只剩背景采样成本，大面积卡片尤其不该用。
            // 原来那块玻璃本来也被 0.55 染色压成深色，改实色后观感几乎一致。
            .background {
                if let fill {
                    RoundedRectangle(cornerRadius: 20, style: .continuous).fill(fill)
                } else {
                    RoundedRectangle(cornerRadius: 20, style: .continuous).fill(Theme.card)
                }
            }
            .overlay(RoundedRectangle(cornerRadius: 20, style: .continuous).stroke(line))
    }
}

struct SectionTitle: View {
    let text: String
    var color: Color = Theme.sub
    var body: some View {
        Text(text).font(.footnote.weight(.semibold)).foregroundStyle(color).textCase(nil)
            .padding(.horizontal, 4)
    }
}

/// Dock 图标式按压：**玻璃本身不响应**，按压只让玻璃上的内容缩小并轻微提亮。
///
/// 这是 Dock 的标准分工——整块 Dock 是一块系统玻璃，图标是玻璃上的内容，按下时动的是图标，
/// 不是再叠一块玻璃去出高光（玻璃套玻璃违规，也会重新引入离屏合成）。
struct DockIconButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .scaleEffect(configuration.isPressed ? 0.90 : 1)
            .brightness(configuration.isPressed ? 0.08 : 0)
            .animation(.spring(response: 0.24, dampingFraction: 0.72), value: configuration.isPressed)
    }
}

/// 主按钮：**背景交给系统材质**（液态玻璃），不再自绘渐变
///
/// 原来这里是「品牌色渐变实底 + 深色字」：那段自绘背景既不是系统材质，又和 iOS 26 的
/// 控件观感对不上（WEB-02 / A-06 要求控件层优先删掉自定义背景）。现在背景统一走 `orbGlass`
/// 这个唯一入口（iOS 26 上是 `glassEffect(.regular)`，老系统退回单层 `.ultraThinMaterial` 底）。
/// 高度 52pt、圆角 16、`.headline` 字号与按压缩放反馈一概不变。
///
/// 禁用态不再用「半透明色块」暗示，改成文字降透明 + 整块略微透明：玻璃本身不收颜色，
/// 表达可用性的只能是内容。
struct PrimaryButtonStyle: ButtonStyle {
    var enabled = true
    /// 保留参数：老调用点仍按品牌色传参。玻璃不染色，这个值不再上背景（保持源码兼容）
    var fill: LinearGradient = Theme.gradient
    var text: Color = .white
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.headline)
            .foregroundStyle(text.opacity(enabled ? 1 : 0.45))
            .frame(maxWidth: .infinity, minHeight: 52)
            .orbGlass(RoundedRectangle(cornerRadius: 16, style: .continuous), interactive: true)
            .opacity(enabled ? 1 : 0.55)
            .scaleEffect(configuration.isPressed ? 0.98 : 1)
            .animation(.spring(duration: 0.2), value: configuration.isPressed)
    }
}

/// 次按钮：同样去掉自绘的实色底与描边，背景走系统玻璃
///
/// `fill` / `line` 保留只为兼容老调用点（它们逐处传了首页的 soft / edge 色），不再上屏。
/// `minHeight` 44pt 是 HIG 的触控目标下限，圆角 12、`.subheadline` 字重与按压缩放不变。
struct SecondaryButtonStyle: ButtonStyle {
    var tint: Color = Theme.text
    var fill: Color = Theme.cardHi
    var line: Color = Theme.stroke
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(tint)
            .padding(.horizontal, 14)
            .frame(minHeight: 44)  // HIG 触控目标下限 44pt
            .orbGlass(RoundedRectangle(cornerRadius: 12, style: .continuous), interactive: true)
            .scaleEffect(configuration.isPressed ? 0.97 : 1)
            .animation(.spring(duration: 0.2), value: configuration.isPressed)
    }
}

/// 状态小圆点 + 文字
struct StatusPill: View {
    let color: Color
    let text: String
    var spinning = false
    var fill: Color?
    var line: Color = Theme.stroke
    var textColor: Color = Theme.sub

    var body: some View {
        HStack(spacing: 6) {
            if spinning {
                ProgressView().controlSize(.mini).tint(color)
            } else {
                Circle().fill(color).frame(width: 7, height: 7)
                    .shadow(color: color.opacity(0.8), radius: 4)
            }
            Text(text).font(.caption.weight(.medium)).foregroundStyle(textColor).lineLimit(1)
        }
        .padding(.horizontal, 10).padding(.vertical, 6)
        .background {
            if let fill {
                Capsule().fill(fill)
            } else {
                // 和 Card 同因：状态胶囊出现在静态深色页面上，玻璃没有可透的内容，改实色
                Capsule().fill(Theme.card)
            }
        }
        .overlay(Capsule().stroke(line))
    }
}

/// 设备图标（系统类型）
struct DeviceIcon: View {
    let os: OsKind
    var size: CGFloat = 44
    /// 首页按桌面端传：深色实底 + 细描边 + 中性灰图标；不传仍是原来的品牌渐变底
    var solid: Color?
    var lineColor: Color = Color.white.opacity(0.08)
    var iconTint: Color = .white

    var body: some View {
        ZStack {
            RoundedRectangle(cornerRadius: size * 0.3, style: .continuous)
                .fill(solid ?? Color.clear)
                .overlay {
                    if solid == nil {
                        RoundedRectangle(cornerRadius: size * 0.3, style: .continuous).fill(Theme.softGradient)
                    }
                }
            RoundedRectangle(cornerRadius: size * 0.3, style: .continuous).stroke(lineColor)
            Image(systemName: os.symbol).font(.system(size: size * 0.42, weight: .medium)).foregroundStyle(iconTint)
        }
        .frame(width: size, height: size)
    }
}

/// “我的设备”左侧的缩略图：不画真实截屏，按参考稿的写法画那台机器的「机身 + 系统标志性壁纸」。
///
/// 手机是会被认出来的那种机身——iOS 有灵动岛、Android 有打孔，边框是一圈深色中框；
/// 电脑是机身形状本身：Mac 是带底座的笔记本，Windows / Linux 是带支架的显示器；
/// 屏幕里填的是那个系统最眼熟的一张壁纸（macOS 紫罗兰、Windows 11 蓝 bloom、Ubuntu 茄紫橙、
/// iOS 紫青、Material You 青绿）。系统不明时不假装是某个系统，只给中性灰蓝。
/// 全部按 `size` 等比缩放，列表里左右仍然对齐。
struct DeviceThumb: View {
    let os: OsKind
    var size: CGFloat = 46

    var body: some View {
        ZStack {
            switch os {
            case .ios:
                phone(wallpaper: Home.wallpaperIOS, island: true, bezel: Color(hex: 0x101218))
            case .android:
                phone(wallpaper: Home.wallpaperAndroid, island: false, bezel: Color(hex: 0x14161C))
            case .mac:
                laptop
            case .windows:
                monitor(wallpaper: Home.wallpaperWindows)
            case .linux:
                monitor(wallpaper: Home.wallpaperLinux)
            case .unknown:
                monitor(wallpaper: Home.wallpaperGeneric, stand: false)
            }
        }
        .frame(width: size, height: size)
    }

    // ── 手机：中框 + 屏幕 + 顶部特征（灵动岛 / 打孔） ──

    private func phone(wallpaper: LinearGradient, island: Bool, bezel: Color) -> some View {
        let w = size * 0.46, h = size * 0.90, r = size * 0.135
        return ZStack {
            RoundedRectangle(cornerRadius: r, style: .continuous)
                .fill(bezel)
                .overlay { RoundedRectangle(cornerRadius: r, style: .continuous).strokeBorder(Color.white.opacity(0.16), lineWidth: 0.6) }
            screen(wallpaper: wallpaper, width: w - size * 0.075, height: h - size * 0.075, radius: r - size * 0.024)
            if island {
                Capsule().fill(Color.black.opacity(0.9))
                    .frame(width: w * 0.46, height: max(1.6, size * 0.048))
                    .offset(y: -h / 2 + size * 0.10)
            } else {
                Circle().fill(Color.black.opacity(0.85))
                    .frame(width: size * 0.055, height: size * 0.055)
                    .offset(y: -h / 2 + size * 0.085)
            }
        }
        .frame(width: w, height: h)
        .shadow(color: .black.opacity(0.45), radius: size * 0.07, y: size * 0.02)
    }

    // ── Mac：屏幕盖 + 一条更宽的底座 ──

    private var laptop: some View {
        let w = size * 0.84, h = size * 0.56, r = size * 0.055
        return VStack(spacing: size * 0.035) {
            ZStack {
                RoundedRectangle(cornerRadius: r, style: .continuous)
                    .fill(Color(hex: 0x191C23))
                    .overlay { RoundedRectangle(cornerRadius: r, style: .continuous).strokeBorder(Color.white.opacity(0.16), lineWidth: 0.6) }
                screen(wallpaper: Home.wallpaperMac, width: w - size * 0.07, height: h - size * 0.07, radius: r * 0.5)
            }
            .frame(width: w, height: h)
            // 底座：比屏幕盖宽一点，弧形下沿就是笔记本那一面
            RoundedRectangle(cornerRadius: size * 0.03, style: .continuous)
                .fill(LinearGradient(colors: [Color(hex: 0x515A6B), Color(hex: 0x2B303B)],
                                     startPoint: .top, endPoint: .bottom))
                .frame(width: size * 0.98, height: size * 0.075)
                .overlay(alignment: .top) {
                    Capsule().fill(Color.black.opacity(0.35)).frame(width: size * 0.16, height: max(1, size * 0.018))
                }
        }
        .shadow(color: .black.opacity(0.45), radius: size * 0.06, y: size * 0.02)
    }

    // ── Windows / Linux：显示器 + 支架 + 脚 ──

    private func monitor(wallpaper: LinearGradient, stand: Bool = true) -> some View {
        let w = size * 0.84, h = size * 0.54, r = size * 0.05
        return VStack(spacing: 0) {
            ZStack {
                RoundedRectangle(cornerRadius: r, style: .continuous)
                    .fill(Color(hex: 0x16191F))
                    .overlay { RoundedRectangle(cornerRadius: r, style: .continuous).strokeBorder(Color.white.opacity(0.16), lineWidth: 0.6) }
                screen(wallpaper: wallpaper, width: w - size * 0.07, height: h - size * 0.09, radius: r * 0.45)
            }
            .frame(width: w, height: h)
            if stand {
                Rectangle().fill(Color(hex: 0x2A2F3A)).frame(width: size * 0.09, height: size * 0.10)
                RoundedRectangle(cornerRadius: size * 0.025, style: .continuous)
                    .fill(LinearGradient(colors: [Color(hex: 0x3B424F), Color(hex: 0x22262F)],
                                         startPoint: .top, endPoint: .bottom))
                    .frame(width: size * 0.36, height: size * 0.055)
            }
        }
        .shadow(color: .black.opacity(0.45), radius: size * 0.06, y: size * 0.02)
    }

    // ── 屏幕：壁纸 + 左上角一道高光，缩到这么小也像一块亮着的屏 ──

    private func screen(wallpaper: LinearGradient, width: CGFloat, height: CGFloat, radius: CGFloat) -> some View {
        RoundedRectangle(cornerRadius: radius, style: .continuous)
            .fill(wallpaper)
            .overlay {
                RoundedRectangle(cornerRadius: radius, style: .continuous)
                    .fill(RadialGradient(colors: [Color.white.opacity(0.22), .clear],
                                         center: UnitPoint(x: 0.26, y: 0.18), startRadius: 0, endRadius: width * 0.85))
            }
            .overlay {
                RoundedRectangle(cornerRadius: radius, style: .continuous)
                    .strokeBorder(Color.black.opacity(0.25), lineWidth: 0.5)
            }
            .frame(width: width, height: height)
    }
}

/// 底部弹出的提示条（可以带一个操作）
struct ToastView: View {
    let toast: AppModel.Toast
    let action: () -> Void

    var body: some View {
        HStack(spacing: 12) {
            Text(toast.text).font(.subheadline).foregroundStyle(.white).lineLimit(3)
            if let a = toast.action {
                Spacer(minLength: 4)
                Button(a, action: action).font(.subheadline.weight(.bold)).foregroundStyle(Theme.c3)
            }
        }
        .padding(.horizontal, 16).padding(.vertical, 12)
        // 提示条也是一块玻璃：走共享玻璃（系统 Liquid Glass / 老系统材质兜底），
        // 不再自己叠材质 + 白描边 + 黑板阴影那三层手绘模拟
        // 玻璃走统一入口，文字在玻璃之上
        .orbGlass(RoundedRectangle(cornerRadius: 16, style: .continuous))
        .padding(.horizontal, 16)
    }
}

/// 在任意视图上叠一个提示条（AppModel.toast），几秒后自动消失
struct ToastHost: ViewModifier {
    @Bindable var app: AppModel

    func body(content: Content) -> some View {
        content.overlay(alignment: .bottom) {
            if let t = app.toast {
                ToastView(toast: t) {
                    app.toastAction?()
                    app.toast = nil
                }
                .padding(.bottom, 24)
                .transition(.move(edge: .bottom).combined(with: .opacity))
                .task(id: t.id) {
                    try? await Task.sleep(for: .seconds(t.action == nil ? 2.6 : 6))
                    if app.toast?.id == t.id { withAnimation { app.toast = nil } }
                }
            }
        }
        .animation(.spring(duration: 0.35), value: app.toast)
    }
}

extension View {
    func toasts(_ app: AppModel) -> some View { modifier(ToastHost(app: app)) }
}

/// 相对时间（“3 分钟前”）
func relativeTime(_ t: Double) -> String {
    guard t > 0 else { return "" }
    let f = RelativeDateTimeFormatter()
    f.unitsStyle = .short
    return f.localizedString(for: Date(timeIntervalSince1970: t), relativeTo: Date())
}

// ─────────────────────── 首页视觉规格（对齐桌面端） ───────────────────────

/// 首页（“远程”页 / 设备列表）的视觉规格，逐项对应桌面端 `client/src/styles.css` 的新建连接页：
/// `.newtab` 的底色与光晕、`.nt-card` 的实色卡片 + 细描边、`.code-box` 的输入格、
/// `.primary-btn` 的中性白金属主按钮、`.device-item` 的设备行、`.section-title` 的段标题。
///
/// 首页正文只用这一套中性灰白，品牌紫青渐变只留在应用标志这类装饰处；
/// 设置、共享本机等其它页面仍走 `Theme.*`，不受这套改动影响。
enum Home {
    // 底色：定稿截图取的纯色 #1C1C1C（不带渐变、不带光晕，三端统一）
    static let bg = Color(hex: 0x1C1C1C)

    // 卡面：和设备行**同一套**——white 5.5%→2% 的斜向渐变叠在 #1C1C1C 上，再配 1px 白 6% 描边。
    // 以前登录卡/控制码卡是实色 #252A36（偏蓝的独立色板），和设备行摆在一起像两块不同产品的卡。
    // 现在只有 `item` 一个来源：设备行、登录卡、控制码卡、设置卡、空态卡全都用它。
    static let item = LinearGradient(colors: [Color.white.opacity(0.055), Color.white.opacity(0.02)],
                                     startPoint: .topLeading, endPoint: .bottomTrailing)
    /// 卡片填充（`Card(fill:)` 直接传这个）
    static var cardFill: AnyShapeStyle { AnyShapeStyle(item) }
    static let cardLine = Color.white.opacity(0.06)

    // 输入槽 / 分隔线（--well / --edge / --edge-2）
    static let well = Color.black.opacity(0.42)
    static let edge = Color.white.opacity(0.07)
    static let edge2 = Color.white.opacity(0.11)
    static let soft = Color.white.opacity(0.05)

    // 文字层级（--text / --text-2 / --text-3）
    static let text = Color(hex: 0xF1F0ED)
    static let text2 = Color(hex: 0xA2A19C)
    static let text3 = Color(hex: 0x6B6A65)

    // 品牌色：直接取自 App 图标（紫 #7B5CFF → 蓝 #4C7DFF → 青 #12D3EE）。
    // 只用在「当前这一步操作」的地方（控制码焦点格、dock 选中项），正文仍是中性灰白
    static let brand1 = Color(hex: 0x7B5CFF)
    static let brand2 = Color(hex: 0x4C7DFF)
    static let brand3 = Color(hex: 0x12D3EE)
    /// 控制码焦点格的描边：上紫下青，和图标同一道渐变
    static let focusLine = LinearGradient(colors: [brand1, brand2, brand3], startPoint: .topLeading, endPoint: .bottomTrailing)
    /// 焦点格的底色（叠在 well 上）：很淡的品牌色，框亮但字仍压得住
    static let focusWell = LinearGradient(colors: [brand1.opacity(0.30), brand2.opacity(0.16), brand3.opacity(0.10)],
                                          startPoint: .topLeading, endPoint: .bottomTrailing)
    /// 焦点格的柔光（描边外一圈同色扩散）
    static let focusGlow = Color(hex: 0x6C7DFF)

    // 状态色
    static let good = Color(hex: 0x4FB98A)
    static let warn = Color(hex: 0xE0A94A)
    static let bad = Color(hex: 0xF26574)
    static let errorText = Color(hex: 0xFFA3AC)

    // 主按钮：中性白金属渐变（--brand）+ 黑字
    static let brandTop = Color(hex: 0xFAF9F6)
    static let brandBottom = Color(hex: 0xDEDCD6)
    static let brand = LinearGradient(colors: [brandTop, brandBottom], startPoint: .top, endPoint: .bottom)
    static let brandText = Color(hex: 0x0B0B0C)

    // 图标底座（.avatar：rgba(0,0,0,0.28)）
    // 原来这里还有一个灰蓝渐变 `hero`（#2C3140 → #202431）给「进行中的会话卡」用，
    // 卡面统一到 `item` 之后它已无人引用，直接删掉，不再留一块偏蓝的色板。
    static let avatarFill = Color.black.opacity(0.28)

    // 设备缩略图里「屏幕上那张壁纸」：每个系统挑它最眼熟的一张，缩到 20pt 宽也能认出来
    /// macOS：紫罗兰→品红的流动壁纸
    static let wallpaperMac = LinearGradient(colors: [Color(hex: 0x2B1D5E), Color(hex: 0x6C4BD8), Color(hex: 0xC387FF)],
                                             startPoint: .bottomLeading, endPoint: .topTrailing)
    /// Windows 11：深蓝底 + 中央蓝色光晕（bloom）
    static let wallpaperWindows = LinearGradient(colors: [Color(hex: 0x0A2148), Color(hex: 0x1467D8), Color(hex: 0x51B4FF)],
                                                 startPoint: .bottomTrailing, endPoint: .topLeading)
    /// Linux（Ubuntu）：茄紫→橙
    static let wallpaperLinux = LinearGradient(colors: [Color(hex: 0x2A0A16), Color(hex: 0xA6361F), Color(hex: 0xF0863A)],
                                               startPoint: .bottomLeading, endPoint: .topTrailing)
    /// iOS：紫→蓝青
    static let wallpaperIOS = LinearGradient(colors: [Color(hex: 0x2A1B5C), Color(hex: 0x8B5CF6), Color(hex: 0x5AC8FA)],
                                             startPoint: .bottomTrailing, endPoint: .topLeading)
    /// Android：Material You 的青绿
    static let wallpaperAndroid = LinearGradient(colors: [Color(hex: 0x0E2A2A), Color(hex: 0x2C8C7A), Color(hex: 0xA7E8C8)],
                                                 startPoint: .bottomLeading, endPoint: .topTrailing)
    /// 系统不明：中性灰蓝，不假装是某个系统
    static let wallpaperGeneric = LinearGradient(colors: [Color(hex: 0x2C3140), Color(hex: 0x555F75)],
                                                 startPoint: .bottomLeading, endPoint: .topTrailing)
}
