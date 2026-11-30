import SwiftUI

/// 配色和图标的渐变一致（#7B5CFF → #4C7DFF → #12D3EE），深色界面，和 Android 版一样
enum Theme {
    static let c1 = Color(hex: 0x7B5CFF)
    static let c2 = Color(hex: 0x4C7DFF)
    static let c3 = Color(hex: 0x12D3EE)
    static let accent = Color(hex: 0x5B7CFF)
    static let good = Color(hex: 0x35D49A)
    static let warn = Color(hex: 0xF5B84A)
    static let bad = Color(hex: 0xFF5D6C)
    static let bg = Color(hex: 0x0B0D14)
    /// 首页底色：和桌面端 styles.css 的 --bg 一致（#171b26，深蓝灰）
    static let homeBg = Color(hex: 0x171B26)
    static let card = Color(hex: 0x151925)
    static let cardHi = Color(hex: 0x1D2231)
    static let stroke = Color.white.opacity(0.07)
    static let text = Color(hex: 0xE9ECF5)
    static let sub = Color(hex: 0xA9B0C3)
    static let faint = Color(hex: 0x6B7389)

    static let gradient = LinearGradient(colors: [c1, c2, c3], startPoint: .topLeading, endPoint: .bottomTrailing)
    static let softGradient = LinearGradient(colors: [c1.opacity(0.28), c2.opacity(0.18), c3.opacity(0.10)], startPoint: .topLeading, endPoint: .bottomTrailing)
}

extension Color {
    init(hex: UInt32, alpha: Double = 1) {
        self.init(.sRGB, red: Double((hex >> 16) & 0xff) / 255, green: Double((hex >> 8) & 0xff) / 255,
                  blue: Double(hex & 0xff) / 255, opacity: alpha)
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
    /// iOS 26 用 `Glass.clear` 薄变体：球 / 胶囊要的是「真通透」，底下的远程画面必须透得出来。
    /// `Glass.regular` 是厚玻璃（自带更重的模糊与底色），大面积用在药丸和卡片上永远是一块闷板，
    /// 靠改染色 alpha 是调不动的（alpha 只影响着色浓淡，不改系统玻璃厚度）。
    static let clearVariant: Bool = true

    /// 卡片玻璃**只铺在轮廓这一圈的宽度**（pt）。0 = 整面铺（球与首页卡片走这条，行为不变）。
    ///
    /// 为什么菜单卡片必须换成「只铺一圈」：球的通透不是参数调出来的，是**几何**给的。
    /// 球直径 46pt，沿轮廓的折射带（Liquid Glass 里真正透光的那部分）几乎吃满整个面，
    /// 整颗球基本就是一条「玻璃边」；同一段玻璃（同一个 `.clear` 变体、同一个 `tint = 0.12`）
    /// 整面铺到 212×300 的卡片上时，边缘只剩周长那么一圈，剩下全是磨砂主体，
    /// 而系统会按**面积**给材质加厚度 —— 所以卡片的每一层参数都和球一样，观感却永远比球闷一层。
    /// 这也正是前面几轮改 tint（0.5→0.3→0.24→0.12）、改变体（regular→clear）、
    /// 改老系统 fallback 叠层都无效的原因：差异不在这些参数上，在「玻璃元素有多大」上。
    /// 把玻璃收回轮廓这一圈，卡片就回到与球同一档薄厚；中间保持通透、不再铺任何材质。
    /// 想往回收一点（玻璃带更宽、更接近整面）就把这个值调大。
    static let cardEdge: CGFloat = 24
}

/// 球与菜单卡片**共用**的同一段玻璃渲染：同一个变体判断、同一套 `OrbGlass` 参数、
/// 同一套透明度来源（iOS 26 系统 Liquid Glass；老系统 `GlassSurface` 材质兜底）。
/// 以前这三处各写一份，参数漂了就一边闷一边透，现在只有这一份。
struct OrbGlassSurface<S: InsettableShape>: View {
    let shape: S
    /// 染色浓度（球与卡片统一取 `OrbGlass.tint`）
    var tint: Double = OrbGlass.tint
    /// > 0：玻璃只生成在轮廓这一圈里（宽度 pt），中间不铺任何材质。
    /// 只给大面积卡片用（`OrbGlass.cardEdge`）；球与首页卡片取默认 0，走的还是「整面一层玻璃」，行为不变。
    var edge: CGFloat = 0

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
        /// iOS 26 液态玻璃：不手写 opacity，透明度由系统 Liquid Glass 渲染
        @available(iOS 26.0, *)
        @ViewBuilder
        private var liquid: some View {
            let glass: Glass = OrbGlass.clearVariant
                ? Glass.clear.tint(Theme.card.opacity(tint))
                : Glass.regular.tint(Theme.card.opacity(tint))
            if edge > 0 {
                // 卡片：同一个 `Glass`、同一档染色，只把生成区域收成轮廓那一圈
                Color.clear.glassEffect(glass, in: OrbGlassRing(base: shape, width: edge))
            } else {
                Color.clear.glassEffect(glass, in: shape)
            }
        }
    #endif

