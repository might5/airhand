// 内联线性图标（24×24，currentColor），不依赖任何图标库
import { useId } from "react";
import type { SVGProps } from "react";

type P = SVGProps<SVGSVGElement> & { size?: number };

// `sym`：这颗图标对应的 SF Symbol 名。macOS 上工具条走原生绘制（见 lib/nativeBar.ts），
// 原生那边认不出网页的 path，只能按名字取系统符号；data-sym 就是给它的暗号。
// 只有出现在工具条浮条上的图标才有必要对，其余留空不影响网页。
type IconP = P & { sym?: string };

function base({ size = 18, sym, ...rest }: IconP, children: React.ReactNode) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      data-sym={sym}
      {...rest}
    >
      {children}
    </svg>
  );
}

export const IconPlus = (p: P) => base({ sym: "plus", ...p }, <path d="M12 5v14M5 12h14" />);
/** 鼠标（鼠标菜单：自动模式） */
export const IconMouse = (p: P) =>
  base(
    { sym: "computermouse", ...p },
    <>
      <rect x="6" y="3" width="12" height="18" rx="6" />
      <path d="M12 7v4" />
    </>,
  );
/** 指针箭头（鼠标菜单：桌面模式） */
export const IconPointer = (p: P) => base({ sym: "cursorarrow", ...p }, <path d="M6 3.5v15l4.2-4.1 2.9 6.4 2.6-1.2-2.9-6.3h5.7z" />);
/** 手柄（鼠标菜单：游戏模式） */
export const IconGamepad = (p: P) =>
  base(
    { sym: "gamecontroller", ...p },
    <>
      <path d="M7.5 7h9a4.5 4.5 0 0 1 4.4 5.4l-.9 4.3a2.3 2.3 0 0 1-4 1L14.3 16H9.7L8 17.7a2.3 2.3 0 0 1-4-1l-.9-4.3A4.5 4.5 0 0 1 7.5 7z" />
      <path d="M8 10v3M6.5 11.5h3" />
      <path d="M15.5 10.5h.01M17 12.5h.01" />
    </>,
  );
/** 触摸板（触摸方式：手指滑，画面上画的指针跟着走） */
export const IconTrackpad = (p: P) =>
  base(
    { sym: "rectangle.and.hand.point.up.left", ...p },
    <>
      <rect x="3.5" y="4" width="17" height="16" rx="3.2" />
      <path d="M9 9.2v7l2-2 1.4 3 1.5-.7-1.4-2.9h2.7z" />
    </>,
  );
/** 手指点（触摸方式：手指按哪儿，指针就到哪儿） */
export const IconTouch = (p: P) =>
  base(
    { sym: "hand.tap", ...p },
    <>
      <path d="M9.2 11V5.6a1.6 1.6 0 0 1 3.2 0v5.6" />
      <path d="M12.4 11.6v-1.5a1.5 1.5 0 0 1 3 0v2.4" />
      <path d="M15.4 12.4a1.5 1.5 0 0 1 3 0v3.3A5.5 5.5 0 0 1 12.9 21h-1a5 5 0 0 1-3.6-1.5l-3.1-3.2a1.6 1.6 0 0 1 2.3-2.3L9.2 16" />
    </>,
  );
export const IconGrid = (p: P) =>
  base(
    { sym: "square.grid.2x2", ...p },
    <>
      <rect x="3.5" y="3.5" width="7" height="7" rx="1.6" />
      <rect x="13.5" y="3.5" width="7" height="7" rx="1.6" />
      <rect x="3.5" y="13.5" width="7" height="7" rx="1.6" />
      <rect x="13.5" y="13.5" width="7" height="7" rx="1.6" />
    </>,
  );
export const IconMonitor = (p: P) =>
  base(
    { sym: "display", ...p },
    <>
      <rect x="2.5" y="3.5" width="19" height="13" rx="2.2" />
      <path d="M8 20.5h8M12 16.5v4" />
    </>,
  );
