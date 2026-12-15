// 音画同步（纯逻辑，便于单独测试）。
//
// 画面帧和声音包都带有被控端的采集时间，而且来自同一个时钟。对每条流测量
// "本地显示/听到的时刻 − 被控端采集时刻"（偏移），两台电脑之间未知的时钟差对两条流是一样的，
// 相减就抵消了，所以不需要对时：
//
// * 声音偏移 A：正在播放的采样被听到的本地时刻 − 它的采集时刻（抖动缓冲 + 网络 + 声卡输出）
// * 画面偏移 V：画面最早能显示的本地时刻 − 它的采集时刻（网络 + 解码 + 显示）
//
// 通常 A > V（声音要缓冲），于是把每一帧推迟到"采集时刻 + A"再显示；
// 如果画面反而更慢（带宽紧张、大关键帧），就让声音额外缓冲（extraMs）去等画面。
// 所有时间单位：毫秒，本地时间与 performance.now() 同一时基。

/** 画到 Canvas 之后到真正显示出来的平均时间（约半个刷新周期） */
export const DISPLAY_MS = 8;
/**
 * 画面最多推迟这么久（声音缓冲异常大时不跟）。
 * 必须容得下最大的缓冲档位（500 ms）加上自适应余量，否则高延迟档下画面会被这个上限截断、
 * 只能提前显示，音画差就露出来了。
 */
export const MAX_VIDEO_DELAY_MS = 1500;
/** 声音最多为画面额外等这么久（≥ 最大的缓冲档位；同理不能把档位钳掉） */
export const MAX_EXTRA_MS = 1200;
/**
 * 同步时声音至少多缓冲的档位（毫秒，0 = 关闭）。
 * 多缓冲一点就有余量吸收网络抖动：声音晚听到 B，画面 due 也跟着后移 B，音画仍然对齐，
 * 只是操作反馈变慢 B（用户已经接受这个延迟，见 SessionView 的音画同步开关）。
 * 上限 500 ms：再往上声音会被网络抖动反复抽干，实测断断续续，不作可选项。
 * 四档：关 / 120 / 300 / 500 —— 原来 80、150 两档和相邻档只差不到一帧的抖动余量，合并后挑起来更容易。
 */
export const BUFFER_LEVELS = [0, 120, 300, 500] as const;
/** 默认档位：120 ms */
export const DEFAULT_BUFFER_MS = 120;
/** 把任意值收成档位（设置里读出来的、旧版本存的、界面传错的值） */
export function clampBufferMs(ms: number): number {
  let best: number = BUFFER_LEVELS[0];
  for (const level of BUFFER_LEVELS) if (Math.abs(level - ms) < Math.abs(best - ms)) best = level;
  return Math.min(best, MAX_EXTRA_MS);
}
/** 统计画面偏移的时间窗口 */
const WINDOW_MS = 3_000;
/** 两次调整声音额外延迟的最短间隔 */
const UPDATE_MS = 2_000;
/** 画面比声音慢超过这个值才让声音等 */
const RAISE_MS = 15;
/** 声音多等了超过这个值才减少 */
const LOWER_MS = 30;
/** 声音偏移单次测量与当前值相差太大时直接采用（例如重新缓冲、静音后重新开始） */
const SNAP_MS = 40;

export interface AvSyncStats {
  /** 声音比画面晚多少（不做同步时的音画差；正数 = 声音晚）。还没测到时为 null */
  skewMs: number | null;
  /** 当前画面被推迟了多少 */
  videoDelayMs: number;
  /** 当前声音为等画面额外缓冲了多少 */
  extraMs: number;
}

function percentile(values: number[], p: number): number {
  const s = [...values].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(s.length * p))];
}

export class AvSync {
  /** 是否生效（由会话设置：用户打开了开关并且正在播放声音）。不生效时画面立即显示、声音不额外等待 */
  enabled = false;
  /** 声音额外延迟（已下发给播放器的值） */
  extraMs = 0;
  /**
   * 声音至少额外缓冲这么久（会话里的档位，见 BUFFER_LEVELS；只在 enabled 时生效）。
   * 它是 extraMs 的下限：声音多缓冲 B，画面 due 自然也跟着后移 B，音画差不变，
   * 而网络抖动时有 B 的余量可用（不足时 update 会照旧自适应抬高）。
   */
  bufferMs = 0;

