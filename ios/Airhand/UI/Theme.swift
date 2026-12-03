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

/// 悬浮菜单玻璃的参数（只在这里调，主栏 / 二级面板 / 悬浮球共用同一套）。
///
/// 踩过的坑：`Glass.regular.tint(c)` 里颜色的 alpha 只决定「着色浓淡」，
/// 并不控制系统玻璃本身的厚度 / 不透明度——所以把染色 0.5 降到 0.3，实机看不出任何变化。
/// 透明度完全交回系统：iOS 26 的玻璃由系统 Liquid Glass 渲染，跟随
/// 「设置 → 显示与亮度 → Liquid Glass → 透明 / 色调」的用户偏好（选「透明」更通透，
/// 选「色调」系统自己加不透明度）。这里不手写任何 opacity、也不再自行判断辅助功能开关
/// 去切实色，否则就是拿手写的常量把系统偏好削平。
enum OrbGlass {
    /// 玻璃染色浓度（只影响着色深浅，只着色不压透明度：alpha 越小越接近无染色玻璃）。
    /// 悬浮球与菜单卡片（主栏 / 二级面板）**共用这一个值**——同一段渲染代码、同一个变体、同一浓度，
    /// 不再给卡片留更淡的兜底值。
    /// 0.30 → 0.12：球延展成药丸后面积一大，原来这层着色在远程画面上糊成半块深色板，压得背景看不见。
    static let tint: Double = 0.12
    /// **一律 `Glass.regular`**。历史上这里用 `Glass.clear` 求「真通透」，但 clear 的亮度完全
    /// 依赖背景、系统为可读性要额外维持背景采样；首页 3 块玻璃长期挂在深色静态渐变上，
    /// 通透收益接近零、代价却是常驻的离屏合成。改成 regular：玻璃自带底色厚度，
    /// 静态背景下的开销明显更省，观感上「药丸/卡片」也不会再糊成半块深色板。
    static let clearVariant: Bool = false
    /// 菜单卡片的衬底暗度（0 = 不垫，悬浮球 / 药丸保持纯通透，**不受此值影响**）。
    ///
    /// 为什么卡片要单独垫一层：`Glass.clear` 只负责「透」，亮度完全跟着底下的远程画面走。
    /// 小面积的球压在画面上时透出来还像一块玻璃，但主栏 / 二级面板面积一大，
    /// 底下是明亮的浅色画面时整块卡片就跟着发亮，白字压上去就糊了（药丸有衬底感、卡片没有，
    /// 所以同一套玻璃看着两个亮度）。系统玻璃的透明度归系统管、染色 alpha 又只改着色不改厚度，
    /// 想「比系统通透再暗一档」只能在玻璃**底下**垫一层自己颜色的半透明底：玻璃先把这层底磨开，
    /// 于是卡片拿到一块均匀的深色磨砂，文字对比度稳住，同时系统的「透明 / 色调」偏好照旧生效，
    /// 通透的模糊感也还在（垫的是半透明，不是实色）。
    static let cardDim: Double = 0.55
}

/// 球与菜单卡片**共用**的同一段玻璃渲染：同一个变体判断、同一套 `OrbGlass` 参数、
/// 同一套透明度来源（iOS 26 系统 Liquid Glass；老系统 `GlassSurface` 材质兜底）。
/// 以前这三处各写一份，参数漂了就一边闷一边透，现在只有这一份。
struct OrbGlassSurface<S: InsettableShape>: View {
    let shape: S
    /// 染色浓度（球与卡片统一取 `OrbGlass.tint`）
    var tint: Double = OrbGlass.tint
    /// 比系统玻璃再暗一档的浓度（0 = 不加浓）。卡片传 `OrbGlass.cardDim` 让白字压在亮画面上不发糊，
    /// 球保持 0：球面积小，透出来本来就像一块玻璃。
    /// **注意：这个浓度是折算进玻璃自身的 `tint`，不是垫在玻璃下方**（垫层会被系统当成玻璃下的内容层，
    /// 导致 backdrop 缓冲常驻、静态也维持离屏合成）。
    var dim: Double = 0
    /// 染色的基色，默认 `Theme.card`（深色玻璃，压在远程画面上不发亮）。
    /// **传 `nil` 表示不染色**——纯系统 `Glass.regular`，苹果 Dock / 工具栏的标准形态。
    /// 首页三处（状态药丸、粘贴按钮、底部 dock）一律用 `nil`：Dock 的观感来自
    /// 「玻璃之下有可采样的内容层次」，而不是给玻璃刷一层颜色补亮。
    /// 只改染色基色，不额外垫层，也不影响透明度的系统来源。
    var tintColor: Color? = Theme.card
    /// 可交互玻璃：系统会在按压时给出高光与形变反馈（`Glass.interactive()`）。
    /// Dock 里点图标用的是「整块玻璃 + 内容自身响应」，所以只有**整块都可点**的区域传 `true`
    /// （如粘贴胶囊），内部图标按钮不叠第二块玻璃、改用按压缩放。
    var interactive: Bool = false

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
        /// iOS 26 液态玻璃：不手写 opacity，透明度由系统 Liquid Glass 渲染。
        ///
        /// **不在玻璃底下垫实色衬底**。以前 `dim > 0` 时会在 `shape` 里铺一层半透明深色再盖玻璃，
        /// 系统会把垫层认作「玻璃下的内容层」，backdrop 缓冲因此常驻有效——静态画面也在维持离屏合成，
        /// 这是无会话首页发热的主因之一，也偏离苹果「玻璃明暗只能用 tint 表达、不得垫层」的规范。
        /// 现在压暗改为把浓度折进玻璃自身的 tint（见 `glass`），玻璃仍是完整的一块。
        @available(iOS 26.0, *)
        private var liquid: some View {
            Color.clear.glassEffect(glass, in: shape)
        }

