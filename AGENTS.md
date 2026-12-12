---
AIGC:
    Label: "1"
    ContentProducer: 001191440300708461136T1XGW3
    ProduceID: 880d70e56623ae1044320de3ce7fefcd_6725b0f5f5f711f1b65e52540072b1e8
    ReservedCode1: gCPreWgXxqzwtOSiQJ+68YvTQO2Eo4yh9/JFtG8iJxVMc9oGp6hbxCF57KIrjgWVle7JDRkaJWqXuRS0enGvot3mqzrFtex2E8cSEyY0AUccCEXROHHilXHQe4kF04e5D+mInoQ7odv/U5LSfMZpCAx/vkmdf7A0Sw3jdYVeo8nfjQ8DOXVOpEdHs1U=
    ContentPropagator: 001191440300708461136T1XGW3
    PropagateID: 880d70e56623ae1044320de3ce7fefcd_6725b0f5f5f711f1b65e52540072b1e8
    ReservedCode2: gCPreWgXxqzwtOSiQJ+68YvTQO2Eo4yh9/JFtG8iJxVMc9oGp6hbxCF57KIrjgWVle7JDRkaJWqXuRS0enGvot3mqzrFtex2E8cSEyY0AUccCEXROHHilXHQe4kF04e5D+mInoQ7odv/U5LSfMZpCAx/vkmdf7A0Sw3jdYVeo8nfjQ8DOXVOpEdHs1U=
---

# Airhand 项目守则

> 本文件是 Airhand 仓库的协作铁律，优先级高于个人习惯与临时便利。
> 任何改动（人工、脚本、CI、AI Agent）在执行前都必须先过这一份守则。

---

## 第一条：复用签名是第一铁律

**Airhand 的 macOS 签名身份只有一个，永远复用它，绝不新建、绝不 ad-hoc、绝不换根。**

原因：TCC 授权（麦克风 `AudioCapture`、屏幕录制 `ScreenCapture`、输入监听 `ListenEvent`）锚定的是
`identifier "app.airhand.client" and certificate root = H"0e7cb37a170f174d9491187cc72a3672a1dd1b2d"`。
签名身份一旦变化，证书根随之变化，tccd 报 `Failed to match existing code requirement`，
所有已授权权限当场失效，用户必须逐项重新授权——这是本项目最严重的一类回退。

### 1.1 唯一合法身份

| 项 | 值 |
|---|---|
| 身份名称 | `Airhand Developer ID Installer (A1)` |
| SHA-1 | `0E7CB37A170F174D9491187CC72A3672A1DD1B2D` |
| 所在钥匙串 | `~/Library/Keychains/airhand-signkey.keychain-db` |
| 签名材料 | `~/Developer/airhand-certs/Airhand-A1.p12` + `Airhand-A1.p12.pass` |
| 重签脚本 | `~/Developer/airhand-certs/sign-airhand.sh` |

`login.keychain-db` 内**没有**可用签名身份，不要在那里找。

### 1.2 强制要求

1. **禁止 ad-hoc**：不得使用 `codesign -s -`。判别依据是 `Authority`：A1 身份下显示 `Authority=Airhand Developer ID Installer (A1)`，ad-hoc 显示 `Signature=adhoc` 且无 Authority。注意 A1 自签证书本身 `TeamIdentifier=not set` 属正常，**不能**把它当作 ad-hoc 的依据。
2. **禁止新建证书**：不得为绕过问题生成新自签证书，也不得使用其他开发者证书。
3. **禁止改变证书根**：任何签名路径都必须落到上表的 A1 身份。
4. **统一签名入口**：
   - 本地构建出包 → `~/Developer/airhand-certs/sign-airhand.sh`
   - 本地覆盖安装 → `~/.config/airhand/update_local.sh` / `install_from_dmg.sh`
   - CI 出包 → `.github/workflows/release.yml` 中通过 `APPLE_SIGNING_IDENTITY` 导入同一份 p12 后签名
   - iOS 未签名通道 → `ios/scripts/build-ipa.sh`（见 1.2-7，仅限该用途）
   - 禁止在以上路径之外临时手写签名命令。
5. **先签后替**：替换 `/Applications/Airhand.app` 前，必须在暂存目录签好、验证通过后再替换，避免留下半签名状态。
6. **替换即复用**：任何覆盖安装、`--force` 重签都应保留原 bundle identifier `app.airhand.client` 与原证书根，不得"顺手修 identity"。

### 1.3 签名后必须验收（缺一不可）

```bash
codesign -dv --verbose=4 /Applications/Airhand.app 2>&1 | grep -E "Authority|Identifier|TeamIdentifier"
# 期望：Authority=Airhand Developer ID Installer (A1)，Identifier=app.airhand.client

codesign --verify --deep --strict --verbose=2 /Applications/Airhand.app
# 期望：VERIFY_OK（无输出即通过）

log show --last 2m --predicate 'process == "tccd"' | grep -i "airhand"
# 期望：匹配成功，status:0，无 Failed to match existing code requirement
```

