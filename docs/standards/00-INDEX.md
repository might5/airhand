---
AIGC:
    Label: "1"
    ContentProducer: 001191440300708461136T1XGW3
    ProduceID: 880d70e56623ae1044320de3ce7fefcd_85f16423f42e11f1b65e52540072b1e8
    ReservedCode1: I849b6shyTGJokljUyODlm35fs8cGiefFAlpNp0tBAWoSEaUFrskc/wQ+COY0wqFhhEmtCZED4NLm1Rk1xoxuHmOeGdDHvEw1IXk1ewaXf/tpBP2WrO39iE7TqA3vcoi+7dr8b84iv9tjEh+WQsxXgljcf0N43OnkLsxHOTy/zPmhEY6gSaeKsca3e0=
    ContentPropagator: 001191440300708461136T1XGW3
    PropagateID: 880d70e56623ae1044320de3ce7fefcd_85f16423f42e11f1b65e52540072b1e8
    ReservedCode2: I849b6shyTGJokljUyODlm35fs8cGiefFAlpNp0tBAWoSEaUFrskc/wQ+COY0wqFhhEmtCZED4NLm1Rk1xoxuHmOeGdDHvEw1IXk1ewaXf/tpBP2WrO39iE7TqA3vcoi+7dr8b84iv9tjEh+WQsxXgljcf0N43OnkLsxHOTy/zPmhEY6gSaeKsca3e0=
---

# Airhand 设计规范技能库

把 Apple HIG、Material Design 3、Windows 应用设计、W3C ARIA APG 四套规范，**只取 Airhand 用得到的那部分**，沉淀成本仓库自己的规则文件 + 可执行检查器，用于指导改造、约束后续开发。

> 与上次的做法不同：上次是把第三方 `apple-design-skill` 整站 clone 进来（459 文件、2.7MB），只覆盖 Apple 一家、且大部分与桌面远程控制无关。这次不引入任何外部仓库，只提炼落到代码上的规则条目，四家平台共用一份检查器。

---

## 一、三层结构

Airhand 是 **Tauri + React + 手写 CSS**，`client/src` 一份代码同时出 macOS / Windows / iOS / Android / Web。所以规范不能按平台各写一套，必须分层：

| 层 | 内容 | 代码落点 | 平台分支 |
|---|---|---|---|
| **L0 通用层** | 无障碍、对比度、焦点、动效、字号、触达尺寸 | `styles.css` token + 全局规则 | 无，五端共享 |
| **L1 平台约定层** | macOS 菜单/快捷键/红绿灯、Windows 标题栏/高对比、iOS 安全区/手势、Android 返回键/涟漪 | 组件内按 `platform` 分支 | 有 |
| **L2 检查器** | 静态扫描，机器判定 L0 是否达标 | `scripts/check-design.mjs` | 无 |

**投入产出判断**：L0 与 L2 覆盖约 70% 的实际问题，且零分支风险；L1 各家只有十几条真正必要的约定，其余是风格偏好，不值得为它拆组件。

---

## 二、现状基线（2026-12-10 实测）

`node scripts/check-design.mjs` 的真实输出：

| 维度 | 现状 | 规范要求 | 结论 |
|---|---|---|---|
| 对比度 | 10 组不通过（`--text-3` 深色 3.14:1 / 浅色 3.16:1、`--danger` 4.35:1、浅色 `--accent` 3.70:1） | WCAG AA 正文 ≥ 4.5:1 | ❌ |
| 字号档位 | 15 档（10.5–28px），4 处 < 11px | 正文 ≥ 11px，档位收敛 | ❌ |
| 减弱动态 | 无 `prefers-reduced-motion`，26 处 `backdrop-filter` | HIG / MD3 / WinUI 均要求响应 | ❌ |
| 跟随系统外观 | 无 `prefers-color-scheme`，仅手动切换 | HIG / WinUI 要求默认跟随 | ❌ |
| 刘海安全区 | 无 `env(safe-area-inset-*)` | iOS / Android 必需 | ❌ |
| 键盘焦点 | 有 `:focus-visible` | WCAG 2.4.7 | ✅ |
| 纯图标按钮 | 32 个仅靠 `title`，无 `aria-label` | WCAG 4.1.2 / APG | ❌ |
| 响应式断点 | 2 个（900 / 700px） | 多端需覆盖窄屏 | ⚠️ |

---

## 三、四平台技能清单

每份文件只收「Airhand 真的会用到」的条款，每条必须写成 **可判断的规则**（有数值、有落点、有检查方式），不写理念。

