// 内联线性图标（24×24，currentColor），不依赖任何图标库
//
// 造型基准：macOS「玻璃」那套（SF Symbols，regular 字重）。三端（macOS / Windows / Linux，含 Web 端）
// 共用这一份 SVG，所以蓝本只有一套：线条走 1.7、端点圆头、图形撑满 24 网格但留 3 上下呼吸位，
// 与原生控件的系统符号在同一个视觉尺度上。新增图标请照 SF Symbol 的造型画，不要引入别的图标库。
import { useId } from "react";
import type { SVGProps } from "react";

type P = SVGProps<SVGSVGElement> & { size?: number };

// `sym`：这颗图标对应的 SF Symbol 名。macOS 个别处仍走原生绘制（见 lib/nativeBar.ts），
// 原生那边认不出网页的 path，只能按名字取系统符号；data-sym 就是给它的暗号。
type IconP = P & { sym?: string };

function base({ size = 18, sym, ...rest }: IconP, children: React.ReactNode) {
  return (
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
      data-sym={sym}
      {...rest}
    >
      {children}
    </svg>
  );
}

export const IconPlus = (p: P) => base({ sym: "plus", ...p }, <path d="M12 5.4v13.2M5.4 12h13.2" />);
/** 鼠标（鼠标菜单：自动模式） */
export const IconMouse = (p: P) =>
  base(
    { sym: "computermouse", ...p },
    <>
      <rect x="7.2" y="3" width="9.6" height="18" rx="4.8" />
      <path d="M12 6.6v3.6" />
    </>,
  );
/** 指针箭头（鼠标菜单：桌面模式） */
export const IconPointer = (p: P) =>
  base({ sym: "cursorarrow", ...p }, <path d="M6.6 3.6v13.8l3.4-3.4 2.2 5.3 2.4-1.1-2.2-5.1h4.4z" />);
/** 手柄（鼠标菜单：游戏模式） */
export const IconGamepad = (p: P) =>
  base(
    { sym: "gamecontroller", ...p },
    <>
      <path d="M7.6 7.2h8.8a4.4 4.4 0 0 1 4.3 5.2l-.9 4.2a2.2 2.2 0 0 1-3.9 1L14.4 16H9.6l-1.5 1.6a2.2 2.2 0 0 1-3.9-1l-.9-4.2a4.4 4.4 0 0 1 4.3-5.2z" />
      <path d="M8.2 10.4v3.2M6.6 12h3.2" />
      <path d="M15.6 10.8h.01M17.2 12.6h.01" />
    </>,
  );
/** 触摸板（触摸方式：手指滑，画面上画的指针跟着走） */
export const IconTrackpad = (p: P) =>
  base(
    { sym: "rectangle.and.hand.point.up.left", ...p },
    <>
      <rect x="3.2" y="4.2" width="17.6" height="15.6" rx="3.2" />
      <path d="M10.6 12.6V9.2a1.3 1.3 0 0 1 2.6 0v3.4" />
      <path d="M13.2 12.4a1.2 1.2 0 0 1 2.4 0v2.6a3.6 3.6 0 0 1-3.6 3.6h-.9a2.9 2.9 0 0 1-2.1-.9l-2-2.1a1.2 1.2 0 0 1 1.7-1.7l1.3 1.4" />
    </>,
  );
/** 手指点（触摸方式：手指按哪儿，指针就到哪儿） */
export const IconTouch = (p: P) =>
  base(
    { sym: "hand.tap", ...p },
    <>
      <path d="M9.4 11.2V5.4a1.5 1.5 0 0 1 3 0v6" />
      <path d="M12.4 11.6v-1.4a1.4 1.4 0 0 1 2.8 0v2.3" />
      <path d="M15.2 12.3a1.4 1.4 0 0 1 2.8 0v3.3a5.2 5.2 0 0 1-5.2 5.2h-1a4.9 4.9 0 0 1-3.5-1.4l-2.9-3a1.5 1.5 0 0 1 2.1-2.1l1.8 1.8" />
    </>,
  );
export const IconGrid = (p: P) =>
  base(
    { sym: "square.grid.2x2", ...p },
    <>
      <rect x="3.4" y="3.4" width="7.6" height="7.6" rx="1.9" />
      <rect x="13" y="3.4" width="7.6" height="7.6" rx="1.9" />
      <rect x="3.4" y="13" width="7.6" height="7.6" rx="1.9" />
      <rect x="13" y="13" width="7.6" height="7.6" rx="1.9" />
    </>,
  );
