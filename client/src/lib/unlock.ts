// 远程解锁屏幕（见 airhand_proto 的 session 模块说明里的"远程解锁"）。
//
// 连上之后对方的屏幕锁着就自动把本机用户的登录密码投过去（`SessionEvent` 的 lock 触发）。密码存进系统凭据库、
// 键绑定对方的公钥指纹（`RemoteSession.hostKey`）：换了机器就取不到，免得把密码投给别的机器。
//
// 网页版没有凭据库（backend/web.ts 的 unlockStore 会拒绝），密码只在本次页面里记着、刷新就丢：这是安全取舍，
// 不是功能缺失（见方案文档的 §5.3）。
import type { UnlockFailure } from "./api";
import { t } from "./i18n";
import { api } from "./api";

/** 一个锁屏周期里最多自动试几次（用完了要人工再点一次「解锁屏幕」；见方案文档的「交互硬约束」） */
export const MAX_TRIES = 3;
/** 解开之后状态条显示多久（毫秒） */
export const DONE_MS = 3000;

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

/**
 * 本次页面里记着的密码（键是对方的公钥指纹）。网页版没有凭据库，只能记在这里：刷新、关掉页面就没了，
 * 这期间连着同一台机器还锁着就直接用（见方案文档 §5.3：密码始终留在用户的设备上，不经手服务器）
 */
const PAGES = new Map<string, string>();

/** 存着的密码（桌面版：系统凭据库；网页版：只有本次页面里记着的）。没有时返回 null */
export async function loadPassword(hostKey: string | null): Promise<string | null> {
  if (!hostKey) return null;
  const cached = PAGES.get(hostKey);
  if (cached !== undefined) return cached;
  try {
    const loaded = await api.unlockLoad(hostKey);
    if (loaded) PAGES.set(hostKey, loaded);
    return loaded;
  } catch {
    // 取不到（凭据库被拒、权限不足）：按没存过处理，让用户再输一次
    return null;
  }
}

/** 记住密码。返回 false 表示没进凭据库（网页版、凭据库被拒）：只在这次页面里有效，下次要再输 */
export async function savePassword(hostKey: string | null, password: string): Promise<boolean> {
  if (!hostKey) return false;
  PAGES.set(hostKey, password);
  try {
    await api.unlockStore(hostKey, password);
    return true;
  } catch {
    return false;
  }
}

/** 忘掉这台设备的密码 */
export async function forgetPassword(hostKey: string | null): Promise<void> {
  if (!hostKey) return;
  PAGES.delete(hostKey);
  try {
    await api.unlockForget(hostKey);
  } catch {
    // 本来就没存过、或者凭据库被拒：没什么可做的
  }
}