三项全部满足才算签名合格；任一项不满足，立即回滚到上一个已知良好副本，不要继续发版。

### 1.4 副本与清理

`/Applications` 下只允许保留**主包 + 最近 2 个历史副本**，其余一律清理，避免 LaunchServices 出现同名多份 bundle 的歧义。
长期归档放 `~/.config/airhand/backups/`，不要堆在 `/Applications`。

---

## 第二条：禁用假玻璃，材质必须来自系统原生 API

**一句话：材质由操作系统渲染，Airhand 只申请，不绘制。**

凡"看起来像玻璃"却由我们自己画出来的效果（半透明底 + 模糊 + 内高光 + 亮边），一律视为缺陷，不得进入功能层——工具栏、侧边栏、悬浮控件、弹层均属功能层。

### 2.1 三平台唯一合法实现

| 平台 | 必须用 | 绝对禁止 |
|---|---|---|
| iOS / iPadOS | SwiftUI `glassEffect(.regular, in:)` / `UIGlassEffect` + `UIVisualEffectView`；内容层用系统 `Material` 或 `UIBlurEffect` 系统样式 | 自绘渐变、自绘模糊层 |
| macOS | `NSGlassEffectView`（macOS 26+，取不到退回 `NSVisualEffectView`），语义化 `.material`（`.hudWindow` / `.sidebar` / `.popover`）+ `.blendingMode` | CSS `backdrop-filter` 冒充、自绘透镜边缘 |
| Windows | `Window.SystemBackdrop` / `SystemBackdropElement`（Mica / Mica Alt / Acrylic）；Win32 用 `DwmSetWindowAttribute` + `DWMWA_SYSTEMBACKDROP_TYPE` | 自绘模糊贴图、把材质应用到单个 UI 元素 |
| Android | Material 3 **色调表面**（`surfaceContainerLowest…Highest`）+ `tonalElevation` / `shadowElevation`；弹层用高一级 surface + scrim | 玻璃/毛玻璃材质（M3 无此材质）、大范围 `RenderEffect` 模糊（**例外：过场过渡态整屏模糊，见 2.2-8**） |

### 2.2 硬性条款

1. **系统材质只申请一次**：同一窗口内不得层层叠加（Windows 明文禁止重复应用 backdrop）。
2. **内容层不用材质**：Liquid Glass 只属于功能层，内容层用标准材质或不透明分层（Apple HIG 明文）。
3. **不得在系统材质之上再叠自绘背景**：sheet / popover 内容视图里塞 visual effect view 属违规。
4. **webview 不做材质**：Tauri webview 是单层合成，CSS 模糊采不到桌面像素，必然失真。功能层需要真实材质时由原生视图承担（参考 `client/src-tauri/src/glass.rs`），网页只负责位置与交互。
5. **降级必须纯色**：`prefers-reduced-transparency` / `prefers-contrast` / 省电模式 / 高对比主题下回退到不透明纯色，不得变糊或丢对比。唯一允许的 `backdrop-filter` 用法是降级时置 `none`。
6. **前景文字用系统 vibrant / 语义色**，不自选"看起来能看见"的颜色；强调色不压在 Acrylic 上。
7. **术语纪律**：非系统材质不得在代码、注释或 UI 文案里称 "glass / 玻璃 / 液态玻璃"。
8. **过场过渡态模糊例外（显式豁免，仅 Android）**：换屏 / 转屏过场期间对整块画面做的实时模糊（`Modifier.blur`），性质是**交互反馈**而非材质，不受 2.1「大范围 `RenderEffect` 模糊」禁令约束。豁免须同时满足：
   - 只在过渡动画期间存在，动画结束即复原，静止态画面不得保留任何模糊；
   - API 31 以下（`canBlurLive()` 为假、`blur` 为空操作）必须有压暗或遮罩兜底，不允许出现"无反馈的硬切"；
   - 不得借过场之名给工具栏、弹层、侧栏等静止功能层加模糊——那仍属违规。

   该例外只覆盖过场动画，不改变"Android 不自造玻璃材质"的结论。

> 完整条款、出处与检查命令见 `docs/standards/01-native-materials.md`。改动材质相关代码前必须先读它。

---

## 第三条：界面与交互以各平台官方准则为准

优先级：**平台原生准则 > 跨端一致性**。宁可三端长相不同，也不做"四不像的统一皮肤"。

