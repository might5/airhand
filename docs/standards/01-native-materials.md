---
AIGC:
    Label: "1"
    ContentProducer: 001191440300708461136T1XGW3
    ProduceID: 880d70e56623ae1044320de3ce7fefcd_45234484f5f811f195f5525400f8a581
    ReservedCode1: uc+ptcMCxUu592Hoyr3dF0hjoO4tOjD70RGBM3zhOrVUlB7mIUXYGrJbSzQyVfd962Bm639RMXPyUFWcc6v22UmJU5TjjWfOxWYYsy/CGGYk08ufkcqCpbeo63Kdtk4jrj7mhPWKhVluuaLb/IYKzGyN45bEMisJVy6O05gk8sAOgI/BtzKBK6sDgpM=
    ContentPropagator: 001191440300708461136T1XGW3
    PropagateID: 880d70e56623ae1044320de3ce7fefcd_45234484f5f811f195f5525400f8a581
    ReservedCode2: uc+ptcMCxUu592Hoyr3dF0hjoO4tOjD70RGBM3zhOrVUlB7mIUXYGrJbSzQyVfd962Bm639RMXPyUFWcc6v22UmJU5TjjWfOxWYYsy/CGGYk08ufkcqCpbeo63Kdtk4jrj7mhPWKhVluuaLb/IYKzGyN45bEMisJVy6O05gk8sAOgI/BtzKBK6sDgpM=
---

# Airhand 原生材质与界面准则（Apple / Microsoft / Android）

> 配套守则：`AGENTS.md` 第二、三条。本文件给出可核查的条款与出处，`AGENTS.md` 只写结论。
> 适用层：`client/src`（Tauri webview）、`client/src-tauri`（macOS 原生层）、`ios/`、`android/`、`web/`。
> 最后核对：2026-12-12。

---

## 0. 一句话原则

**材质由操作系统渲染，Airhand 只负责申请，不负责绘制。**
凡是"看起来像玻璃"的效果，若不是系统视图/系统 API 产生的，就是假玻璃，禁止进入功能层。

---

## 1. 通用铁律（G）

| ID | 条款 | 判定 |
|---|---|---|
| **G-01** | 功能层（工具栏、侧边栏、悬浮控件、弹层）的材质**必须**来自系统原生 API | code review 逐控件确认 API 调用 |
| **G-02** | 禁止用"半透明背景 + 模糊 + 内高光 + 亮边"这一组 CSS 手段组合模拟玻璃 | 见 §5 检查规则 |
| **G-03** | 同一窗口内系统材质**只申请一次**，不得层层叠加 | MS Mica「Don't apply backdrop material more than once」 |
| **G-04** | 系统材质必须响应无障碍与省电降级（降低透明度 / 提高对比度 / 省电模式 / 高对比主题），降级后呈现纯色 | Apple HIG、MS Mica/Acrylic 均有明文 |
| **G-05** | 系统材质之上的文字使用系统 vibrant / 语义色，不自选"看起来能看见"的颜色 | Apple HIG「use vibrant colors on top of materials」 |
| **G-06** | 内容层（大块背景、列表区、正文卡片）不用材质，用不透明或低透明度纯色分层 | Apple HIG「Don't use Liquid Glass in the content layer」 |
| **G-07** | 用户关掉系统透明效果时，界面**不得变糊、变透明或丢对比**，必须回退到不透明 | 三平台一致 |
| **G-08** | 术语纪律：非系统材质不得在代码、注释、UI 文案里称为 "glass / 玻璃 / 液态玻璃" | 全局搜关键字 |

---

## 2. Apple（macOS / iOS）

出处：
- Materials — https://developer.apple.com/design/human-interface-guidelines/materials
- Adopting Liquid Glass — https://developer.apple.com/documentation/technologyoverviews/adopting-liquid-glass

### 2.1 层级规则

| ID | 条款 | 原文要点 |
|---|---|---|
| **A-01** | Liquid Glass 只属于**功能层**（tab bar、sidebar、toolbar 等浮动于内容之上的控件） | "Liquid Glass forms a distinct functional layer for controls and navigation elements" |
| **A-02** | **内容层禁用 Liquid Glass**，内容层用标准材质（standard materials） | "Don't use Liquid Glass in the content layer." |
| **A-03** | 自定义控件上的玻璃效果要克制，只给最重要的功能元素 | "Use Liquid Glass effects sparingly." |
| **A-04** | `clear` 变体只用于悬浮在照片/视频等视觉丰富背景之上的组件 | "Only use clear Liquid Glass for components that appear over visually rich backgrounds." |
| **A-05** | 用 `clear` 且底层偏亮时，需加 35% 不透明度暗层保证对比 | HIG 明文 35% |
| **A-06** | 优先删掉控件与导览元素上的自定义背景，让系统决定背景外观（尤其 split view / tab bar / toolbar） | "Reduce your use of custom backgrounds in controls and navigation elements." |
| **A-07** | sheet / popover 的内容视图里**不得**再塞一个 visual effect view | "remove those custom background views" |