  /** 声音偏移 A（平滑后） */
  private audio: number | null = null;
  /** 去掉额外延迟后的声音偏移 */
  private audioBase: number | null = null;
  /** 最近的画面偏移样本 */
  private video: { at: number; off: number }[] = [];
  private lastUpdate = -Infinity;
  private delayAvg = 0;

  /** 声音时钟报告：被控端 `hostUs` 采集的声音在本地 `localMs` 被听到。`appliedMs` = 已生效的额外延迟 */
  onAudioClock(hostUs: number, localMs: number, appliedMs: number) {
    // 平滑的是去掉额外延迟之后的偏移：延迟本身变了（例如换缓冲档位）是立刻生效的，
    // 对齐不该跟着慢慢飘过去（平滑它会让声音换档位后有几秒的错位）
    const base = localMs - hostUs / 1000 - appliedMs;
    if (this.audioBase === null || Math.abs(base - this.audioBase) > SNAP_MS) this.audioBase = base;
    else this.audioBase += (base - this.audioBase) * 0.1;
    this.audio = this.audioBase + appliedMs;
  }

  /**
   * 一帧画面到达。返回应当送去解码的本地时刻（不晚于 `arrivalMs` 表示立即解码）。
   * `decodeMs` = 当前平均解码耗时。
   */
  onVideo(hostUs: number, arrivalMs: number, decodeMs: number): number {
    const host = hostUs / 1000;
    const ready = arrivalMs + decodeMs + DISPLAY_MS;
    this.video.push({ at: arrivalMs, off: ready - host });
    while (this.video.length > 0 && this.video[0].at < arrivalMs - WINDOW_MS) this.video.shift();
    if (this.video.length > 600) this.video.shift();

    let due = arrivalMs;
    if (this.enabled && this.audio !== null) {
      due = host + this.audio - decodeMs - DISPLAY_MS;
      due = Math.min(Math.max(due, arrivalMs), arrivalMs + MAX_VIDEO_DELAY_MS);
    }
    this.delayAvg += (due - arrivalMs - this.delayAvg) * 0.1;
    return due;
  }

  /** 换缓冲档位：下一帧起就按新下限算（不用等下一次调整窗口） */
  setBufferMs(ms: number) {
    const next = Math.min(Math.max(Math.round(ms), 0), MAX_EXTRA_MS);
    if (next === this.bufferMs) return;
    this.bufferMs = next;
    this.lastUpdate = -Infinity;
  }

  /** 定期调用。声音需要的额外延迟变化时返回新值，否则返回 null。 */
  update(nowMs: number): number | null {
    let next = this.extraMs;
    // 缓冲档位：打开同步时声音至少多等这么久（关掉时立即归零，不让缓冲留着）
    const floor = this.enabled ? this.bufferMs : 0;
    if (!this.enabled || this.audioBase === null) {
      next = 0;
    } else if (nowMs - this.lastUpdate >= UPDATE_MS && this.video.length >= 10) {
      // 画面偏移取 90 分位：偶尔一帧慢不至于让声音跟着等，持续慢才等
      const v = percentile(
        this.video.map((s) => s.off),
        0.9,
      );
      // 下限是缓冲档位：画面比声音快也至少多缓冲这么久（画面 due 跟着后移同样多，音画差不变）
      const want = Math.min(MAX_EXTRA_MS, Math.max(floor, v - this.audioBase));
      if (want > this.extraMs + RAISE_MS) next = Math.round(want + 5);
      else if (want < this.extraMs - LOWER_MS) next = Math.round(want > 0 ? want + 5 : 0);
    } else if (next < floor) {
      // 还没测够（或者刚换了档位）：先按档位缓冲，画面照样对齐
      next = floor;
    }
    if (next === this.extraMs) return null;
    this.lastUpdate = nowMs;
    this.extraMs = next;
    return next;
  }

  stats(): AvSyncStats {
    let skew: number | null = null;
    if (this.audioBase !== null && this.video.length > 0) {
      skew = this.audioBase - percentile(
        this.video.map((s) => s.off),
        0.5,
      );
    }
    return { skewMs: skew, videoDelayMs: Math.max(0, this.delayAvg), extraMs: this.extraMs };
  }

  /** 断线重连等：重新测量 */
  reset() {
    this.audio = null;
    this.audioBase = null;
    this.video = [];
    this.delayAvg = 0;
  }
}
