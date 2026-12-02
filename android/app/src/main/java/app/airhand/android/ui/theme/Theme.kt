package app.airhand.android.ui.theme

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp

/** 品牌色：与桌面控制台和图标一致 */
object Brand {
    val c1 = Color(0xFF7B5CFF)
    val c2 = Color(0xFF4C7DFF)
    val c3 = Color(0xFF12D3EE)
    val accent = Color(0xFF5B7CFF)
    val good = Color(0xFF35D49A)
    val warn = Color(0xFFF5B84A)
    val bad = Color(0xFFFF5D6C)
    val gradient = Brush.linearGradient(listOf(c1, c2, c3))
}

/**
 * 首页（远程）跟桌面端控制台（`client/src/components/ConnectView.tsx` + `styles.css` 的 `.newtab` /
 * `.nt-card` / `.code-box` / `.primary-btn` / `.device-item`）一致的中性配色：
 * 深蓝灰底、实色卡片 + 1px 细描边、配色收敛为中性灰白（品牌紫青只留在应用标志上）、中性白金属主按钮。
 */
object Home {
    /** 定稿截图取的纯色底 #1C1C1C（不带渐变、不带光晕，三端统一）。全 App 唯一的地色 */
    val bg = Color(0xFF1C1C1C)
    /** 卡片实底：中性灰，比 bg 亮一档（原来是偏蓝的 #252A36，和首页底色摆在一起是两块色板） */
    val card = Color(0xFF232323)
    /** 弹层实底：再亮一档，盖在卡片上也分得出层次 */
    val pop = Color(0xFF262626)
    /** .hero-icon 的灰白光渐变（原来是灰蓝 #2C3140→#202431） */
    val heroTop = Color(0xFF2E2E2E)
    val heroBottom = Color(0xFF202020)
    val text = Color(0xFFF1F0ED)
    val text2 = Color(0xFFA2A19C)
    val text3 = Color(0xFF6B6A65)
    /** 细描边：rgba(255,255,255,0.07) / 0.11 / 0.18 */
    val edge = Color(0x12FFFFFF)
    val edge2 = Color(0x1CFFFFFF)
    val edge3 = Color(0x2EFFFFFF)
    /** 浅玻璃：--glass-2 / --glass-3 */
    val soft = Color(0x0DFFFFFF)
    val softer = Color(0x08FFFFFF)
    /** 输入槽 --well */
    val well = Color(0x6B000000)
    /** 唯一保留的彩色：沙色描边 --accent，以及状态色 */
    val accent = Color(0xFFCBB896)
    val good = Color(0xFF4FB98A)
    val warn = Color(0xFFE0A94A)
    val bad = Color(0xFFF26574)
    val errorText = Color(0xFFFFA3AC)
    /** 主按钮的中性白金属（--brand-1 → --brand-2）与按钮上的深色文字 */
    val brand1 = Color(0xFFFAF9F6)
    val brand2 = Color(0xFFDEDCD6)
    val brandText = Color(0xFF0B0B0C)
    /** .hero-icon 的灰蓝渐变 */
    val heroBrush = Brush.linearGradient(listOf(heroTop, heroBottom))
    val brandBrush = Brush.linearGradient(listOf(brand1, brand2))
    /** .device-item / .nt-card 的浅玻璃底：左上到右下的白光（5.5% → 2% 叠在 bg 上） */
    val itemBrush = Brush.linearGradient(listOf(Color(0x0EFFFFFF), Color(0x05FFFFFF)))
    /** 卡片统一用这一套底面（登录卡、控制码卡、设备行、进行中会话卡都是它） */
    val cardBrush = itemBrush
    /** 顶部那道极淡的中性白光（桌面端 .newtab 的径向光，这里用纵向渐近似） */
    val topGlow = Brush.verticalGradient(listOf(Color(0x0BFFFFFF), Color(0x00FFFFFF)))