### 2.2 必须使用的 API

| 平台 | 正确做法 | 禁止 |
|---|---|---|
| iOS / iPadOS 26+ | SwiftUI `Color.clear.glassEffect(.regular, in: shape)` + `.glassEffectID(_:in:)`；UIKit `UIGlassEffect` + `UIVisualEffectView` | 自绘渐变/模糊层冒充 |
| iOS / iPadOS（内容层） | `UIBlurEffect(style: .systemChromeMaterialDark)` 等系统材质；SwiftUI `.background(.regularMaterial)` | 自定义 RGBA 叠层 |
| macOS 26+ | `NSGlassEffectView`（拿不到时退回 `NSVisualEffectView`） | 同上 |
| macOS | `NSVisualEffectView`，用语义化 `.material`（`.hudWindow`、`.sidebar`、`.popover`…）与 `.blendingMode`（`behindWindow` / `withinWindow`） | 按"看着像的颜色"挑材质（HIG 明确反对） |

### 2.3 Airhand 落点（现状，2026-12-12 实测）

| 文件 | 状态 |
|---|---|
| `ios/Airhand/UI/Theme.swift` | ✅ 已按 A-01/A-03 实现：注释即写明"只用系统 API 生成玻璃，变体一律 `Glass.regular`" |
| `ios/Airhand/Session/SessionController.swift` | ✅ 使用 `UIVisualEffectView(effect: UIBlurEffect(style: .systemChromeMaterialDark))` |
| `client/src-tauri/src/glass.rs` | ✅ 悬浮球走 `NSGlassEffectView`（macOS 26+），退回 `NSVisualEffectView(.hudWindow, withinWindow)`；注释已写明"不能用网页手段仿制" |
| `client/src/styles.css` | ✅ 无 `backdrop-filter` 实绘，仅 `prefers-reduced-transparency` 下置 `none`（2 处，均为降级） |
| 交互基准 | 触控目标 ≥ 44×44pt（iOS）；窗口装饰沿用系统红绿灯，不自绘窗口按钮；滚动边缘效果交给系统，不自绘 |

---

## 3. Microsoft（Windows）

出处：
- Mica — https://learn.microsoft.com/windows/apps/design/style/mica
- Acrylic — https://learn.microsoft.com/windows/apps/design/style/acrylic
- 系统背景材质 — https://learn.microsoft.com/windows/apps/develop/ui/system-backdrops
- `DWM_SYSTEMBACKDROP_TYPE` — https://learn.microsoft.com/windows/win32/api/dwmapi/ne-dwmapi-dwm_systembackdrop_type
- Fluent 2 Material — https://fluent2.microsoft.design/material

| ID | 条款 | 原文要点 |
|---|---|---|
| **W-01** | 窗口底层用 Mica / Mica Alt，且**只应用一次** | "Don't apply backdrop material more than once in an application." |
| **W-02** | 不得把背景材质应用到某个 UI 元素上（元素本身不会出现材质） | "Don't apply backdrop material to a UI element." |
| **W-03** | 要让材质透出，中间所有层必须设 `transparent` | "Do set the background to transparent for all layers…" |
| **W-04** | 内容层用 `LayerFillColorDefaultBrush` 低透明度纯色，不另叠材质 | Mica 分层规范 |
| **W-05** | 标题栏应能看见材质：扩展进非客户区 + 透明自定义标题栏 | Mica 标题栏规范 |
| **W-06** | Acrylic 只用于瞬时表面（菜单、flyout、非模态弹层），**不用于大面积背景** | "Don't put desktop acrylic on large background surfaces" |
| **W-07** | 禁止把两块 Acrylic 并排贴边（会出现可见接缝） | "Don't place multiple acrylic panes next to each other" |
| **W-08** | Acrylic 表面之上不放强调色文字，不生造 hyperlink 覆盖其上的配色 | "Don't place accent-colored text over acrylic surfaces" |
| **W-09** | 必须接受系统回退：关闭透明效果、省电模式、低端硬件、窗口失焦、系统版本过低时呈现纯色 | `SolidBackgroundFillColorBase(Alt)` |
| **W-10** | 高对比模式下必须回退到用户主题背景色 | Mica/Acrylic 均声明 |
| **W-11** | 优先用 `Window.SystemBackdrop` / `SystemBackdropElement`；Win32 用 `DwmSetWindowAttribute` + `DWMWA_SYSTEMBACKDROP_TYPE`（`DWMSBT_MAINWINDOW` / `DWMSBT_TRANSIENTWINDOW` / `DWMSBT_TABBEDWINDOW`） | 官方推荐路径 |
| **W-12** | Acrylic 的 GPU 开销是已知代价，禁止为"更玻璃"而扩大其面积 | "Rendering acrylic surfaces is GPU-intensive" |

