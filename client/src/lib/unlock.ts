// 远程解锁屏幕（见 airhand_proto 的 session 模块说明里的"远程解锁"）。
//
// 连上之后对方的屏幕锁着就自动把本机用户的登录密码投过去（`SessionEvent` 的 lock 触发）。密码怎么存按平台分：
//
// * 桌面版（`api.kind === "tauri"`）：系统凭据库（Windows 的 DPAPI、macOS 的钥匙串），键绑定对方的公钥指纹
//   （`RemoteSession.hostKey`）：换了机器就取不到，免得把密码投给别的机器。行为与以前一样。
// * 网页版（`api.kind === "web"`）：浏览器里没有凭据库，服务端又不许存密码，所以换成**用户自己开启**的本地加密
//   存储（见 backend/web.ts 的 unlockVault）：密码用主密码派生的密钥加密后存在 IndexedDB 里，主密码只在派生
//   密钥那一下用到，页面里只留一把不可导出的密钥，刷新之后要重新解库。**默认关闭**：没开启就是每次手输。
//   安全性弱于系统凭据库（同源的脚本、浏览器扩展、拿到浏览器数据目录的人都能拿密文去试主密码）。
//
// 网页版的主密码连续输错 5 次会清掉这台设备的条目（见 backend/web.ts 的 vaultUnlock），这是与"一个锁屏周期最多
// 试 3 次"（MAX_TRIES）并列的第二道限制：前者防的是"解不开本地密文"，后者防的是"拿对方的锁屏当靶子试密码"。
import type { UnlockFailure, UnlockVaultResult, UnlockVaultStatus } from "./api";
import { t } from "./i18n";
import { api } from "./api";

/** 一个锁屏周期里最多自动试几次（用完了要人工再点一次「解锁屏幕」；见方案文档的「交互硬约束」） */
export const MAX_TRIES = 3;
/** 解开之后状态条显示多久（毫秒） */
export const DONE_MS = 3000;
/** 网页版自动解锁的主密码最短长度（只是界面上的门槛，真正的强度靠 PBKDF2 的轮数） */
export const MIN_MASTER = 8;

/** 解锁的界面状态（`RemoteSession.unlockState`） */
export type UnlockState =
  | { kind: "idle" }
  /** 要用户输密码：没存过、上次失败了，或者用户手点了「解锁屏幕」 */
  | { kind: "asking"; reason: UnlockFailure | null }
  /** 发出去了，等对方的回执 */
  | { kind: "sending" }
  /** 上次失败的原因（浮层显示，可以「重试」或「修改密码」） */
  | { kind: "failed"; reason: UnlockFailure }
  /** 解开了（状态条 3 秒后淡出） */
  | { kind: "done" };

/** 失败原因给用户看的一句话 */
export function failureText(reason: UnlockFailure): string {
  switch (reason) {
    case "notLocked":
      return t("unlock.notLocked");
    case "unsupported":
      return t("unlock.unsupported");
    case "denied":
      return t("unlock.denied");
    case "timeout":
      return t("unlock.timeout");
  }
}

/** 这次失败还能不能再来一次（屏幕本来就没锁用不着重试） */
export function retriable(reason: UnlockFailure): boolean {
  return reason !== "notLocked";
}

// ─────────────────────────── 网页版的本地加密自动解锁 ───────────────────────────

/** 网页版的自动解锁库；桌面版没有（密码在系统凭据库里，随时取得到），返回 null */
export function vault() {
  return api.unlockVault ?? null;
}

/** 自动解锁库的状态：开着吗、本页解出主密码了吗、存了几台设备的密码。桌面版返回 null */
export async function vaultStatus(): Promise<UnlockVaultStatus | null> {
  const v = vault();
  if (!v) return null;
  try {
    return await v.status();
  } catch {
    return { enabled: false, unlocked: false, count: 0, available: false };
  }
}

/** 开启自动解锁（本浏览器）的结果：`short` 是主密码太短，`mismatch` 是两次输的不一样 */
export type EnableResult = "ok" | "short" | "mismatch" | "failed";

/**
 * 开启自动解锁：用主密码派生密钥，把这次要投的密码加密存进浏览器，本页随即处于「已解库」状态
 * （之后连同一台机器就直接用，见 loadPassword）
 */
export async function enableVault(
  master: string,
  confirm: string,
  password: string,
  hostKey: string | null,
): Promise<EnableResult> {
  const v = vault();
  if (!v) return "failed";
  if (master.length < MIN_MASTER) return "short";
  if (master !== confirm) return "mismatch";
  try {
    await v.enable(master, hostKey, password);
    return "ok";
  } catch {
    return "failed";
  }
}

/** 用主密码解库；`hostKey` 用来数这台设备连续输错了几次（到 5 次清掉它的条目） */
export async function unlockVault(master: string, hostKey: string | null): Promise<UnlockVaultResult> {
  const v = vault();
  if (!v) return { kind: "off" };
  try {
    return await v.unlock(master, hostKey);
  } catch {
    return { kind: "off" };
  }
}

/** 忘掉本页解出来的密钥（刷新页面也是这个效果） */
export function lockVault(): void {
  vault()?.lock();
}

/** 关掉自动解锁，并清掉本浏览器存的所有密码 */
export async function disableVault(): Promise<void> {
  try {
    await vault()?.disable();
  } catch {
    // 库本来就打不开：没什么可清的
  }
}

// ─────────────────────────── 存着的密码 ───────────────────────────

/**
 * 这台设备存过密码没有。**不取明文**：桌面版只查钥匙串里的那一条在不在（macOS 走属性查询，
 * 不会弹"想要访问你的钥匙串"），网页版只看本地库里有没有记录（不用先解库）。
 * 设置面板一打开就要显示"已保存/未保存"，必须用这个，别用 [`loadPassword`]
 */
export async function passwordStored(hostKey: string | null): Promise<boolean> {
  if (!hostKey) return false;
  try {
    return await api.unlockHas(hostKey);
  } catch {
    // 查不到（凭据库被拒、权限不足）：按没存过处理
    return false;
  }
}

/**
 * 存着的密码，没有时返回 null。桌面版取系统凭据库；网页版要用户开过「自动解锁（本浏览器）」、且本页已经解出
 * 主密码才解得开（还没解库时返回 null，界面会把解锁弹窗换成「先解库」，见 components/UnlockDialog.tsx）
 */
export async function loadPassword(hostKey: string | null): Promise<string | null> {
  if (!hostKey) return null;
  try {
    const loaded = await api.unlockLoad(hostKey);
    return loaded || null;
  } catch {
    // 取不到（凭据库被拒、权限不足）：按没存过处理，让用户再输一次
    return null;
  }
}

/**
 * 记住密码：桌面版进系统凭据库，网页版加密进浏览器的 IndexedDB（要求已经解出主密码）。
 * 返回 false 表示没存进去（网页版没开启自动解锁、本页还没解库，或者凭据库被拒）
 */
export async function savePassword(hostKey: string | null, password: string): Promise<boolean> {
  if (!hostKey) return false;
  try {
    await api.unlockStore(hostKey, password);
    return true;
  } catch {
    return false;
  }
}

/** 忘掉这台设备的密码（网页版：连同浏览器里存的那条一起删） */
export async function forgetPassword(hostKey: string | null): Promise<void> {
  if (!hostKey) return;
  try {
    await api.unlockForget(hostKey);
  } catch {
    // 本来就没存过、或者凭据库被拒：没什么可做的
  }
}