export const IconMonitor = (p: P) =>
  base(
    { sym: "display", ...p },
    <>
      <rect x="2.6" y="3.8" width="18.8" height="12.4" rx="2" />
      <path d="M12 16.2v2M8.6 20.2h6.8" />
    </>,
  );
export const IconClose = (p: P) => base({ sym: "xmark", ...p }, <path d="M6.2 6.2l11.6 11.6M17.8 6.2L6.2 17.8" />);
/** 放到单独的窗口里（弹出窗口） */
export const IconPopOut = (p: P) =>
  base(
    { sym: "arrow.up.right.square", ...p },
    <>
      <path d="M13.4 4.5H6.7a2.2 2.2 0 0 0-2.2 2.2v10.6a2.2 2.2 0 0 0 2.2 2.2h10.6a2.2 2.2 0 0 0 2.2-2.2V10.6" />
      <path d="M13.8 4.5h5.7v5.7M19.3 4.7l-7.1 7.1" />
    </>,
  );
/** 放回主窗口 */
export const IconPopIn = (p: P) =>
  base(
    { sym: "rectangle.portrait.and.arrow.right", ...p },
    <>
      <path d="M13.2 3.6H6.6a2.2 2.2 0 0 0-2.2 2.2v12.4a2.2 2.2 0 0 0 2.2 2.2h6.6" />
      <path d="M12.4 12h7.6M17.2 9.2l2.8 2.8-2.8 2.8" />
    </>,
  );
export const IconSliders = (p: P) =>
  base(
    { sym: "slider.horizontal.3", ...p },
    <>
      <path d="M3.6 6.9h9.9M18.1 6.9h2.3" />
      <circle cx="15.8" cy="6.9" r="2.2" />
      <path d="M3.6 12h16.8" />
      <path d="M3.6 17.1h2.3M10.5 17.1h9.9" />
      <circle cx="8.2" cy="17.1" r="2.2" />
    </>,
  );
/** 声音与画质（合成的一颗按钮，iOS / 安卓那边也是这一颗 sparkles.tv）。
 *  形态：完整的电视外框 + 底座横线，框内**一大一小两颗四角星** —— 大星在右、缩小的一颗在左，
 *  跟 SF sparkles.tv 一样是「星群」而不是单颗星。
 *  布局按威总的说法：原来那颗星整体往右移，左边补一颗同曲线缩小版的。
 *  描边风格（线宽 1.7 会把两颗星的轮廓各撑粗一圈），照抄填充量值必然粘成一团，
 *  所以两星中心横向拉开约 10.7 个单位（几乎贴着框的左右内壁）、小星取大星半径的四成 ——
 *  真实 17px 下两颗星才分得开、不会糊成一团。 */
export const IconSparklesTV = (p: P) =>
  base(
    { sym: "sparkles.tv", ...p },
    <>
      {/* 电视：外框 + 底座 */}
      <rect x="1.5" y="4" width="21" height="12.6" rx="1.9" />
      <path d="M8 18.7h8" />
      {/* 大星：半径 3.05，用威总在对比图里选定的这套曲线（右上尖起笔、四条边带一点向心的弧度） */}
      <path d="M15.4 6.6c.58 2.07 .99 2.47 3.05 3.05-2.07.58-2.47.99-3.05 3.05-.58-2.07-.99-2.47-3.05-3.05 2.07-.58 2.47-.99 3.05-3.05z" />
      {/* 小星：同一套曲线缩到半径 1.15（约大星的 0.38），圆心 (6.6, 10.55)，补在大星左下方。
          描边会把两颗星各撑粗 1.7，两星圆心拉开 8.8 个单位，17px 下才留得下空隙 */}
      <path d="M6.6 9.4c.22 .78 .37 .93 1.15 1.15-.78.22-.93.37-1.15 1.15-.22-.78-.37-.93-1.15-1.15 .78-.22 .93-.37 1.15-1.15z" />
    </>,
  );