### 3.1 Airhand 落点（现状，2026-12-12）

| 条款 | 落点 |
|---|---|
| W-01 只应用一次 | ✅ `client/src-tauri/src/lib.rs` 建窗后只对主窗口调一次 `set_effects`，材质取 `Effect::Mica` 单一值，不叠 Acrylic |
| W-02 不应用到单个元素 | ✅ 网页层零 `backdrop-filter` 实绘（NM-02 = 0），标题栏、浮条一律纯色或原生 glass（macOS 侧） |
| W-03 中间层透明 | ✅ 窗口 `.transparent(true)`，`styles.css` 的 `html.os-win` 段把 `html` / `body` / `.app` 底板置 `transparent` |
| W-04 内容层低透明度纯色 | ⚠️ 内容区（`.main`）铺的是 `--bg` **实色**，不是 `LayerFillColorDefaultBrush`：远程画面旁边留半透明底会把桌面壁纸透进内容里，可读性优先。差异已记录，非疏漏 |
| W-05 标题栏可见材质 | ✅ 无边框窗口，标题栏（`--titlebar-h` 那一条）不铺底色，材质从窗口层透出；窗口按钮仍由界面自绘（要跨平台一致） |
| W-06 / W-07 / W-12 Acrylic 边界 | — 不使用 Acrylic：弹层是网页自绘纯色，既没有大面积 Acrylic，也没有并排接缝与 GPU 开销 |
| W-08 强调色压在 Acrylic 上 | — 无 Acrylic 表面，条款不适用 |
| W-09 系统回退纯色 | ✅ 系统关掉「透明效果」或 Win10 上 DWM 不返回材质时自动是纯色；界面侧 `prefers-reduced-transparency: reduce` 同步退回 `--bg` |
| W-10 高对比回退 | ✅ `forced-colors: active` 分支把底板与内容区一并置 `--bg` |
| W-11 官方 API | ✅ `set_effects(EffectsBuilder::new().effect(Effect::Mica).build())`，Tauri 2 在 Windows 上翻成 `DwmSetWindowAttribute` + `DWMWA_SYSTEMBACKDROP_TYPE` |

⚠️ **未验证**：本机与 CI 都跑不到 Windows，以上是代码与 API 层面（Windows target 下 `cargo check` 通过）的落实，WebView2 透明链路的实际观感（白底穿透、圆角溢出）需在真机回归一次。

---

## 4. Android（Material 3）

出处：
- Elevation — https://m3.material.io/styles/elevation/overview
- Tone-based surfaces — https://material.io/blog/tone-based-surface-color-m3
- Color roles — https://m3.material.io/styles/color/roles

| ID | 条款 | 要点 |
|---|---|---|
| **D-01** | M3 用**色调表面**（surface container lowest/low/default/high/highest）表达层级，不用模糊 | tone-based surfaces 取代旧的 opacity 叠层 |
| **D-02** | 层级变化走 `tonalElevation` / `shadowElevation`，不引入 blur | M3 elevation 规范 |
| **D-03** | 不引入玻璃/毛玻璃材质：M3 没有该材质，任何 `RenderEffect` 模糊都属于自造。**例外**：换屏/转屏过场的过渡态整屏模糊属交互反馈而非材质，允许（见 `AGENTS.md` 2.2-8，须动画结束即复原、API 31 以下压暗兜底、不得用于静止功能层） | 本项目结论，理由：无官方条款支撑，且与 tonal 体系冲突 |
| **D-04** | 强调色只用于语义角色（primary/container/on-*），不拿来做"透镜光" | color roles |
| **D-05** | 弹层用 `surfaceContainerHigh/Highest` + scrim，不用半透明模糊 | M3 弹层层级 |
| **D-06** | 触控目标 ≥ 48×48dp；edge-to-edge 必须消费系统栏 inset | Material 触控与 edge-to-edge 基线 |

---

## 5. Tauri webview / 浏览器 Web 端

技术前提：webview 是单层合成，CSS 拿不到系统材质，`backdrop-filter` 只能模糊**网页自身**内容，模糊不到窗口后面的桌面或其他 App。所以 Web 端的"玻璃"必然是假玻璃。

