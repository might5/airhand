/** 弹出层底边离窗口底边至少留这么多 */
export const BOTTOM_MARGIN = 12;
/** 弹出层左右两边离窗口边缘至少留这么多 */
export const SIDE_MARGIN = 8;

/**
 * 把弹出层收进可视区域：算高度上限，横向超界就整体推回来。
 *
 * 竖向：`--pop-max-h`（CSS 里给内容多的弹出层做 max-height），底部尽量留出 BOTTOM_MARGIN。
 * 用 visualViewport 的高度而不是 window.innerHeight —— 手机浏览器（含全屏 / 专注模式下的
 * 网页控制台）地址栏、工具栏会盖住布局视口底部，按 innerHeight 算出来的上限会偏乐观。
 *
 * 横向：弹出层默认贴着按钮的右边（`.popover` 的 right:0）或左边（`.popover.left`）展开。
 * 手机竖屏时工具栏很窄，按钮常落在屏幕中间偏左，一块 392px 宽的面板从按钮往左铺就会跑到屏幕外；
 * 贴在窗口右边、又被 iOS 的 Home 指示条占掉一点时同理。这里先清掉上一次的偏移再量真实位置，
 * 超界就整体推回窗口内。
 *
 * 纯 DOM 操作、不依赖 React，方便直接用 headless 浏览器在真实样式下度量（见脚本 measure-popover）。
 */
export function fitPopover(el: HTMLElement, anchor: HTMLElement) {
  // offsetTop 是相对 .menu-anchor 的布局位置，不受弹出动画（translateY）影响；
  // 锚点用 getBoundingClientRect：全屏时悬浮工具栏是用 transform 放下来的
  const top = anchor.getBoundingClientRect().top + el.offsetTop;
  const vv = typeof window !== "undefined" ? window.visualViewport : null;
  const viewportBottom = vv ? vv.height + vv.offsetTop : window.innerHeight;
  const maxH = `${Math.max(160, Math.round(viewportBottom - top - BOTTOM_MARGIN))}px`;
  // 值没变就不写，避免 ResizeObserver 因为样式改动再次触发自己
  if (el.style.getPropertyValue("--pop-max-h") !== maxH) el.style.setProperty("--pop-max-h", maxH);

  // 先清掉上一次的横向偏移，量出来才是 CSS 给的默认位置（贴按钮右边 / 左边）
  el.style.removeProperty("left");
  el.style.removeProperty("right");
  const rect = el.getBoundingClientRect();
  const vw = document.documentElement.clientWidth || window.innerWidth;
  const leftEdge = vv ? vv.offsetLeft : 0;
  const minLeft = leftEdge + SIDE_MARGIN;
  const maxRight = leftEdge + (vv ? vv.width : vw) - SIDE_MARGIN;
  let shift = 0;
  // 比窗口还宽时怎么推都会出界（宽度由 CSS 的 max-width 兜底），这时坐标不再挪
  if (rect.width <= maxRight - minLeft) {
    if (rect.left < minLeft) shift = Math.round(minLeft - rect.left);
    else if (rect.right > maxRight) shift = Math.round(maxRight - rect.right);
  }
  if (shift !== 0) {
    el.style.left = `${el.offsetLeft + shift}px`;
    el.style.right = "auto";
  }
}