export const IconKeyboard = (p: P) =>
  base(
    { sym: "keyboard", ...p },
    <>
      <rect x="2.4" y="5.6" width="19.2" height="12.8" rx="2.4" />
      <path d="M7 9.4h.01M10.2 9.4h.01M13.6 9.4h.01M16.8 9.4h.01M6.4 12.4h.01M9.6 12.4h.01M12.8 12.4h.01M16 12.4h.01M18.6 12.4h.01M8.4 15.4h7.2" />
    </>,
  );
/** 打字：触摸屏上叫出软键盘 */
export const IconType = (p: P) =>
  base(
    { sym: "textformat", ...p },
    <>
      <path d="M5.4 19.4L11.4 5.2h1.2l6 14.2" />
      <path d="M8 14.4h8" />
    </>,
  );
export const IconClipboard = (p: P) =>
  base(
    { sym: "doc.on.clipboard", ...p },
    <>
      <rect x="4.8" y="4.8" width="13" height="16" rx="2.2" />
      <path d="M8.6 4.8V4c0-.7.5-1.2 1.2-1.2h3.4c.7 0 1.2.5 1.2 1.2v.8" />
      <path d="M8.2 20.8h7.6a2.2 2.2 0 0 0 2.2-2.2V7.4" />
    </>,
  );
export const IconVolume = (p: P) =>
  base(
    { sym: "speaker.wave.2", ...p },
    <>
      <path d="M4.2 9.4h3.4l4.6-3.8v12.8l-4.6-3.8H4.2z" />
      <path d="M15.6 9.4a4 4 0 0 1 0 5.2M18.2 7a7.4 7.4 0 0 1 0 10" />
    </>,
  );
export const IconVolumeOff = (p: P) =>
  base(
    { sym: "speaker.slash", ...p },
    <>
      <path d="M4.2 9.4h3.4l4.6-3.8v12.8l-4.6-3.8H4.2z" />
      <path d="M15 9.6a4 4 0 0 1 1.6 2.4M18.2 7.2a7.2 7.2 0 0 1 1.4 2.4M4.6 4.6l14.8 14.8" />
    </>,
  );
/** 麦克风（把本机的麦克风发给对方） */
export const IconMic = (p: P) =>
  base(
    { sym: "mic", ...p },
    <>
      <rect x="9.4" y="2.6" width="5.2" height="11.6" rx="2.6" />
      <path d="M5.6 11.6a6.4 6.4 0 0 0 12.8 0M12 18.2v2.4M8.8 20.6h6.4" />
    </>,
  );
export const IconMicOff = (p: P) =>
  base(
    { sym: "mic.slash", ...p },
    <>
      <path d="M14.8 10.4V5.6a2.8 2.8 0 0 0-5.4-1M9.2 9.2v1.6a2.8 2.8 0 0 0 4.2 2.5" />
      <path d="M5.8 11.4a6.2 6.2 0 0 0 9.8 5M18.2 11.4v0M12 17.6v3M8.8 20.6h6.4" />
      <path d="M4.4 4.4l15.2 15.2" />
    </>,
  );
/** 锁（远程解锁屏幕） */
export const IconLock = (p: P) =>
  base(
    { sym: "lock", ...p },
    <>
      <rect x="4.8" y="10.4" width="14.4" height="9.8" rx="2.2" />
      <path d="M8.2 10.4V7.6a3.8 3.8 0 1 1 7.6 0v2.8" />
    </>,
  );
/** 盾牌里一个勾（防窥模式开着：对方的屏幕看不到）——造型与原生 checkmark.shield 一致 */
export const IconShield = (p: P) =>
  base(
    { sym: "checkmark.shield", ...p },
    <>
      <path d="M12 3.3c2.3 1 4.6 1.8 6.9 2.5v5.4c0 4.4-2.9 8.1-6.9 9.4-4-1.3-6.9-5-6.9-9.4V5.8c2.3-.7 4.6-1.5 6.9-2.5z" />
      <path d="M8.8 11.8l2.2 2.3 4.2-4.4" />
    </>,
  );
/** 空的盾牌（防窥模式关着） */
export const IconShieldOff = (p: P) =>
  base(
    { sym: "shield.slash", ...p },
    <>
      <path d="M12 3.3c2.3 1 4.6 1.8 6.9 2.5v5.4c0 4.4-2.9 8.1-6.9 9.4-4-1.3-6.9-5-6.9-9.4V5.8c2.3-.7 4.6-1.5 6.9-2.5z" />
      <path d="M4.6 4.4l14.8 14.8" />
    </>,
  );