    // ── 品牌三色：#7B5CFF → #4C7DFF → #12D3EE，与 iOS / 桌面端共用同一道渐变 ──
    val brandPurple = Color(0xFF7B5CFF)
    val brandBlue = Color(0xFF4C7DFF)
    val brandCyan = Color(0xFF12D3EE)
    /** 控制码焦点格的描边（左上紫 → 右下青） */
    val focusLine = Brush.linearGradient(listOf(brandPurple, brandBlue, brandCyan))
    /** 焦点格的淡渐变底（叠在 well 上，框亮但字仍压得住） */
    val focusWell = Brush.linearGradient(
        listOf(brandPurple.copy(alpha = 0.30f), brandBlue.copy(alpha = 0.16f), brandCyan.copy(alpha = 0.10f)),
    )

    // ── 设备缩略图的「屏幕上那张壁纸」：每个系统挑最眼熟的一张 ──
    /** macOS：紫罗兰 → 品红 */
    val wallpaperMac = Brush.linearGradient(listOf(Color(0xFF2B1D5E), Color(0xFF6C4BD8), Color(0xFFC387FF)))
    /** Windows 11：深蓝底 + 中央蓝色 bloom */
    val wallpaperWindows = Brush.linearGradient(listOf(Color(0xFF0A2148), Color(0xFF1467D8), Color(0xFF51B4FF)))
    /** Linux（Ubuntu）：茄紫 → 橙 */
    val wallpaperLinux = Brush.linearGradient(listOf(Color(0xFF2A0A16), Color(0xFFA6361F), Color(0xFFF0863A)))
    /** iOS：紫 → 蓝青 */
    val wallpaperIOS = Brush.linearGradient(listOf(Color(0xFF2A1B5C), Color(0xFF8B5CF6), Color(0xFF5AC8FA)))
    /** Android：Material You 的青绿 */
    val wallpaperAndroid = Brush.linearGradient(listOf(Color(0xFF0E2A2A), Color(0xFF2C8C7A), Color(0xFFA7E8C8)))
    /** 系统不明：中性灰蓝，不假装是某个系统 */
    val wallpaperGeneric = Brush.linearGradient(listOf(Color(0xFF2C3140), Color(0xFF555F75)))
    /** 机身中框（手机 / 笔记本盖 / 显示器盖） */
    val bezelPhoneIOS = Color(0xFF101218)
    val bezelPhoneAndroid = Color(0xFF14161C)
    val bezelLaptop = Color(0xFF191C23)
    val bezelMonitor = Color(0xFF16191F)
    val laptopBase = Brush.verticalGradient(listOf(Color(0xFF515A6B), Color(0xFF2B303B)))
}

/* 深色配色：整套面全部收成中性灰（同一套 #1C1C1C 底 + 白光/明暗分层）。
 * 原来这一串是 #0B0D14 / #151925 / #1B1F2D / #232838 的偏蓝色板，
 * 菜单、对话框、二级页各自发蓝，和首页对不上。文字色也从冷白换成暖白。 */
private val Dark = darkColorScheme(
    primary = Brand.accent,
    onPrimary = Color(0xFF0B0B0C),
    primaryContainer = Color(0xFF2A2A2A),
    onPrimaryContainer = Color(0xFFF1F0ED),
    secondary = Brand.c3,
    onSecondary = Color(0xFF231A05),
    secondaryContainer = Color(0xFF2E2A22),
    onSecondaryContainer = Color(0xFFE8DCC4),
    background = Color(0xFF1C1C1C),
    onBackground = Color(0xFFF1F0ED),
    surface = Color(0xFF1C1C1C),
    onSurface = Color(0xFFF1F0ED),
    surfaceVariant = Color(0xFF232323),
    onSurfaceVariant = Color(0xFFA2A19C),
    surfaceContainerLowest = Color(0xFF141414),
    surfaceContainerLow = Color(0xFF1C1C1C),
    surfaceContainer = Color(0xFF202020),
    surfaceContainerHigh = Color(0xFF262626),
    surfaceContainerHighest = Color(0xFF2C2C2C),
    outline = Color(0xFF3A3A3A),
    outlineVariant = Color(0xFF262626),
    error = Brand.bad,
    onError = Color.White,
    errorContainer = Color(0xFF4A1A22),
    onErrorContainer = Color(0xFFFFDADC),
)