        /// 系统玻璃本体：变体 + 染色。`dim`（想比系统再暗一档的浓度）折算进 tint，
        /// 而不是垫在玻璃下方。
        @available(iOS 26.0, *)
        private var glass: Glass {
            var base: Glass = OrbGlass.clearVariant ? .clear : .regular
            if interactive { base = base.interactive() }
            // 不染色 = 纯系统本体，Dock 的标准形态
            guard let tintColor else { return base }
            return base.tint(tintColor.opacity(min(1, tint + dim * 0.55)))
        }
    #endif

    /// 老系统兜底：**只有一层**材质（.ultraThinMaterial 是最薄的一档）+ 一根细描边定边。
    ///
    /// 之前这里转手交给 `GlassSurface`，而它会再叠两层：先垫一层自家深色 tint、又盖一层白色高光渐变，
    /// 底下才是材质 —— 球和菜单卡片放在远程画面上就是「两层磨砂叠着」，卡片面积一大，看着就比球更闷、
    /// 还多出一层说不清的模糊。这里不再叠着色层与高光层，材质之外只留描边（描边是线条，不是模糊层）。
    private var fallback: some View {
        shape
            .fill(.ultraThinMaterial)
            // 衬底从「材质下方」挪到「材质上方」：老系统没有新系统那种 backdrop 常驻，
            // 但两层观感要一致，不出现「高版本深、低版本亮」；衬底在材质之下时系统还会多算一层混合
            .overlay {
                if dim > 0 { shape.fill((tintColor ?? Theme.card).opacity(dim)) }
            }
            .overlay {
                shape.strokeBorder(Color.white.opacity(0.16), lineWidth: 0.8)
            }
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
        OrbGlassSurface(shape: Capsule(), tintColor: nil, interactive: true)
    }
}

/// 液态玻璃面板：新系统走系统 Liquid Glass，老系统用材质 + 高光描边兜底，两边观感一致
struct GlassSurface<S: InsettableShape>: View {
    let shape: S
    var tint: Color?
    var line: CGFloat = 1

    init(_ shape: S, tint: Color? = nil, line: CGFloat = 1) {
        self.shape = shape
        self.tint = tint
        self.line = line
    }

    var body: some View {
        #if compiler(>=6.2)
            if #available(iOS 26.0, *) {
                Color.clear.glassEffect(tint.map { Glass.regular.tint($0) } ?? .regular, in: shape)
            } else {
                fallback
            }
        #else
            fallback
        #endif
    }

    private var fallback: some View {
        shape
            .fill(.ultraThinMaterial)
            .overlay {
                // 带了 tint 就先垫一层自家颜色：卡片在深色背景上别被材质冲淡
                if let tint { shape.fill(tint) }
            }
            .overlay {
                shape.fill(LinearGradient(colors: [Color.white.opacity(0.13), Color.white.opacity(0.02)],
                                          startPoint: .top, endPoint: .bottom))
            }
            .overlay {
                shape.strokeBorder(LinearGradient(colors: [Color.white.opacity(0.30), Color.white.opacity(0.07)],
                                                  startPoint: .topLeading, endPoint: .bottomTrailing), lineWidth: line)
            }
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

/// 整页玻璃背板：sheet 透明后，底下的远程画面透上来形成玻璃
struct GlassBackdrop: View {
    var body: some View {
        ZStack {
            Rectangle().fill(.ultraThinMaterial)
            // 压一层深色，玻璃透亮但字还看得清
            Rectangle().fill(Color.black.opacity(0.22))
            LinearGradient(colors: [Color.white.opacity(0.06), Color.clear, Color.black.opacity(0.22)],
                           startPoint: .top, endPoint: .bottom)
        }
    }
}

/// 圆角卡片
///
/// 只开了颜色口子（`fill` / `line`）：首页传和设备行同一套的 `Home.cardFill`（白光渐变叠在 #1C1C1C 上）+ 细描边，
/// 其它页面不传就还是原来的液态玻璃 + `Theme.stroke`，排版/圆角/内边距一处没动。
struct Card<Content: View>: View {
    var padding: CGFloat = 16
    /// 卡面填充：传 `Home.cardFill` 这类渐变也行（设备行同款），不传走液态玻璃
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

/// 渐变的主按钮
struct PrimaryButtonStyle: ButtonStyle {
    var enabled = true
    var fill: LinearGradient = Theme.gradient
    var text: Color = .white
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.headline)
            .foregroundStyle(text)
            .frame(maxWidth: .infinity, minHeight: 52)
            .background(fill.opacity(enabled ? 1 : 0.35), in: RoundedRectangle(cornerRadius: 16, style: .continuous))
            .scaleEffect(configuration.isPressed ? 0.98 : 1)
            .opacity(configuration.isPressed ? 0.9 : 1)
            .animation(.spring(duration: 0.2), value: configuration.isPressed)
    }
}

struct SecondaryButtonStyle: ButtonStyle {
    var tint: Color = Theme.text
    var fill: Color = Theme.cardHi
    var line: Color = Theme.stroke
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(tint)
            .padding(.horizontal, 14)
            .frame(minHeight: 40)
            .background(fill, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(line))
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
        .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).stroke(Color.white.opacity(0.1)))
        .shadow(color: .black.opacity(0.35), radius: 16, y: 6)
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