/** 全屏：两个对角箭头朝外 */
export const IconExpand = (p: P) =>
  base(
    { sym: "arrow.up.left.and.arrow.down.right", ...p },
    <>
      <path d="M9.4 9.4L4.2 4.2M4.2 8.9V4.2h4.7" />
      <path d="M14.6 14.6l5.2 5.2M19.8 15.1v4.7h-4.7" />
    </>,
  );
/** 退出全屏：两个对角箭头朝内 */
export const IconShrink = (p: P) =>
  base(
    { sym: "arrow.down.right.and.arrow.up.left", ...p },
    <>
      <path d="M4.2 4.2l5.2 5.2M4.5 9.4h4.9V4.5" />
      <path d="M19.8 19.8l-5.2-5.2M19.5 14.6h-4.9v4.9" />
    </>,
  );
export const IconPower = (p: P) =>
  base(
    { sym: "power", ...p },
    <>
      <path d="M12 3.4v8.2" />
      <path d="M6.7 7a7.6 7.6 0 1 0 10.6 0" />
    </>,
  );
/** 离开这台机器（电源菜单：断开连接） */
export const IconLogout = (p: P) =>
  base(
    { sym: "rectangle.portrait.and.arrow.right", ...p },
    <>
      <path d="M13.6 3.6H6.6a2.2 2.2 0 0 0-2.2 2.2v12.4a2.2 2.2 0 0 0 2.2 2.2h7" />
      <path d="M12.4 12h7.6M17.2 9.2l2.8 2.8-2.8 2.8" />
    </>,
  );
/** 下载（有可用更新时那颗按钮上的图标） */
export const IconDown = (p: P) =>
  base(
    { sym: "arrow.down.circle", ...p },
    <>
      <path d="M12 4.6v11.2" />
      <path d="M7.2 11.2L12 16l4.8-4.8" />
      <path d="M5 19.4h14" />
    </>,
  );
export const IconRefresh = (p: P) =>
  base(
    { sym: "arrow.clockwise", ...p },
    <>
      <path d="M19.4 12a7.4 7.4 0 1 1-2.2-5.3" />
      <path d="M17.2 2.9v3.6h3.6" />
    </>,
  );
export const IconChevron = (p: P) => base({ sym: "chevron.right", ...p }, <path d="M9.4 5.8l6.2 6.2-6.2 6.2" />);
/** 悬浮球里的四个点 */
export const IconOrb = (p: P) =>
  base(
    p,
    <g fill="currentColor" stroke="none">
      <circle cx="9" cy="9" r="1.9" />
      <circle cx="15" cy="9" r="1.9" />
      <circle cx="9" cy="15" r="1.9" />
      <circle cx="15" cy="15" r="1.9" />
    </g>,
  );
/** 只看画面（专注模式）：就是「窗口」那个框去掉上方标题栏，再整体压扁一截 —— 一块矮而宽的矩形，
 *  和窗口模式（带标题栏 + 红绿灯）一眼分得开。 */
export const IconCompact = (p: P) =>
  base({ sym: "arrow.down.right.and.arrow.up.left", ...p }, <rect x="3.2" y="6.4" width="17.6" height="11.2" rx="2.2" />);
/** 窗口模式：macOS 那种「窗口」—— 一整块圆角矩形 + 标题栏 + 两颗红绿灯 */
export const IconRestoreBar = (p: P) =>
  base(
    { sym: "macwindow", ...p },
    <>
      <rect x="3.2" y="4.2" width="17.6" height="15.6" rx="2.4" />
      <path d="M3.2 9h17.6" />
      <circle cx="6.4" cy="6.6" r=".95" fill="currentColor" stroke="none" />
      <circle cx="9.2" cy="6.6" r=".95" fill="currentColor" stroke="none" />
    </>,
  );
/** 抓手（专注模式：按住拖窗口） */
export const IconGrip = (p: P) =>
  base(
    { sym: "circle.grid.2x2", ...p },
    <g fill="currentColor" stroke="none">
      <circle cx="9.2" cy="6.8" r="1.55" />
      <circle cx="14.8" cy="6.8" r="1.55" />
      <circle cx="9.2" cy="12" r="1.55" />
      <circle cx="14.8" cy="12" r="1.55" />
      <circle cx="9.2" cy="17.2" r="1.55" />
      <circle cx="14.8" cy="17.2" r="1.55" />
    </g>,
  );