| 文件 | 平台 | 收录范围 | 主要落点 |
|---|---|---|---|
| `common-a11y.md` | W3C ARIA APG + WCAG 2.2 | 对比度、焦点顺序、图标按钮命名、状态播报、键盘可达 | `styles.css`、全部组件 |
| `apple-hig.md` | Apple HIG | 桌面侧栏/工具栏/菜单、红绿灯与标题栏、Cmd 快捷键、Reduce Motion / Reduce Transparency、iOS 安全区、命中区 ≥ 44pt | `AppMenu.tsx`、`SessionView.tsx`、`FloatingBall.tsx`、`src-tauri/src/tray.rs` |
| `material-3.md` | Material Design 3 | 触达 ≥ 48dp、顶部应用栏、返回键、涟漪与状态层、动态取色、字体层级 | Android 壳、`MobileView` 类组件 |
| `windows-ui.md` | Windows 应用设计 | 标题栏与系统按钮、Fluent 阴影/圆角、Mica（可选）、强制高对比 `forced-colors`、Alt 菜单键、上下文菜单位置 | `src-tauri`、Windows 分支样式 |
| `web.md` | W3C + 浏览器约定 | 键盘导航、ARIA 角色、对比度、缩放不破版（200%） | `web/` 端 |
| `01-native-materials.md` ✅ 已落地 | Apple HIG Materials / Fluent 2 / M3 Elevation | **材质与原生性**：禁用假玻璃、三平台唯一合法材质 API、内容层与功能层分层、无障碍与省电降级、webview 不绘材质 | `client/src-tauri/src/glass.rs`、`ios/Airhand/UI/Theme.swift`、`styles.css`、Windows 分支 |

> `01-native-materials.md` 与上表 `apple-hig.md` / `windows-ui.md` / `material-3.md` 的关系：后者是分平台的全量条款（尚未建），前者先收口三家共同的**材质**部分并给出强制规则；后续建分平台文件时，材质章节不再重复写，直接引用 01。

---

## 四、分阶段计划

| 阶段 | 内容 | 风险 | 验证方式 |
|---|---|---|---|
| **0** ✅ | 检查器 `scripts/check-design.mjs` + 本索引 | 无（只读扫描） | 已跑通 |
| **0.5** ✅ | 材质合规检查 `scripts/check-native-materials.mjs` + CI 门禁 `.github/workflows/design-guard.yml` + 本地 pre-commit 钩子 | 无（只读扫描） | `--strict` 退出码 0；植入假玻璃探针可被拦截 |
| **1** | L0 通用层：修 10 组对比度、字号档位收敛到 8 档、补 4 个媒体查询、32 个图标按钮加 `aria-label` | 低，纯样式与属性 | 检查器全绿 + 本机目视 |
| **2** | macOS 约定层：菜单结构、Cmd 快捷键完整性、Reduce Transparency | 中，动菜单与快捷键 | 本机真机操作 |
| **3** | Windows 约定层：标题栏、`forced-colors`、Alt 菜单键 | 中 | 需 Windows 机器验证 |
| **4** | iOS / Android：安全区、触达尺寸、返回键、涟漪 | 高，动移动端布局 | 模拟器 + 真机 |
| **5** | Web：键盘导航、ARIA | 低 | 浏览器检查 |

**阶段 1 单独就能拿到 70% 的收益**，且不涉及任何平台分支。

---

## 五、技能文件写法约定

每份 `<platform>.md` 统一结构，便于人和检查器同时消费：

```md
# <平台> · Airhand 适用条款

## 1. 硬性条款（违反即缺陷）
| ID | 条款 | 数值/做法 | Airhand 落点 | 检查方式 |

## 2. 平台约定（应遵守）
## 3. 明确不适用（写清楚为什么跳过，防止后人重复研究）
## 4. 官方来源
```

**`明确不适用` 是必需章节**：四家规范里大量条款与远程控制工具无关（如 Apple 的 Widget、MD3 的大屏折叠、Windows 的导航视图），必须显式记下「不适用 + 原因」，否则每次讨论都会重新翻一遍。

---

## 六、能力边界（诚实说明）

| 项目 | 能否自动化 |
|---|---|
| L0 静态检查 | ✅ 检查器全自动 |
| macOS 行为验证 | ✅ 本机构建 + 手动操作 |
| Windows 行为验证 | ⚠️ 需 Windows 机器或 CI runner |
| iOS / Android | ⚠️ 只能模拟器 + 你本人真机确认 |
| 官方文档正文抓取 | ❌ developer.apple.com 需 JS 渲染、m3.material.io 返回空、ARIA APG 返 403；条款以稳定数值规则为准，来源链接逐条标注供核对 |

---

## 七、官方来源

- Apple HIG — https://developer.apple.com/design/human-interface-guidelines/
- Material Design 3 — https://m3.material.io/
- Windows 应用设计（中文） — https://learn.microsoft.com/zh-cn/windows/apps/design/
- W3C ARIA Authoring Practices — https://www.w3.org/WAI/ARIA/apg/
- WCAG 2.2 中文 — https://www.w3.org/Translations/WCAG22-zh/
*（内容由AI生成，仅供参考）*