export const IconClose = (p: P) => base({ sym: "xmark", ...p }, <path d="M6 6l12 12M18 6L6 18" />);
/** 放到单独的窗口里（弹出窗口） */
export const IconPopOut = (p: P) =>
  base({ sym: "arrow.up.right.square", ...p }, <path d="M13.5 4.5h6v6M19.5 4.5L11 13M17.5 14v4a1.5 1.5 0 0 1-1.5 1.5H6A1.5 1.5 0 0 1 4.5 18V8A1.5 1.5 0 0 1 6 6.5h4" />);
/** 放回主窗口 */
export const IconPopIn = (p: P) =>
  base({ sym: "rectangle.portrait.and.arrow.right", ...p }, <path d="M19.5 4.5L12 12M12 7v5h5M17.5 14v4a1.5 1.5 0 0 1-1.5 1.5H6A1.5 1.5 0 0 1 4.5 18V8A1.5 1.5 0 0 1 6 6.5h4" />);
export const IconSliders = (p: P) =>
  base(
    { sym: "slider.horizontal.3", ...p },
    <>
      <path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0" />
      <circle cx="16" cy="6" r="2" />
      <circle cx="10" cy="12" r="2" />
      <circle cx="18" cy="18" r="2" />
    </>,
  );
/** 声音与画质（合成的一颗按钮，iOS / 安卓那边也是这一颗 sparkles.tv）。
 *  形态按本机 SF Symbol 实测描下来：完整的电视外框 + 底座横线，四角星在框内居中偏上 ——
 *  不是「方框 + 框外贴一颗小星」，iOS 端放大后两者要能对得上 */
export const IconSparklesTV = (p: P) =>
  base(
    { sym: "sparkles.tv", ...p },
    <>
      {/* 电视：外框 + 底座 */}
      <rect x="1.5" y="4" width="21" height="12.6" rx="1.9" />
      <path d="M8 18.7h8" />
      {/* 四角星：尖头收在内凹曲线里，SF sparkles 的常态形状 */}
      <path d="M12 6.1c.62 2.22 1.06 2.66 3.28 3.28-2.22.62-2.66 1.06-3.28 3.28-.62-2.22-1.06-2.66-3.28-3.28 2.22-.62 2.66-1.06 3.28-3.28z" />
    </>,
  );
export const IconKeyboard = (p: P) =>
  base(
    { sym: "keyboard", ...p },
    <>
      <rect x="2.5" y="5.5" width="19" height="13" rx="2.2" />
      <path d="M6.5 9.5h.01M10 9.5h.01M13.5 9.5h.01M17 9.5h.01M6.5 12.5h.01M17 12.5h.01M8 15.5h8M10 12.5h4" />
    </>,
  );
/** 打字：触摸屏上叫出软键盘 */
export const IconType = (p: P) => base({ sym: "textformat", ...p }, <path d="M5.5 7V5.5h13V7M12 5.5V19M8.5 19h7" />);
export const IconClipboard = (p: P) =>
  base(
    { sym: "doc.on.clipboard", ...p },
    <>
      <rect x="5.5" y="4.5" width="13" height="16" rx="2" />
      <path d="M9 4.5V3.8c0-.7.5-1.3 1.2-1.3h3.6c.7 0 1.2.6 1.2 1.3v.7M9 10h6M9 14h4" />
    </>,
  );
export const IconVolume = (p: P) =>
  base(
    { sym: "speaker.wave.2", ...p },
    <>
      <path d="M4 9.5h3.2L12 5.5v13l-4.8-4H4z" />
      <path d="M15.5 9.2a4 4 0 0 1 0 5.6M18.3 6.6a7.6 7.6 0 0 1 0 10.8" />
    </>,
  );
export const IconVolumeOff = (p: P) =>
  base(
    { sym: "speaker.slash", ...p },
    <>
      <path d="M4 9.5h3.2L12 5.5v13l-4.8-4H4z" />
      <path d="M16 9.5l5 5M21 9.5l-5 5" />
    </>,
  );