| ID | 条款 |
|---|---|
| **WEB-01** | 功能层需要真实材质时，**由原生视图承担**（macOS：`client/src-tauri/src/glass.rs` 模式），网页只负责算位置与交互 |
| **WEB-02** | 禁止 `backdrop-filter: blur(...)` + `rgba(255,255,255,0.0x)` + `inset 0 1px 0 rgba(255,255,255,...)` + 亮边 的玻璃组合 |
| **WEB-03** | 允许的唯一 `backdrop-filter` 用法：无障碍降级时置 `none`（如 `@media (prefers-reduced-transparency: reduce)`） |
| **WEB-04** | 无原生材质能力的平台（纯浏览器 Web）浮层用纯色 + 阴影 + 边框表达层级，不得命名 glass |
| **WEB-05** | 跨端统一外观的做法是"系统材质优先 → 降级到纯色"，**不是**"全平台统一用 CSS 假玻璃" |
| **WEB-06** | 必须实现 `prefers-reduced-motion` / `prefers-reduced-transparency` / `prefers-contrast: more` 三个分支 |

---

## 6. 检查规则（已固化为脚本，勿手动 grep）

**唯一执行入口**：

```bash
node scripts/check-native-materials.mjs --strict   # 退出码 0 = 合规
```

CI（`.github/workflows/design-guard.yml`）与本地 pre-commit 钩子（`scripts/install-git-hooks.sh` 安装）跑的都是这一条。下面保留原始 grep 口径，仅供理解判定逻辑和排障，不作为执行方式——手动 grep 会漏掉注释剥离、豁免标记、入口基线比对这些判断。

对应关系：脚本 NM-01…NM-09 逐条覆盖下列 1)…4)，并在其基础上补充了「规则块内同现才判缺陷」（避免三条分散在不同规则里被误报）、「入口基线表」（新增材质入口必须显式登记）、「豁免计数」（`materials-allow: 原因` 注释放行但集中列出）。

- **NM-08 Android 自绘模糊**：命中 `android/**/*.kt` 里的 `Modifier.blur(`（底下是 `RenderEffect`）即报错，除非上一行写 `materials-allow: 原因`。守则 2.1 只对 2.2-8 的过场过渡态开口子，所以现状是 `PhoneSession.kt` / `TvSession.kt` 两处带豁免注释。
- **NM-09 Windows 系统背景材质**：扫 `client/src-tauri/src/**/*.rs` 是否存在 `set_effects(` / `EffectsBuilder` / `Effect::Mica` / `WindowEffectsConfig` / `DWMWA_SYSTEMBACKDROP_TYPE` / `DwmSetWindowAttribute` / `SystemBackdrop`。找不到只报 warn、不阻断——本机与 CI 都跑在 macOS / Linux 上，验不了 Windows 的实际观感，这条的作用是让「整端没有系统材质」每次都被看见。当前状态为**已申请**：`client/src-tauri/src/lib.rs` 建窗时 `.transparent(true)` + 建好后 `set_effects(EffectsBuilder::new().effect(Effect::Mica).build())`（Tauri 2 在 Windows 上把它翻成 `DwmSetWindowAttribute` + `DWMWA_SYSTEMBACKDROP_TYPE = DWMSBT_MAINWINDOW`，即 W-11 的 Win32 路径），界面侧 `styles.css` 的 `html.os-win` 段把底板放透明、内容区铺回 `--bg`（W-03），关掉透明效果或高对比时退回纯色（W-09 / W-10）。
- 豁免注释写在源码注释里，判定时用未去注释的原文行比对；去注释后的文本已不含 `materials-allow`，拿它判豁免会永远不命中（此坑已在 NM-06 / NM-08 修正）。

原始口径：

```bash
# 1) 假玻璃高危组合：blur + 白色半透明 + 内高光
grep -rnE "backdrop-filter:\s*blur|inset 0 1px 0 rgba\(255|linear-gradient\(180deg, ?rgba\(255, ?255, ?255" client/src web

# 2) 非系统材质却自称 glass
grep -rniE "glass" client/src web | grep -viE "glassEffect|NSGlassEffectView|glassEffectID|isGlass|glass\\.rs"

# 3) 原生材质入口是否唯一
grep -rn "NSGlassEffectView\|NSVisualEffectView" client/src-tauri/src
grep -rn "glassEffect\|UIVisualEffectView" ios

# 4) 降级分支是否齐全（结果应为 3 项以上）
grep -rn "prefers-reduced-transparency\|prefers-contrast\|prefers-reduced-motion" client/src
```

判定：1) 有任何命中即缺陷；2) 命中且不在白名单即术语违规；3) 出现新入口需 code review；4) 缺失即缺陷。

---

## 7. 与既有规范的关系

- `docs/standards/common-a11y.md` 的 A11Y 条款继续有效，本文件只管材质与平台原生性，不重复无障碍数值。
- 冲突时以更严格者为准；数值型无障碍标准以 `common-a11y.md` 为准。
*（内容由AI生成，仅供参考）*
