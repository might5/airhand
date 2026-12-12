---
AIGC:
    Label: "1"
    ContentProducer: 001191440300708461136T1XGW3
    ProduceID: 880d70e56623ae1044320de3ce7fefcd_86b56eeef42e11f195f5525400f8a581
    ReservedCode1: LK+IhkEd3HQlGy5TDNi13ew+bR2QvRbyAmuoMWNHBkWJFThpr2j4R7/dy3v45ZH+UcY0YZVzp3UhQBtiAlY7ImTE8aGfoxiUBYFnbWJJ4WOKgnyMUXRp4NbBO19oi4DwC+DIS7T7u2RIemKH+7vcy8G1P8NjfixePZCYwB1KXTch7P1Ri4QVVZXr8+I=
    ContentPropagator: 001191440300708461136T1XGW3
    PropagateID: 880d70e56623ae1044320de3ce7fefcd_86b56eeef42e11f195f5525400f8a581
    ReservedCode2: LK+IhkEd3HQlGy5TDNi13ew+bR2QvRbyAmuoMWNHBkWJFThpr2j4R7/dy3v45ZH+UcY0YZVzp3UhQBtiAlY7ImTE8aGfoxiUBYFnbWJJ4WOKgnyMUXRp4NbBO19oi4DwC+DIS7T7u2RIemKH+7vcy8G1P8NjfixePZCYwB1KXTch7P1Ri4QVVZXr8+I=
---

# L0 通用层 · Airhand 适用条款

适用于五端共享的 `client/src`。这层的规则**不需要任何平台分支**，改一次全端受益，是投入产出比最高的部分。

来源：W3C WCAG 2.2（AA）+ ARIA Authoring Practices Guide (APG)。数值条款为稳定标准，逐条标注对应成功准则编号。

---

## 1. 硬性条款（违反即缺陷）

| ID | 条款 | 数值 / 做法 | Airhand 落点 | 检查方式 |
|---|---|---|---|---|
| **A11Y-01** | 正文文字对比度 | ≥ 4.5:1（WCAG 1.4.3 AA） | `styles.css` `:root` 与 `:root[data-theme="light"]` | `check-design.mjs` 对比度项 |
| **A11Y-02** | 大字号文字对比度 | ≥ 3:1（≥ 18.66px 粗体 或 ≥ 24px） | 同上 | 同上 |
| **A11Y-03** | 非文字 UI 元素对比度 | 图标、边框、开关态、焦点环 ≥ 3:1（WCAG 1.4.11） | `--edge*`、`--line*`、`.switch`、`.orb` | 人工 + 对比度计算 |
| **A11Y-04** | 键盘焦点可见 | 焦点环 ≥ 2px 且与背景 3:1，**禁止 `outline: none` 无替代**（WCAG 2.4.7） | 已用 `:focus-visible` ✅ | 全目录搜 `outline:\s*none` |
| **A11Y-05** | 纯图标控件必须有可访问名称 | 每个图标按钮带 `aria-label`（WCAG 4.1.2） | 32 个按钮仅靠 `title` ❌ | `check-design.mjs` a11y 项 |
| **A11Y-06** | `title` 不能替代 `aria-label` | `title` 仅作视觉提示，读屏不保证朗读 | 同上 | 同上 |
| **A11Y-07** | 状态变化需可感知 | 连接中/断开/上传进度等，用 `role="status"` 或 `aria-live="polite"` | `server-ind`、上传进度、`am-update` | 人工审查 |
| **A11Y-08** | 图标按钮命中区 | 视觉可小，**点击热区 ≥ 24×24 CSS px**（WCAG 2.5.8 AA） | 工具栏小图标、`.orb`、关闭按钮 | 人工测量 |
| **A11Y-09** | 正文字号下限 | ≥ 11px；移动端 ≥ 14px | 4 处 10.5px ❌ | `check-design.mjs` 字号项 |
| **A11Y-10** | 支持 200% 缩放不丢内容 | 布局用 flex/grid，不写死高度（WCAG 1.4.4） | 卡片、工具栏 | 浏览器 200% 缩放目视 |
| **A11Y-11** | 尊重减弱动态 | 提供 `prefers-reduced-motion: reduce` 分支（WCAG 2.3.3 / HIG） | 全目录缺失 ❌，16 处 animation | `check-design.mjs` 标记项 |
| **A11Y-12** | 动效不得强制 | 闪烁频率 < 3 次/秒；不做无限循环装饰动画 | `FloatingBall`、`.orb` | 人工审查 |