/** 麦克风（把本机的麦克风发给对方） */
export const IconMic = (p: P) =>
  base(
    { sym: "mic", ...p },
    <>
      <rect x="9" y="3" width="6" height="11" rx="3" />
      <path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21M9 21h6" />
    </>,
  );
export const IconMicOff = (p: P) =>
  base(
    { sym: "mic.slash", ...p },
    <>
      <path d="M15 9.5V6a3 3 0 0 0-5.7-1.3M9 9v2a3 3 0 0 0 4.6 2.5" />
      <path d="M5.5 11a6.5 6.5 0 0 0 10.4 5.2M18.4 12.6c.07-.5.1-1 .1-1.6M12 17.5V21M9 21h6M4 4l16 16" />
    </>,
  );
/** 锁（远程解锁屏幕） */
export const IconLock = (p: P) =>
  base(
    { sym: "lock", ...p },
    <>
      <rect x="4.5" y="10.5" width="15" height="9.5" rx="2.2" />
      <path d="M8 10.5V7.6a4 4 0 1 1 8 0v2.9" />
    </>,
  );
/** 盾牌里一只闭着的眼睛（防窥模式开着：对方的屏幕看不到） */
export const IconShield = (p: P) =>
  base(
    { sym: "checkmark.shield", ...p },
    <>
      <path d="M12 3l7.5 3v5.5c0 4.6-3.2 8.3-7.5 9.5-4.3-1.2-7.5-4.9-7.5-9.5V6z" />
      <path d="M8.5 11.5c1.9 2 5.1 2 7 0M10 13.6l-.7 1.1M14 13.6l.7 1.1" />
    </>,
  );
/** 空的盾牌（防窥模式关着） */
export const IconShieldOff = (p: P) =>
  base(
    { sym: "shield.slash", ...p },
    <>
      <path d="M12 3l7.5 3v5.5c0 4.6-3.2 8.3-7.5 9.5-4.3-1.2-7.5-4.9-7.5-9.5V6z" />
      <path d="M9 12h6" />
    </>,
  );
