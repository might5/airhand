// "我的设备"的列表操作（纯函数）。保存在 config.toml 的 [[device]] 里（见 Rust 端 devices.rs），
// 每次变化都把整个列表交给 api.saveDevices（见 actions.ts）。
import type { MouseMode, QualitySettings, ResumeToken, SavedDevice } from "./api";

/** 最多保存多少台（与 Rust 端 devices::MAX 相同） */
export const MAX_DEVICES = 50;

/** 控制码显示成 "123 456"（配对码也一样：看着方便，见下面的 digitsOf） */
export const fmtCode = (code: string) => (code.length === 6 ? `${code.slice(0, 3)} ${code.slice(3)}` : code);

/**
 * `fmtCode` 的反面：`123 456` → `123456`。
 *
 * 只有**显示**的时候才断开，粘贴出去、发给别人、交给后端的都是纯数字，带个空格只是添乱
 */
export const digitsOf = (code: string) => code.replace(/\s+/g, "");

/** 控制码填全了没有：6 位数字，首位不是 0（和「新建连接」的按钮用的是同一个规则） */
export const codeComplete = (code: string) => /^\d{6}$/.test(code) && code[0] !== "0";

/**
 * 能不能开始连接：按地址直连看地址（`code` 可以空着，对方记着这台控制端就不用控制码），
 * 按控制码连要看控制码填全了没有
 */
export const canConnect = (code: string, direct?: string | null) =>
  !!(direct ?? "").trim() || codeComplete(code);

/** 显示的名字：自己起的名字 > 对方的设备名 > 控制码 > 直连地址 */
export const deviceTitle = (d: SavedDevice) =>
  d.alias?.trim() || d.name.trim() || fmtCode(d.code) || (d.address ?? "").trim();

/**
 * 认一台设备用什么：有控制码按控制码，没有的按直连地址（按地址连过、已经配对过的设备不用控制码）。
 * 和 Rust 端 `devices::key_of` 是同一个规则
 */
export const deviceKey = (d: Pick<SavedDevice, "code" | "address">) => {
  const code = d.code.trim();
  return code || `addr:${(d.address ?? "").trim()}`;
};

/** 指一台设备：控制码（老调用），或者控制码 + 直连地址（直连的设备可能没有控制码） */
export type DeviceRef = string | { code?: string | null; address?: string | null };

/** 这台设备是不是 `ref` 说的那台：控制码对得上，或者地址对得上 */
export function isDevice(d: SavedDevice, ref: DeviceRef): boolean {
  if (typeof ref === "string") return d.code === ref;
  const code = (ref.code ?? "").trim();
  const address = (ref.address ?? "").trim();
  if (code && d.code === code) return true;
  return !!address && (d.address ?? "").trim() === address;
}

/** 在列表里找这台设备（先按控制码，没有再按直连地址） */
export const findDevice = (list: SavedDevice[], ref: DeviceRef) => list.find((d) => isDevice(d, ref));

/** 最近连过的在前面 */
export const sortDevices = (list: SavedDevice[]) => [...list].sort((a, b) => b.lastUsed - a.lastUsed);

/**
 * 连上了：记下（或更新）这台电脑。自己起的名字保留，对方的名字、系统、凭证、画质、鼠标模式用这次的。
 * `seen.address`：按地址直连时的地址（记下来以后在列表里按它找到这台）
 */
export function remember(
  list: SavedDevice[],
  seen: {
    code: string;
    address?: string | null;
    name: string;
    os: string;
    resume: ResumeToken | null;
    quality: QualitySettings | null;
    hostKey?: string | null;
    mouse?: MouseMode | null;
    swapCtrlCommand?: boolean;
  },
  now: number,
): SavedDevice[] {
  const old = findDevice(list, seen);
  const address = (seen.address ?? "").trim() || old?.address || null;
  const d: SavedDevice = {
    code: seen.code.trim(),
    address,
    alias: old?.alias ?? null,
    name: seen.name.trim() || old?.name || "",
    os: seen.os.trim() || old?.os || "",
    resume: seen.resume ?? old?.resume ?? null,
    lastUsed: now,
    quality: seen.quality ?? old?.quality ?? null,
    mouse: seen.mouse ?? old?.mouse ?? null,
    swapCtrlCommand: seen.swapCtrlCommand ?? old?.swapCtrlCommand ?? false,
    // 对方的公钥：连上时确认过的（第一次连上、或者用户信任了新的身份）代替旧的
    hostKey: seen.hostKey ?? old?.hostKey ?? null,
  };
  // 同一台设备不能再留一条（按控制码、按地址都算同一台）
  return sortDevices([d, ...list.filter((x) => !isDevice(x, d) && !isDevice(x, seen))]).slice(0, MAX_DEVICES);
}

/** 更新设备名或会话偏好（列表里没有就什么也不变） */
export function patchDevice(
  list: SavedDevice[],
  ref: DeviceRef,
  patch: Partial<Pick<SavedDevice, "alias" | "quality" | "mouse" | "swapCtrlCommand">>,
) {
  if (!list.some((d) => isDevice(d, ref))) return list;
  return list.map((d) => (isDevice(d, ref) ? { ...d, ...patch } : d));
}

/** 重命名：和对方的设备名一样、或者清空，就是不另起名字 */
export function renameDevice(list: SavedDevice[], ref: DeviceRef, name: string) {
  const d = findDevice(list, ref);
  if (!d) return list;
  const n = name.trim();
  return patchDevice(list, ref, { alias: n && n !== d.name ? n : null });
}

export const forgetDevice = (list: SavedDevice[], ref: DeviceRef) => list.filter((d) => !isDevice(d, ref));

/** 撤销移除：放回原来的位置（按最后连接时间） */
export const restoreDevice = (list: SavedDevice[], d: SavedDevice) =>
  sortDevices([d, ...list.filter((x) => !isDevice(x, d))]).slice(0, MAX_DEVICES);

/** 搜索：名字（不分大小写）、控制码（可以带空格）或直连地址 */
export function matchDevice(d: SavedDevice, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const digits = q.replace(/\s/g, "");
  return (
    deviceTitle(d).toLowerCase().includes(q) ||
    d.name.toLowerCase().includes(q) ||
    (/^\d+$/.test(digits) && d.code.includes(digits)) ||
    (d.address ?? "").toLowerCase().includes(q)
  );
}

/** "刚刚" / "5 分钟前" / "3 天前" / 很久以前的写日期 */
export function relativeTime(ms: number, now: number, locale: string): string {
  if (!ms) return "";
  const s = Math.max(0, (now - ms) / 1000);
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  if (s < 60) return rtf.format(0, "second");
  if (s < 3600) return rtf.format(-Math.floor(s / 60), "minute");
  if (s < 86400) return rtf.format(-Math.floor(s / 3600), "hour");
  if (s < 86400 * 30) return rtf.format(-Math.floor(s / 86400), "day");
  return new Date(ms).toLocaleDateString(locale);
}