---

## 2. 对比度：已达标（2026-12-12 修订）

浅色主题四组正文 token 已按 WCAG 2.2 AA 调到达标，`check-design.mjs --strict` 对比度项 0 组不通过。以下为实测值，底色取 `--bg = #eef0f2`、`--pop = #ffffff`：

| 主题 | token | 旧值 | 旧比值 | 现值 | 现值比值（on `--bg` / on `--pop`） |
|---|---|---|---|---|---|
| light | `--accent` | `#9b7b3f` | 3.70 / 3.96 | **`#846836`** | 4.58 / 5.23 |
| light | `--good` | `#12805c` | 4.31 / — | **`#117b59`** | 4.59 / 5.25 |
| light | `--ok` | `#a4680f` | 4.30 / 4.60 | **`#98600e`** | 4.58 / 5.23 |
| light | `--bad` | `#cf3b4a` | 4.48 / 4.80 | **`#c53846`** | 4.55 / 5.20 |

> 比值格式：`on --bg / on --pop`。浅色下 `--bg`（`#eef0f2`）比 `--pop`（纯白）更暗，是紧约束；四条都是「on `--bg` ≥ 4.5」达成的版本。
>
> 上一版文档里算的是 `--bg = #f7f7f8` 下的建议值（`#8a6d38` / `#9f650f` / `#cd3a49`），底色改成 `#eef0f2` 后那套值不再是最优解，以上表为准。

`dark` 侧 `--text-3`、`--danger` 与 `light` 侧 `--text-3` 早前已调完（现值 `#717177` / `#c62b31`），本轮无需再动。

> ⚠️ `--text-3` 在 `styles.css` 有 28 处引用，且多处配 11–12px 小字。改 token 会全站生效——**这是想要的效果**，但每次调整后需在两套主题下各过一遍截图确认层次没有塌掉。

---

## 3. 平台约定（应遵守，不阻断发布）

| ID | 约定 | 说明 |
|---|---|---|
| A11Y-20 | 装饰性元素标记 `aria-hidden="true"` | 分隔线、光晕、纯装饰 `svg` |
| A11Y-21 | 对话框用原生语义 | `role="dialog"` + `aria-modal="true"` + 焦点锁定 + `Esc` 关闭 |
| A11Y-22 | 开关用 `role="switch"` + `aria-checked` | 现有 `.switch` 若是 `div` 需补 |
| A11Y-23 | 列表用 `role="list"` / `li` | 设备列表、会话列表 |
| A11Y-24 | 焦点顺序与视觉顺序一致 | 不用 `tabindex` 正数 |
| A11Y-25 | 快捷键可发现 | `title`/`aria-label` 中带上快捷键，如「断开（⌘D）」 |

---

## 4. 明确不适用（不要重复研究）

| 条款 | 不适用原因 |
|---|---|
| WCAG 2.2.2 音视频暂停控制 | 远程画面是实时流，非媒体播放器 |
| WCAG 1.2.x 时序媒体字幕 | 无音频内容 |
| WCAG 2.4.5 多路径定位 | 单页工具，无站点结构 |
| APG 表格/树/轮播等复杂模式 | Airhand 无对应组件 |
| WCAG 3.1.5 阅读级别 | 界面文案为操作短语，非长文阅读 |

---

## 5. 官方来源

- WCAG 2.2 中文 — https://www.w3.org/Translations/WCAG22-zh/ （1.4.3 / 1.4.11 / 2.4.7 / 2.5.8 / 4.1.2）
- ARIA APG — https://www.w3.org/WAI/ARIA/apg/ （Switch / Dialog / Listbox 模式）
- MDN 无障碍 — https://developer.mozilla.org/zh-CN/docs/Web/Accessibility
*（内容由AI生成，仅供参考）*