export const IconExpand = (p: P) => base({ sym: "arrow.up.left.and.arrow.down.right", ...p }, <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />);
export const IconShrink = (p: P) => base({ sym: "arrow.down.right.and.arrow.up.left", ...p }, <path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5" />);
export const IconPower = (p: P) => base({ sym: "power", ...p }, <path d="M12 3v8M6.4 6.6a8 8 0 1 0 11.2 0" />);
/** 离开这台机器（电源菜单：断开连接） */
export const IconLogout = (p: P) =>
  base(
    { sym: "rectangle.portrait.and.arrow.right", ...p },
    <>
      <path d="M15 4h2.5A2.5 2.5 0 0 1 20 6.5v11a2.5 2.5 0 0 1-2.5 2.5H15" />
      <path d="M9 8l4 4-4 4M13 12H4" />
    </>,
  );
export const IconRefresh = (p: P) =>
  base({ sym: "arrow.clockwise", ...p }, <path d="M20 11a8 8 0 0 0-14.6-4.5M4 4v4h4M4 13a8 8 0 0 0 14.6 4.5M20 20v-4h-4" />);
export const IconChevron = (p: P) => base({ sym: "chevron.right", ...p }, <path d="M6 9l6 6 6-6" />);
/** 悬浮球里的四个点 */
export const IconOrb = (p: P) =>
  base(
    p,
    <>
      <circle cx="9.2" cy="9.2" r="1.85" />
      <circle cx="14.8" cy="9.2" r="1.85" />
      <circle cx="9.2" cy="14.8" r="1.85" />
      <circle cx="14.8" cy="14.8" r="1.85" />
    </>,
  );
/** 只看画面（专注模式）：就是「窗口」那个框去掉上方标题栏，再整体压扁一截 —— 一块矮而宽的矩形，
 *  和窗口模式（带标题栏 + 红绿灯）一眼分得开。 */
export const IconCompact = (p: P) =>
  base({ sym: "arrow.down.right.and.arrow.up.left", ...p }, <rect x="3" y="5.5" width="18" height="13" rx="2.2" />);
/** 窗口模式：macOS 那种「窗口」—— 一整块圆角矩形 + 标题栏 + 两颗红绿灯 */
export const IconRestoreBar = (p: P) =>
  base(
    { sym: "macwindow", ...p },
    <>
      <rect x="3" y="4.5" width="18" height="15" rx="2.4" />
      <path d="M3 9h18" />
      <circle cx="6.2" cy="6.8" r="0.95" fill="currentColor" stroke="none" />
      <circle cx="9" cy="6.8" r="0.95" fill="currentColor" stroke="none" />
    </>,
  );
/** 抓手（专注模式：按住拖窗口） */
export const IconGrip = (p: P) =>
  base(
    { sym: "circle.grid.2x2", ...p },
    <g fill="currentColor" stroke="none">
      <circle cx="9" cy="7" r="1.5" />
      <circle cx="15" cy="7" r="1.5" />
      <circle cx="9" cy="12" r="1.5" />
      <circle cx="15" cy="12" r="1.5" />
      <circle cx="9" cy="17" r="1.5" />
      <circle cx="15" cy="17" r="1.5" />
    </g>,
  );
export const IconSwap = (p: P) => base({ sym: "arrow.left.arrow.right", ...p }, <path d="M7 4L3 8l4 4M3 8h14M17 20l4-4-4-4M21 16H7" />);
export const IconFit = (p: P) =>
  base(
    p,
    <>
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <path d="M8 12h8M8 12l2-2M8 12l2 2M16 12l-2-2M16 12l-2 2" />
    </>,
  );
export const IconBolt = (p: P) => base({ sym: "bolt", ...p }, <path d="M13 2.5L4.5 13.5H12l-1 8 8.5-11H12l1-8z" />);
export const IconCpu = (p: P) =>
  base(
    { sym: "cpu", ...p },
    <>
      <rect x="6" y="6" width="12" height="12" rx="2" />
      <path d="M9 2.5v3M15 2.5v3M9 18.5v3M15 18.5v3M2.5 9h3M2.5 15h3M18.5 9h3M18.5 15h3" />
    </>,
  );
/** 说明（ⓘ）：鼠标停在上面看详细说明 */
export const IconInfo = (p: P) =>
  base(
    { sym: "info.circle", ...p },
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v5.5M12 7.5h.01" />
    </>,
  );
export const IconWarn = (p: P) =>
  base({ sym: "exclamationmark.triangle", ...p }, <path d="M12 3.5l9.5 16.5h-19L12 3.5zM12 10v4.5M12 17.5h.01" />);
export const IconHistory = (p: P) =>
  base({ sym: "clock.arrow.circlepath", ...p }, <path d="M3.5 12a8.5 8.5 0 1 0 2.5-6M3.5 4v4h4M12 7.5V12l3 2" />);
export const IconArrowRight = (p: P) => base({ sym: "arrow.right", ...p }, <path d="M5 12h14M13 6l6 6-6 6" />);
export const IconPencil = (p: P) => base({ sym: "pencil", ...p }, <path d="M4 20h4L19 9l-4-4L4 16v4zM13.5 6.5l4 4" />);
/** 设置（标签栏右侧的主菜单） */
export const IconSettings = (p: P) =>
  base(
    { sym: "gearshape", ...p },
    <>
      <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
      <circle cx="12" cy="12" r="3" />
    </>,
  );
/** 中转服务器 */
export const IconServer = (p: P) =>
  base(
    { sym: "server.rack", ...p },
    <>
      <rect x="3.5" y="4" width="17" height="6.5" rx="2" />
      <rect x="3.5" y="13.5" width="17" height="6.5" rx="2" />
      <path d="M7.5 7.25h.01M7.5 16.75h.01M11 7.25h5.5M11 16.75h5.5" />
    </>,
  );
export const IconCopy = (p: P) =>
  base(
    { sym: "doc.on.doc", ...p },
    <>
      <rect x="8.5" y="8.5" width="12" height="12" rx="2.2" />
      <path d="M15.5 8.5V5.7c0-1.2-1-2.2-2.2-2.2H5.7c-1.2 0-2.2 1-2.2 2.2v7.6c0 1.2 1 2.2 2.2 2.2h2.8" />
    </>,
  );
export const IconCheck = (p: P) => base({ sym: "checkmark", ...p }, <path d="M5 12.5l4.5 4.5L19 7.5" />);
export const IconSearch = (p: P) =>
  base(
    { sym: "magnifyingglass", ...p },
    <>
      <circle cx="11" cy="11" r="6.5" />
      <path d="M16 16l4.5 4.5" />
    </>,
  );

// ───────── 平台图标（设备列表用） ─────────
// 这些是品牌标识，用实心剪影比描边更容易一眼认出；颜色跟着 currentColor。
function solid(size: number, children: React.ReactNode) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" stroke="none" aria-hidden>
      {children}
    </svg>
  );
}
export const IconApple = ({ size = 18 }: { size?: number }) =>
  solid(
    size,
    <>
      <path d="M16.9 12.6c0-2.5 2-3.7 2.1-3.8-1.2-1.7-3-1.9-3.6-1.9-1.5-.2-3 .9-3.8.9-.8 0-2-.9-3.3-.9-1.7 0-3.2 1-4.1 2.5-1.7 3-.4 7.5 1.3 9.9.8 1.2 1.8 2.5 3.1 2.5 1.2 0 1.7-.8 3.2-.8s1.9.8 3.2.8c1.3 0 2.2-1.2 3-2.4.9-1.4 1.3-2.8 1.3-2.8-.1 0-2.6-1-2.6-4z" />
      <path d="M14.3 5.3c.7-.8 1.1-2 1-3.2-1 0-2.2.7-2.9 1.5-.6.8-1.2 2-1 3.1 1.1.1 2.2-.6 2.9-1.4z" />
    </>,
  );