private val Light = lightColorScheme(
    primary = Color(0xFF4256E0),
    onPrimary = Color.White,
    primaryContainer = Color(0xFFDEE1FF),
    onPrimaryContainer = Color(0xFF00105B),
    secondary = Color(0xFF00838F),
    secondaryContainer = Color(0xFFCCF2F7),
    onSecondaryContainer = Color(0xFF002024),
    background = Color(0xFFF7F8FC),
    onBackground = Color(0xFF151824),
    surface = Color(0xFFF7F8FC),
    onSurface = Color(0xFF151824),
    surfaceVariant = Color(0xFFE3E5F0),
    onSurfaceVariant = Color(0xFF4A5063),
    surfaceContainerLowest = Color.White,
    surfaceContainerLow = Color(0xFFF1F2F8),
    surfaceContainer = Color(0xFFEBEDF5),
    surfaceContainerHigh = Color(0xFFE5E7F0),
    surfaceContainerHighest = Color(0xFFDFE1EB),
    outline = Color(0xFF7A8095),
    outlineVariant = Color(0xFFCACEDC),
    error = Color(0xFFD32F45),
)

val Mono = FontFamily.Monospace

@Composable
fun AirhandTheme(dark: Boolean = isSystemInDarkTheme(), content: @Composable () -> Unit) {
    val base = Typography()
    MaterialTheme(
        colorScheme = if (dark) Dark else Light,
        typography = base.copy(
            headlineMedium = base.headlineMedium.copy(fontWeight = FontWeight.SemiBold),
            titleLarge = base.titleLarge.copy(fontWeight = FontWeight.SemiBold),
        ),
        content = content,
    )
}

/**
 * 首页（远程）专用的配色覆盖：把 M3 的 colorScheme 换成桌面端控制台那一套（底色 #1C1C1C、
 * 卡片 #232323、三级文字、沙色强调、中性白主按钮），排版与控件形态一律不动。
 * 全 App 统一这一套中性灰，不再有偏蓝的独立色板。
 *
 * 只在「远程」页包一层，其它页面的配色保持原样。
 */
@Composable
fun HomePalette(content: @Composable () -> Unit) {
    val base = MaterialTheme.colorScheme
    MaterialTheme(
        colorScheme = base.copy(
            primary = Home.accent,
            onPrimary = Home.brandText,
            primaryContainer = Home.card,
            onPrimaryContainer = Home.text,
            background = Home.bg,
            onBackground = Home.text,
            surface = Home.bg,
            onSurface = Home.text,
            surfaceVariant = Home.card,
            onSurfaceVariant = Home.text2,
            surfaceContainerLowest = Home.bg,
            surfaceContainerLow = Home.card,
            surfaceContainer = Home.card,
            // 菜单 / 对话框 / 二级面板再亮一档：同一套灰，靠明暗分层，不用另一块色板
            surfaceContainerHigh = Home.pop,
            surfaceContainerHighest = Home.well,
            outline = Home.edge2,
            outlineVariant = Home.edge,
            error = Home.bad,
            onError = Home.brandText,
            errorContainer = Home.bad.copy(alpha = 0.09f),
            onErrorContainer = Home.errorText,
        ),
        content = content,
    )
}

/** 大号的控制码数字 */
val CodeStyle = TextStyle(fontFamily = Mono, fontWeight = FontWeight.SemiBold, fontSize = 40.sp, letterSpacing = 2.sp)