export const IconSwap = (p: P) =>
  base(
    { sym: "arrow.left.arrow.right", ...p },
    <>
      <path d="M3.8 8.8h15.4M16 5.6l3.2 3.2-3.2 3.2" />
      <path d="M20.2 15.2H4.8M8 12l-3.2 3.2L8 18.4" />
    </>,
  );
export const IconFit = (p: P) =>
  base(
    p,
    <>
      <rect x="3.2" y="5.2" width="17.6" height="13.6" rx="2.2" />
      <path d="M8 12h8M10 10l-2 2 2 2M14 10l2 2-2 2" />
    </>,
  );
export const IconBolt = (p: P) => base({ sym: "bolt", ...p }, <path d="M13.4 2.8L4.6 13.6h6.6l-1 7.6 9.2-11h-6.8z" />);
export const IconCpu = (p: P) =>
  base(
    { sym: "cpu", ...p },
    <>
      <rect x="6.2" y="6.2" width="11.6" height="11.6" rx="2.2" />
      <path d="M9.4 2.8v3.4M14.6 2.8v3.4M9.4 17.8v3.4M14.6 17.8v3.4M2.8 9.4h3.4M2.8 14.6h3.4M17.8 9.4h3.4M17.8 14.6h3.4" />
    </>,
  );
/** 说明（ⓘ）：鼠标停在上面看详细说明 */
export const IconInfo = (p: P) =>
  base(
    { sym: "info.circle", ...p },
    <>
      <circle cx="12" cy="12" r="8.8" />
      <path d="M12 11.2v5.4M12 7.6h.01" />
    </>,
  );
export const IconWarn = (p: P) =>
  base(
    { sym: "exclamationmark.triangle", ...p },
    <>
      <path d="M12 3.6l9.2 16.6H2.8z" />
      <path d="M12 10v4.6M12 17.6h.01" />
    </>,
  );
export const IconHistory = (p: P) =>
  base(
    { sym: "clock.arrow.circlepath", ...p },
    <>
      <path d="M3.6 12a8.4 8.4 0 1 0 2.5-6" />
      <path d="M3.4 4v4.2h4.2" />
      <path d="M12 7.4V12l3 2" />
    </>,
  );
export const IconArrowRight = (p: P) =>
  base({ sym: "arrow.right", ...p }, <path d="M4.6 12h14.6M13.6 6.4L19.2 12l-5.6 5.6" />);
export const IconPencil = (p: P) =>
  base(
    { sym: "pencil", ...p },
    <>
      <path d="M4.6 19.4l.9-4L15.6 5.3a2.2 2.2 0 0 1 3.1 0l.1.1a2.2 2.2 0 0 1 0 3.1L8.6 19.4z" />
      <path d="M13.6 7.3l3.1 3.1" />
    </>,
  );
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
      <rect x="3.2" y="3.6" width="17.6" height="7" rx="2" />
      <rect x="3.2" y="13.4" width="17.6" height="7" rx="2" />
      <path d="M7.2 7.1h.01M7.2 16.9h.01M10.8 7.1h6.2M10.8 16.9h6.2" />
    </>,
  );
export const IconCopy = (p: P) =>
  base(
    { sym: "doc.on.doc", ...p },
    <>
      <rect x="8.4" y="8.4" width="12.2" height="12.2" rx="2.2" />
      <path d="M15.6 8.4V5.6a2.2 2.2 0 0 0-2.2-2.2H5.6a2.2 2.2 0 0 0-2.2 2.2v7.8a2.2 2.2 0 0 0 2.2 2.2h2.8" />
    </>,
  );
export const IconCheck = (p: P) => base({ sym: "checkmark", ...p }, <path d="M4.8 12.4l4.8 4.8L19.2 7.6" />);
export const IconSearch = (p: P) =>
  base(
    { sym: "magnifyingglass", ...p },
    <>
      <circle cx="10.8" cy="10.8" r="6.2" />
      <path d="M15.4 15.4l4.8 4.8" />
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