export const IconWindows = ({ size = 18 }: { size?: number }) =>
  solid(
    size,
    <path d="M3 4.9l8.3-1.2v8.1H3zm9.4-.2L21 3.2v8.6h-8.6zM3 13.1h8.3v8.1L3 20zM12.4 13.1H21v8.6l-8.6-1.5z" />,
  );
export const IconAndroid = ({ size = 18 }: { size?: number }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={1.7}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden
  >
    <path d="M5.4 16.8v-4.6a6.6 6.6 0 0 1 13.2 0v4.6z" />
    <path d="M7.6 6.9L5.7 4.4M16.4 6.9l1.9-2.5" />
    <circle cx="9.1" cy="12.6" r=".95" fill="currentColor" stroke="none" />
    <circle cx="14.9" cy="12.6" r=".95" fill="currentColor" stroke="none" />
    <path d="M10.6 18.6v1.7M13.4 18.6v1.7" strokeWidth={1.5} />
  </svg>
);
/** Linux：企鹅剪影（眼睛、肚子挖空），比画个终端好认 */
export const IconLinux = ({ size = 18 }: { size?: number }) =>
  solid(
    size,
    <path
      fillRule="evenodd"
      clipRule="evenodd"
      d="M12 2.9c-2.4 0-3.7 2-3.7 4.4 0 1 .2 1.9.5 2.6-1.4 2-2.7 4.6-2.7 6.7 0 2.3 2.6 3.8 5.9 3.8s5.9-1.5 5.9-3.8c0-2.1-1.3-4.7-2.7-6.7.3-.7.5-1.6.5-2.6 0-2.4-1.3-4.4-3.7-4.4zM10.3 6.1a.95.95 0 1 1 1.9 0 .95.95 0 0 1-1.9 0zm3.4 0a.95.95 0 1 1 1.9 0 .95.95 0 0 1-1.9 0zM12 13.2c1.6 0 2.9 1.1 2.9 2.6s-1.3 2.6-2.9 2.6-2.9-1.1-2.9-2.6 1.3-2.6 2.9-2.6z"
    />,
  );

