// 悬浮球：专注模式下界面上唯一常驻的东西。点一下叫出工具栏，再点一下收起。
//
// 位置可以拖，拖过就记在本机（见 lib/prefs.ts），下次打开还在那儿；窗口变小了会被拉回可视区。
// 拖动和点击靠位移区分：按下后移动超过 DRAG 才算拖，否则松手就是点击。
//
// 工具栏展开时球不待在自己记的位置，而是吸附到工具栏右端（同一行竖直居中）：
// 工具栏是浮在画面上的一整条，球被拖进它那一块就会被完全盖住、再也点不到。
// 工具栏的右边界会一直为它让出那一列（见 styles.css），所以二者始终是同一条横线。
//
// macOS 上球的材质由原生的玻璃视图给（NSGlassEffectView，macOS 26+，取不到退回
// NSVisualEffectView，见 src-tauri/src/glass.rs）：球上的图标也是原生用 SF Symbol 画的。
// 这颗元素只剩「占位 + 算位置」——位置报给 orb_sync，指针让给原生视图（.orb.native 让位）。
// 其他平台（以及原生建不出玻璃时）仍由网页自己画：实色圆 + 描边 + 投影。
import { invoke, isTauri } from "@tauri-apps/api/core";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";
import { OS } from "../lib/platform";
import { readPref, writePref } from "../lib/prefs";
import { IconClose, IconOrb } from "./Icons";

const POS_KEY = "airhand.orb";
/** 球的直径、离窗口边缘至少留多少（和 styles.css 的 .orb 一致） */
const SIZE = 40;
const EDGE = 12; // 和 styles.css 里 .orb 的 right/bottom 保持一致
/** 球和工具栏之间的间距（吸附时贴在栏右侧外面，不压在栏上） */
const GAP = 8;
/** 移动超过这么多像素才算拖动 */
const DRAG = 3;
/** 原生玻璃球总开关（后端见 src-tauri/src/glass.rs，lib.rs 里对应 `glass::init`）。
 *  开着：macOS 上球由原生的玻璃视图画，网页只报位置、让位（材质见 styles.css 的 .orb.native）；
 *  关掉：球回到网页自己画的实色圆。球上只有一颗图标、由原生画，不存在「玻璃盖住网页文字」
 *  的问题，所以这里可以放心打开。 */
const GLASS_ENABLED = true;
/** macOS 桌面版：球由原生玻璃视图画，网页只算位置 */
const NATIVE_ORB = GLASS_ENABLED && isTauri() && OS === "mac";

type Pos = { x: number; y: number };

// 存本机：桌面版 prefs.json、网页版 localStorage（见 lib/prefs.ts）
function load(): Pos | null {
  const raw = readPref(POS_KEY);
  if (!raw) return null;
  try {
    const p = JSON.parse(raw) as Partial<Pos>;
    return typeof p?.x === "number" && typeof p?.y === "number" ? { x: p.x, y: p.y } : null;
  } catch {
    return null;
  }
}

function save(p: Pos) {
  writePref(POS_KEY, JSON.stringify(p));
}

/** 别让它跑到窗口外面去（也不压住边缘） */
const within = (v: number, max: number) => Math.max(EDGE, Math.min(v, max - SIZE - EDGE));