    /// 老系统兜底：**只有一层**材质（.ultraThinMaterial 是最薄的一档）+ 一根细描边定边。
    ///
    /// 之前这里转手交给 `GlassSurface`，而它会再叠两层：先垫一层自家深色 tint、又盖一层白色高光渐变，
    /// 底下才是材质 —— 球和菜单卡片放在远程画面上就是「两层磨砂叠着」，卡片面积一大，看着就比球更闷、
    /// 还多出一层说不清的模糊。这里不再叠着色层与高光层，材质之外只留描边（描边是线条，不是模糊层）。
    @ViewBuilder
    private var fallback: some View {
        if edge > 0 {
            // 卡片：材质同样只铺在轮廓这一圈，中间通透
            shape
                .strokeBorder(.ultraThinMaterial, lineWidth: edge)
                .overlay {
                    shape.strokeBorder(Color.white.opacity(0.16), lineWidth: 0.8)
                }
        } else {
            shape
                .fill(.ultraThinMaterial)
                .overlay {
                    shape.strokeBorder(Color.white.opacity(0.16), lineWidth: 0.8)
                }
        }
    }
}

/// 只沿轮廓一圈生成玻璃的形状：路径 = 原形状按 `width` 描边后的环。
/// 交给 `glassEffect(_:in:)` 之后，玻璃就只落在这一圈里，中间不铺任何东西。
/// 目的见 `OrbGlass.cardEdge`：让大卡片的玻璃元素回到和球同量级的「薄边」，而不是一整块磨砂面。
struct OrbGlassRing<S: InsettableShape>: Shape {
    let base: S
    let width: CGFloat

    func path(in rect: CGRect) -> Path {
        // 先内缩半个带宽，描边才是「贴着轮廓内沿」的一整圈（不会有一半画到卡片外面去）
        let inset = rect.insetBy(dx: width / 2, dy: width / 2)
        guard inset.width > 0, inset.height > 0, width > 0 else { return Path() }
        return base.path(in: inset).strokedPath(StrokeStyle(lineWidth: width))
    }
}

/// 悬浮球底：直接复用共享玻璃，球不再自己画深色实底 + 白色描边 + 0.9 半透明
///
/// 形状取 `Capsule` 而不是 `Circle`：宽高相等时胶囊画出来就是一个正圆（圆态观感不变），
/// 球延展成药丸（宽 > 高）时同一份玻璃、同一档染色自然变成两端半圆的长条，
/// 不用为药丸再写第二套渲染，也不会有两套参数漂掉的问题。
struct OrbBallSurface: View {
    var body: some View {
        OrbGlassSurface(shape: Capsule())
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
/// 只开了颜色口子（`fill` / `line`）：首页按桌面端的色板传实色 #252a36 + 细描边，
/// 其它页面不传就还是原来的液态玻璃 + `Theme.stroke`，排版/圆角/内边距一处没动。
struct Card<Content: View>: View {
    var padding: CGFloat = 16
    var fill: Color?
    var line: Color = Theme.stroke
    @ViewBuilder var content: Content

    var body: some View {
        content
            .padding(padding)
            .frame(maxWidth: .infinity, alignment: .leading)
            // iOS 26 上卡片也是液态玻璃（底下的画面/渐变透上来），老系统回退成深色卡片 + 材质
            .background {
                if let fill {
                    RoundedRectangle(cornerRadius: 20, style: .continuous).fill(fill)
                } else {
                    GlassSurface(RoundedRectangle(cornerRadius: 20, style: .continuous), tint: Theme.card.opacity(0.55))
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
                GlassSurface(Capsule(), tint: Theme.card.opacity(0.6))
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
    // 底色：linear-gradient(180deg, #1c2233, #171b26 70%) + 中上部一道灰蓝光晕
    static let bgTop = Color(hex: 0x1C2233)
    static let bg = Color(hex: 0x171B26)
    static let glow = Color(hex: 0x7A92C0)

    // 卡片：实色 #252a36 + 1px rgba(255,255,255,0.06) + 顶部 1px 高光 + 一层外投影
    static let card = Color(hex: 0x252A36)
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

    // 唯一的彩色：沙色强调（--accent）加三个状态色
    static let accent = Color(hex: 0xCBB896)
    static let good = Color(hex: 0x4FB98A)
    static let warn = Color(hex: 0xE0A94A)
    static let bad = Color(hex: 0xF26574)
    static let errorText = Color(hex: 0xFFA3AC)

    // 主按钮：中性白金属渐变（--brand）+ 黑字
    static let brandTop = Color(hex: 0xFAF9F6)
    static let brandBottom = Color(hex: 0xDEDCD6)
    static let brand = LinearGradient(colors: [brandTop, brandBottom], startPoint: .top, endPoint: .bottom)
    static let brandText = Color(hex: 0x0B0B0C)

    // 设备行：linear-gradient(160deg, white .055, white .02)
    static let item = LinearGradient(colors: [Color.white.opacity(0.055), Color.white.opacity(0.02)],
                                     startPoint: .topLeading, endPoint: .bottomTrailing)
    // 图标底座（.avatar：rgba(0,0,0,0.28)）/ 头图（.hero-icon 的灰蓝竖向渐变）
    static let avatarFill = Color.black.opacity(0.28)
    static let hero = LinearGradient(colors: [Color(hex: 0x2C3140), Color(hex: 0x202431)], startPoint: .top, endPoint: .bottom)
}