/** 按对端报上来的系统名挑图标；认不出来就退回显示器 */
export function OsIcon({ os, size = 18 }: { os: string; size?: number }) {
  const s = (os || "").toLowerCase();
  if (/mac|darwin|os ?x|apple|ios|ipad/.test(s)) return <IconApple size={size} />;
  if (/win/.test(s)) return <IconWindows size={size} />;
  if (/android/.test(s)) return <IconAndroid size={size} />;
  if (/linux|ubuntu|debian|fedora|centos|arch|unix|bsd|chrome ?os/.test(s)) return <IconLinux size={size} />;
  return <IconMonitor size={size} />;
}

// 窗口按钮：细线图标（10×10），与 Windows 11 的标题栏按钮一致
function win(children: React.ReactNode) {
  return (
    <svg width={10} height={10} viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth={1} aria-hidden>
      {children}
    </svg>
  );
}
export const IconWinMinimize = () => win(<path d="M0 5h10" />);
export const IconWinMaximize = () => win(<rect x="0.5" y="0.5" width="9" height="9" rx="1.2" />);
export const IconWinRestore = () =>
  win(
    <>
      <rect x="0.5" y="2.5" width="7" height="7" rx="1.2" />
      <path d="M2.5 2.5v-.8c0-.66.54-1.2 1.2-1.2h4.6c.66 0 1.2.54 1.2 1.2v4.6c0 .66-.54 1.2-1.2 1.2h-.8" />
    </>,
  );
export const IconWinClose = () => win(<path d="M.5.5l9 9M9.5.5l-9 9" />);

/**
 * “我的设备”左侧的缩略图：不画真实截图，画那台机器的「机身 + 系统标志性壁纸」。
 * 与 iOS `DeviceThumb` 同一套比例：手机有中框 + 灵动岛（iOS）/ 打孔（Android），
 * Mac 是带底座的笔记本，Windows / Linux 是带支架的显示器，系统不明给中性灰蓝。
 * 坐标按 100×100 设计，再用 size 等比缩放，所以列表里左右仍然对齐。
 */