export function FloatingBall({
  open,
  onToggle,
  title,
  anchor,
}: {
  /** 工具栏正开着 */
  open: boolean;
  onToggle: () => void;
  title: string;
  /** 浮层工具栏（.toolbar）。开着的时候球吸附到它右端 */
  anchor?: RefObject<HTMLElement | null>;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  const [pos, setPos] = useState<Pos | null>(load);
  const at = useRef<Pos | null>(pos);
  /** 吸附位置：只在工具栏开着时有值 */
  const [dock, setDock] = useState<Pos | null>(null);
  /** 开着的时候用户又把球拖走了：这次展开就不再吸附 */
  const detached = useRef(false);

  const move = (p: Pos) => {
    at.current = p;
    setPos(p);
  };

  // 吸附到工具栏右端。竖直方向量 offset*（布局位置，相对 .session-view，和球的 left/top 同一套坐标），
  // 不用 getBoundingClientRect：工具栏 reveal 时有 0.2s 的 translateY 过渡，量 rect 会拿到动画中间值，
  // 球会跟着飘一段。
  // 横向反过来必须量 rect：三个模式的栏都用 `left: 50% + translateX(-50%)` 居中，
  // offsetLeft 拿到的是「包含块的一半」（布局位置），不含 translate 的 -50%，
  // 于是 offsetLeft + offsetWidth 会比真实右边界多出半个栏宽，球被算到窗口外面去（专注模式球消失的原因）。
  // 展开动画只做竖直方向，横向 rect 一直是最终值，可以放心用。
  useLayoutEffect(() => {
    const bar = anchor?.current;
    if (!open || !bar) {
      setDock(null);
      return;
    }
    detached.current = false;
    const place = () => {
      if (detached.current) return;
      // 专注模式的工具栏和全屏、窗口模式一样长（居中的同一条公式，见 styles.css），
      // 右边界为球留出了 60 宽的一列：球吸附在栏的**右侧外面**（0.4.7 的行为），
      // 不是压在栏里。栏右 + GAP 起算，球右边缘正好落在距窗口右 EDGE 处。
      const host = (bar.offsetParent as HTMLElement | null)?.getBoundingClientRect();
      const rect = bar.getBoundingClientRect();
      const right = rect.right - (host?.left ?? 0);
      setDock({
        x: Math.max(
          EDGE,
          Math.min(right + GAP, window.innerWidth - SIZE - EDGE),
        ),
        y: bar.offsetTop + (bar.offsetHeight - SIZE) / 2,
      });
    };
    place();
    // 窗口变宽变窄、工具栏内容变化，都得重新算
    const ro = new ResizeObserver(place);
    ro.observe(bar);
    window.addEventListener("resize", place);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", place);
    };
  }, [open, anchor]);

  // 窗口大小变了：位置还在记录里，但要保证看得见
  useEffect(() => {
    const fit = () => {
      const p = at.current;
      if (!p) return;
      const next = { x: within(p.x, window.innerWidth), y: within(p.y, window.innerHeight) };
      if (next.x !== p.x || next.y !== p.y) move(next);
    };
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, []);

  const press = (e: ReactPointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    const el = e.currentTarget;
    const r = el.getBoundingClientRect();
    const start = { x: e.clientX, y: e.clientY, left: r.left, top: r.top };
    let dragged = false;
    el.setPointerCapture(e.pointerId);
    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - start.x;
      const dy = ev.clientY - start.y;
      if (!dragged && Math.abs(dx) < DRAG && Math.abs(dy) < DRAG) return;
      if (!dragged) {
        // 真拖起来了：脱离工具栏吸附，从当前视觉位置接着走。菜单也跟着回到原本的居中
        detached.current = true;
        setDock(null);
      }
      dragged = true;
      move({ x: within(start.left + dx, window.innerWidth), y: within(start.top + dy, window.innerHeight) });
    };
    const onUp = () => {
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("pointerup", onUp);
      el.removeEventListener("pointercancel", onUp);
      if (dragged) {
        if (at.current) save(at.current);
      } else {
        onToggle();
      }
    };
    el.addEventListener("pointermove", onMove);
    el.addEventListener("pointerup", onUp);
    el.addEventListener("pointercancel", onUp);
  };

  // 工具栏开着就待在吸附点，收起 / 被拖走就回到自己记的位置（没记过就是右下角，靠 CSS 的 right/bottom）
  const docked = open && dock !== null;
  const shown = docked ? dock : pos;

  // ── macOS：把位置报给原生玻璃球，并接收原生的点击 / 拖动回调 ──
  // 网页坐标相对 .session-view（球的 offsetParent），原生要的是窗口坐标，加上包含块偏移。
  const report = useRef<() => void>(() => {});
  report.current = () => {
    if (!NATIVE_ORB) return;
    const host = ref.current?.parentElement?.getBoundingClientRect();
    const x = shown ? (host?.left ?? 0) + shown.x : window.innerWidth - SIZE - EDGE;
    const y = shown ? (host?.top ?? 0) + shown.y : window.innerHeight - SIZE - EDGE;
    void showOrb(x, y, open);
  };
  // 点击回调（原生那颗球被点 / 网页那颗球被点）。父组件传下来的 onToggle 每次重渲染都是新函数，
  // 挂到 ref 上，下面那两个 effect 才能只依赖真正该依赖的东西，不会一重渲染就把球收掉。
  const toggleRef = useRef(onToggle);
  toggleRef.current = onToggle;

  useLayoutEffect(() => {
    report.current();
  }, [shown?.x, shown?.y, open]);

  useEffect(() => {
    if (!NATIVE_ORB) return;
    const fit = () => report.current();
    window.addEventListener("resize", fit);
    // 回调走 ref：父组件（SessionView）每次重渲染都会传一个新箭头函数进来，直接依赖 onToggle 的话
    // 这个 effect 会跟着重跑——而它的清理函数会把原生那颗球 **藏起来**（invokeOrbSync visible=false）。
    // 于是专注模式里每来一帧统计（帧率 / 延迟都在刷）球就被藏一次，而回写位置的那条 layout effect
    // 依赖只有 shown.x / shown.y / open，不会跟着跑，球就再也不出来：画面只剩对方桌面，
    // 没有任何按钮能叫回工具栏，只能关窗口（用户报的「悬浮球消失了，开了专注模式就回不去」）。
    // 现在 effect 只在挂载 / 卸载时跑一次，清理函数只在真正卸载时收球。
    const click = () => toggleRef.current();
    const moved = (wx: number, wy: number) => {
      const host = ref.current?.parentElement?.getBoundingClientRect();
      // 球已经在原生那边挪到新位置了：这次展开不再吸附，位置记在本机
      detached.current = true;
      setDock(null);
      const p = {
        x: within(wx - (host?.left ?? 0), window.innerWidth),
        y: within(wy - (host?.top ?? 0), window.innerHeight),
      };
      move(p);
      save(p);
    };
    const w = window as unknown as Record<string, unknown>;
    w.__airhandOrbClick = click;
    w.__airhandOrbMoved = moved;
    return () => {
      window.removeEventListener("resize", fit);
      delete w.__airhandOrbClick;
      delete w.__airhandOrbMoved;
      // 切出专注模式 / 关窗：原生那颗球一起收掉。走 hideOrb（延迟 + 对代次），
      // 免得这次收球跑赢紧接着的那次「显示」，把球永久藏住。
      hideOrb();
    };
  }, []);

  return (
    <button
      ref={ref}
      className={`orb ${open ? "open" : ""} ${shown ? "placed" : ""} ${docked ? "docked" : ""} ${
        NATIVE_ORB ? "native" : ""
      }`}
      style={shown ? { left: shown.x, top: shown.y } : undefined}
      title={title}
      aria-label={title}
      aria-expanded={open}
      // 原生球自己处理鼠标；这里只剩占位，别让它挡住画面
      onPointerDown={NATIVE_ORB ? undefined : press}
      // 按下时不抢走远程画面的键盘焦点
      onMouseDown={(e) => e.preventDefault()}
      tabIndex={NATIVE_ORB ? -1 : undefined}
      aria-hidden={NATIVE_ORB || undefined}
    >
      {NATIVE_ORB ? null : open ? <IconClose size={17} /> : <IconOrb size={18} />}
    </button>
  );
}

/** 报位置给原生玻璃球（见 src-tauri/src/glass.rs）。
 *  每条报文带一代（gen）：收球（visible=false）是异步 invoke，可能晚于随后那次「显示」才到原生，
 *  把刚露头的球又藏回去（专注模式开关、窗口尺寸变化都会让这个组件卸载再挂载）。收球前对一下代次，
 *  只有还是最后一代才真的收 —— 否则球会一直藏着，画面上再没有任何东西能叫回工具栏。 */
let orbGen = 0;

async function invokeOrbSync(x: number, y: number, open: boolean, visible: boolean) {
  try {
    await invoke("orb_sync", { x, y, size: SIZE, open, visible });
  } catch {
    // 老版本 / 非 macOS：没有这个命令，网页自己画
  }
}

/** 显示球：代次 +1，任何更早排队的「收球」都作废 */
function showOrb(x: number, y: number, open: boolean) {
  orbGen += 1;
  void invokeOrbSync(x, y, open, true);
}

/** 收球：延迟一小段，期间又有显示报文就不收（见 orbGen 注释） */
function hideOrb() {
  const my = orbGen;
  setTimeout(() => {
    if (my === orbGen) void invokeOrbSync(0, 0, false, false);
  }, 150);
}