| 平台 | 权威来源 | 必守基线 |
|---|---|---|
| Apple | Human Interface Guidelines（Materials、Toolbars、Windows、Color、Accessibility） | 窗口装饰沿用系统红绿灯、不自绘窗口按钮；滚动边缘效果交给系统；触控目标 ≥ 44×44pt（iOS）；macOS 用指针语义与系统菜单/快捷键；SF Symbols 优先 |
| Microsoft | Fluent 2 与 Windows 应用设计（Mica/Acrylic、Layering & Elevation、Title bar） | 分层叠放（base → commanding → content）；标题栏扩展进非客户区显示材质；高对比与省电必须回退；Acrylic 只用于瞬时表面 |
| Android | Material Design 3（Color roles、Elevation、Surfaces） | 触控目标 ≥ 48×48dp；edge-to-edge 必须消费系统栏 inset；返回手势优先于自绘返回按钮；层级靠色调表面而非模糊 |
| Web | WCAG 2.2 AA（详见 `docs/standards/common-a11y.md`） | 焦点可见、对比度达标、`prefers-*` 三类降级分支齐备 |

跨端共享代码（`client/src`）遇到平台差异时：**按 `platform` 分支走各自原生约定**，不得为了少写分支而统一降级成某一家的外观。

---

## 守则如何被执行（不要只靠自觉）

上面三条是**可判定的**，因此必须由机器执行，不依赖记性：

| 闸门 | 触发时机 | 命令 | 阻断性 |
|---|---|---|---|
| 本地自检 | 每次改完手跑 | `node scripts/check-native-materials.mjs --strict` | 人看结论 |
| pre-commit 钩子 | `git commit` 前自动 | `bash scripts/install-git-hooks.sh` 安装一次 | 阻断提交（材质 + 设计规范两项） |
| CI 门禁 | push main / PR | `.github/workflows/design-guard.yml` | 阻断合并（materials / design-rules 两个 job 均为硬门禁） |

**每次改动的完成定义（DoD）**：`check-native-materials.mjs --strict` 与 `check-design.mjs --strict` 双双退出码 0，才算改完。材质相关改动额外附本机目视或真机截图。

设计规范检查原先挂报告模式（浅色 4 组对比度债务未清），2026-12-12 债务清零后已转硬门禁：两条命令任一不过都会阻断提交与合并。

### 检查项与守则条款的对应

| 检查项 | 判定 | 对应条款 |
|---|---|---|
| NM-01 假玻璃三件套 | `backdrop-filter:blur` + `inset 0 1px 0 rgba(255` + 白色 `linear-gradient(180deg` 同规则块出现即缺陷 | 第二条 2.1 / 2.2-4 |
| NM-02 webview 实绘模糊 | 值非 `none` 的 `backdrop-filter` 一律违规 | 第二条 2.2-4、2.2-5 |
| NM-03 glass 术语 | `--glass-*` token、`.glass-*` 类名即违规 | 第二条 2.2-7 |
| NM-04 材质入口越权 | 出现未登记在脚本 `BASELINE_ENTRIES` 的 (文件, API) 组合 | 第二条 2.1（入口唯一性） |
| NM-05 系统材质用法 | `UIBlurEffect` 必须是 `.system*Material` 系列 | 第二条 2.1 |
| NM-06 SwiftUI 自绘模糊 | `.blur(radius:)` 用于外观层即缺陷 | 第二条 2.2-1 |
| NM-07 降级分支 | `prefers-reduced-transparency` / `prefers-contrast` / `prefers-reduced-motion` 缺一即缺陷 | 第二条 2.2-5 |
| NM-08 Android 自绘模糊 | `android/**/*.kt` 里的 `Modifier.blur(` 未标 `materials-allow` 即缺陷（只放过 2.2-8 过场过渡态） | 第二条 2.1 / 2.2-8 |
| NM-09 Windows 系统材质 | 找不到 `set_effects(` / `EffectsBuilder` / `Effect::Mica` / `WindowEffectsConfig` / `DwmSetWindowAttribute` / `SystemBackdrop` 时报 warn（不阻断） | 第二条 2.1（Windows 行）、第三条 Microsoft 基线 |

### 新增材质入口的流程

要引入新的原生材质 API 或新的承载文件时：先在 `scripts/check-native-materials.mjs` 的 `BASELINE_ENTRIES` 里登记（含理由），再改代码。**先改代码会被门禁直接打回**——这条是刻意设计的，目的是让"新开一个材质入口"必须经过一次显式决定。

### 豁免

个别行确属例外（例如注释文档、非外观层用途的自绘模糊），在该行或上一行写：

```css
backdrop-filter: blur(4px); /* materials-allow: 全屏画布光晕，非功能层材质 */
```

豁免不是静默的：检查器会统计豁免总数并逐条列出行号，review 时集中复核。**禁止**用豁免绕过功能层的假玻璃。

### 签名（第一条守则）的机器校验

签名不适合静态扫描，采用固定脚本 + 三项验收（见 1.3）。发版前把三项输出贴进 PR 描述，缺项不算完成。

---

## 其余条款

（待补。任何新增条款按顺序追加，不得插到第一条之前。）
*（内容由AI生成，仅供参考）*