export function DeviceThumb({ os, size = 44 }: { os: string; size?: number }) {
  const uid = useId().replace(/:/g, "");
  const s = (os || "").toLowerCase();
  const kind = /ios|ipad|iphone/.test(s)
    ? "ios"
    : /android/.test(s)
      ? "android"
      : /mac|darwin|os ?x|apple/.test(s)
        ? "mac"
        : /win/.test(s)
          ? "win"
          : /linux|ubuntu|debian|fedora|centos|arch|unix|bsd|chrome ?os/.test(s)
            ? "linux"
            : "unknown";
  // 每个系统的标志性壁纸：macOS 紫、Windows 11 蓝、Ubuntu 茄紫橙、iOS 紫青、Android 青绿、未知灰蓝
  const paper: Record<string, string[]> = {
    mac: ["#2B1D5E", "#6C4BD8", "#C387FF"],
    win: ["#0A2148", "#1467D8", "#51B4FF"],
    linux: ["#2A0A16", "#A6361F", "#F0863A"],
    ios: ["#2A1B5C", "#8B5CF6", "#5AC8FA"],
    android: ["#0E2A2A", "#2C8C7A", "#A7E8C8"],
    unknown: ["#2C3140", "#555F75", "#555F75"],
  };
  const [c1, c2, c3] = paper[kind];
  const gid = `dt-${uid}`;
  const sid = `dt-scr-${uid}`;

  // 屏幕：壁纸 + 左上角一道高光（缩到这么小也像一块亮着的屏）
  const screen = (x: number, y: number, w: number, h: number, r: number) => (
    <g>
      <rect x={x} y={y} width={w} height={h} rx={r} fill={`url(#${gid})`} />
      <rect x={x} y={y} width={w} height={h} rx={r} fill={`url(#${sid})`} />
    </g>
  );

  let body: React.ReactNode;
  if (kind === "ios" || kind === "android") {
    const w = 46, h = 90, r = 13.5;
    const x = (100 - w) / 2, y = (100 - h) / 2;
    body = (
      <g>
        <rect
          x={x} y={y} width={w} height={h} rx={r}
          fill={kind === "ios" ? "#101218" : "#14161C"}
          stroke="rgba(255,255,255,0.16)" strokeWidth={0.7}
        />
        {screen(x + 3.75, y + 3.75, w - 7.5, h - 7.5, r - 2.4)}
        {kind === "ios" ? (
          <rect x={50 - w * 0.23} y={y + 12.6} width={w * 0.46} height={4.8} rx={2.4} fill="rgba(0,0,0,0.9)" />
        ) : (
          <circle cx={50} cy={y + 11} r={2.75} fill="rgba(0,0,0,0.85)" />
        )}
      </g>
    );
  } else if (kind === "mac") {
    const w = 84, h = 56, r = 5.5, bw = 98, bh = 7.5;
    const top = 50 - (h + 3.5 + bh) / 2, left = (100 - w) / 2, bleft = (100 - bw) / 2;
    body = (
      <g>
        <rect x={left} y={top} width={w} height={h} rx={r} fill="#191C23" stroke="rgba(255,255,255,0.16)" strokeWidth={0.7} />
        {screen(left + 3.5, top + 3.5, w - 7, h - 7, r * 0.5)}
        {/* 底座：比屏幕盖宽一点 */}
        <linearGradient id={`${gid}-base`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#515A6B" />
          <stop offset="1" stopColor="#2B303B" />
        </linearGradient>
        <rect x={bleft} y={top + h + 3.5} width={bw} height={bh} rx={3} fill={`url(#${gid}-base)`} />
        <rect x={50 - 8} y={top + h + 4.4} width={16} height={1.8} rx={0.9} fill="rgba(0,0,0,0.35)" />
      </g>
    );
  } else {
    // Windows / Linux 显示器；系统不明时不给支架（不假装是某个系统）
    const stand = kind !== "unknown";
    const w = 84, h = 54, r = 5, sw = 9, sh = 10, fw = 36, fh = 5.5;
    const total = stand ? h + sh + fh : h;
    const top = 50 - total / 2, left = (100 - w) / 2, footLeft = (100 - fw) / 2;
    body = (
      <g>
        <rect x={left} y={top} width={w} height={h} rx={r} fill="#16191F" stroke="rgba(255,255,255,0.16)" strokeWidth={0.7} />
        {screen(left + 3.5, top + 4.5, w - 7, h - 9, r * 0.45)}
        {stand && (
          <>
            <rect x={50 - sw / 2} y={top + h} width={sw} height={sh} fill="#2A2F3A" />
            <linearGradient id={`${gid}-foot`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="#3B424F" />
              <stop offset="1" stopColor="#22262F" />
            </linearGradient>
            <rect x={footLeft} y={top + h + sh} width={fw} height={fh} rx={2.5} fill={`url(#${gid}-foot)`} />
          </>
        )}
      </g>
    );
  }

  return (
    <svg width={size} height={size} viewBox="0 0 100 100" fill="none" aria-hidden>
      <defs>
        <linearGradient id={gid} x1="0" y1="1" x2="1" y2="0">
          <stop offset="0" stopColor={c1} />
          <stop offset="0.55" stopColor={c2} />
          <stop offset="1" stopColor={c3} />
        </linearGradient>
        <radialGradient id={sid} cx="0.26" cy="0.18" r="0.85">
          <stop offset="0" stopColor="rgba(255,255,255,0.22)" />
          <stop offset="1" stopColor="rgba(255,255,255,0)" />
        </radialGradient>
      </defs>
      {body}
    </svg>
  );
}
