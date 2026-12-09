// 悬浮球：专注模式下界面上唯一常驻的东西。点一下叫出工具栏，再点一下收起。
//
// 位置可以拖，拖过就记在本机（localStorage），下次打开还在那儿；窗口变小了会被拉回可视区。
// 拖动和点击靠位移区分：按下后移动超过 DRAG 才算拖，否则松手就是点击。
//
// 工具栏展开时球不待在自己记的位置，而是吸附到工具栏右端（同一行竖直居中）：
// 工具栏是浮在画面上的一整条，球被拖进它那一块就会被完全盖住、再也点不到。
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";
import { IconClose, IconOrb } from "./Icons";

const POS_KEY = "airhand.orb";
/** 球的直径、离窗口边缘至少留多少（和 styles.css 的 .orb 一致） */
const SIZE = 40;
const EDGE = 10;
/** 移动超过这么多像素才算拖动 */
const DRAG = 3;

type Pos = { x: number; y: number };

function load(): Pos | null {
  try {
    const raw = globalThis.localStorage?.getItem(POS_KEY);
    if (!raw) return null;
    const p = JSON.parse(raw) as Partial<Pos>;
    return typeof p?.x === "number" && typeof p?.y === "number" ? { x: p.x, y: p.y } : null;
  } catch {
    return null;
  }
}

function save(p: Pos) {
  try {
    globalThis.localStorage?.setItem(POS_KEY, JSON.stringify(p));
  } catch {
    // 存不了就只在这次有效
  }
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

  // 吸附到工具栏右端。量的是 offset*（布局位置，相对 .session-view，和球的 left/top 同一套坐标），
  // 不用 getBoundingClientRect：工具栏 reveal 时有 0.2s 的 translateY 过渡，量 rect 会拿到动画中间值，
  // 球会跟着飘一段。
  useLayoutEffect(() => {
    const bar = anchor?.current;
    if (!open || !bar) {
      setDock(null);
      return;
    }
    detached.current = false;
    const place = () => {
      if (detached.current) return;
      // 浮层工具栏是 left: 50% + translateX(-50%)：offsetLeft 是它的中心线，不是左边界
      const left = bar.offsetLeft - bar.offsetWidth / 2;
      const right = left + bar.offsetWidth;
      const GAP = 8;
      // 右侧还放得下一颗球就贴在同一行、竖直居中；窗口太窄（球会被挤出屏幕）就贴到工具栏右下角外侧
      const sameRow = right + GAP + SIZE <= window.innerWidth - 2;
      setDock(
        sameRow
          ? { x: right + GAP, y: bar.offsetTop + (bar.offsetHeight - SIZE) / 2 }
          : { x: Math.max(EDGE, right - SIZE - GAP), y: bar.offsetTop + bar.offsetHeight + GAP },
      );
    };
    place();
    // 窗口变宽变窄、工具栏折行 / 收起，都得重新算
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
        // 真拖起来了：脱离工具栏吸附，从当前视觉位置接着走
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

  return (
    <button
      ref={ref}
      className={`orb ${open ? "open" : ""} ${shown ? "placed" : ""} ${docked ? "docked" : ""}`}
      style={shown ? { left: shown.x, top: shown.y } : undefined}
      title={title}
      aria-label={title}
      aria-expanded={open}
      onPointerDown={press}
      // 按下时不抢走远程画面的键盘焦点
      onMouseDown={(e) => e.preventDefault()}
    >
      {open ? <IconClose size={17} /> : <IconOrb size={18} />}
    </button>
  );
}
