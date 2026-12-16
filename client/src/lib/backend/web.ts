// 网页版：浏览器打开 airhand-web 的端口，控制端服务跑在那台机器上（web/src/console.rs）。
//
// 会话和桌面版一样走 WebSocket（console.ts），连的是同一个端口的 `/ws`。网页版自己的：
// * 剪贴板在浏览器里同步（navigator.clipboard），规则与桌面版相同：只同步连接之后的变化，并抑制回声；
// * 没有被控端模式、托盘和窗口；"我的设备"存在控制台服务器上（`web/src/devices.rs`），浏览器里不存。
import type {
  AppInfo,
  Backend,
  Command,
  ConnectOptions,
  Problem,
  SavedDevice,
  SessionEvent,
  SessionInfo,
  UnlockVault,
  UnlockVaultResult,
  UnlockVaultStatus,
} from "../api";
import { ConsoleLink, type MediaView } from "../console";
import { THEME_KEY, type ThemePref } from "../theme";
import { getLang } from "../i18n";

/** 一个会话的剪贴板同步 */
interface Clip {
  /** connect 返回之后才知道 */
  sid: number | null;
  /** 是否同步 */
  enabled: boolean;
  /** 双方已经一致的剪贴板文本；null 表示还没读到过本机剪贴板（第一次读到的内容不发送） */
  synced: string | null;
}

/** 与 airhand_proto::session::MAX_CLIPBOARD_TEXT 相同（按字符数粗略限制，服务端还会按字节检查） */
const MAX_CLIPBOARD = 1 << 20;
const CLIPBOARD_POLL_MS = 1000;

/** "我的设备"的接口：和页面同源（也可能在反向代理的子路径下），要过访问密码 */
function devicesUrl(): string {
  const url = new URL("api/devices", location.href);
  url.search = "";
  url.hash = "";
  return url.href;
}

/** server 上的记录逐项检查：坏数据丢掉，免得一条坏记录让整个列表读不出来 */
function isSavedDevice(v: unknown): v is SavedDevice {
  if (!v || typeof v !== "object") return false;
  const d = v as Partial<SavedDevice>;
  return typeof d.code === "string" && /^\d{6}$/.test(d.code) && typeof d.lastUsed === "number";
}

/** 同一个地址（也可能在反向代理的子路径下）的 `ws` */
function consoleUrl(): string {
  const url = new URL("ws", location.href);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.search = "";
  url.hash = "";
  return url.href;
}

// ───────────────────── 跨会话自动解锁：浏览器本地加密存储（见 lib/unlock.ts） ─────────────────────
//
// 桌面版把解锁密码交给系统凭据库（backend/tauri.ts 的 unlock_store）。浏览器里没有这种东西，服务端又不许存
// 密码（web/src 零凭据，只转密文），所以改成用户自愿开启：主密码 → PBKDF2-SHA256 派生 256 位密钥 → AES-GCM
// 加密密码 → 密文进浏览器的 IndexedDB。主密码只在派生密钥那一下用到，之后页面里只留一把不可导出（
// extractable: false）的密钥；刷新页面就没了，要重新解库。任何存储都不写主密码（也不写 localStorage /
// sessionStorage / Cookie）。**默认关闭**：没开启时 unlockStore 报错、unlockLoad 返回 null，每次连上都问密码。
//
// 库 `airhand-unlock` 里有两个 store：
// * keys：一台设备一条 { fingerprint, iv, ciphertext, salt, iterations }，键是被控端的公钥指纹（hostKey）；
//   附加数据（AAD）也是 hostKey，密文挪到别的设备名下就解不开；
// * meta：一条主密码的验证串（解库时确认主密码对不对）和各设备连续输错主密码的次数。
const UNLOCK_DB = "airhand-unlock";
const UNLOCK_DB_VERSION = 1;
const UNLOCK_KEYS = "keys";
const UNLOCK_META = "meta";
const UNLOCK_META_ID = "state";
/** PBKDF2-SHA256 的轮数（OWASP 建议 ≥ 310000，这里取 600000）；解库时按 meta 里存的轮数算 */
const UNLOCK_ITERATIONS = 600_000;
/** 验证串：解库时用它确认主密码对不对（它本身是密文，看不出内容） */
const UNLOCK_VERIFY = "airhand-unlock:v1";
/** 主密码连续输错这么多次，就清掉那台设备的条目（不然等于留了个可以一直试的靶子） */
const MAX_MASTER_TRIES = 5;
/** 盐、IV 的字节数 */
const SALT_LEN = 16;
const IV_LEN = 12;

/** 存下来的字节（显式写成 ArrayBuffer 底下的 Uint8Array：WebCrypto 的 BufferSource 只认这个） */
type Bytes = Uint8Array<ArrayBuffer>;

/** 一台设备的密码（密文），就是 keys 里存的样子 */
interface UnlockRecord {
  /** 被控端的公钥指纹，也是这个 store 的键 */
  fingerprint: string;
  /** AES-GCM 的 IV */
  iv: Bytes;
  ciphertext: Bytes;
  /** PBKDF2 的盐和轮数（自己带着，条目才是自描述的；见 storeSecret 的说明） */
  salt: Bytes;
  iterations: number;
}

/** 主密码的验证串与各设备的输错次数 */
interface VaultMeta {
  id: typeof UNLOCK_META_ID;
  version: 1;
  iterations: number;
  salt: Bytes;
  iv: Bytes;
  /** 用主密码派生的密钥加密的 UNLOCK_VERIFY */
  check: Bytes;
  /** 每台设备连续输错主密码的次数（输对一次就清零） */
  fails: Record<string, number>;
}

/** 本页解出来的密钥：只在内存里（不可导出），刷新页面就没了；主密码本身不留在任何地方 */
let vaultKey: CryptoKey | null = null;

const textEnc = new TextEncoder();
const textDec = new TextDecoder();

/** 这个浏览器能不能用本地加密存储（无痕模式、禁用 IndexedDB、没走 HTTPS / localhost 时不行） */
function vaultAvailable(): boolean {
  return typeof indexedDB !== "undefined" && typeof crypto !== "undefined" && crypto.subtle !== undefined;
}

/** 打不开库时按「用不了」处理：失败不缓存，下次再试 */
let unlockDb: Promise<IDBDatabase> | null = null;

function openUnlockDb(): Promise<IDBDatabase> {
  if (unlockDb) return unlockDb;
  unlockDb = new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(UNLOCK_DB, UNLOCK_DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(UNLOCK_KEYS)) db.createObjectStore(UNLOCK_KEYS, { keyPath: "fingerprint" });
      if (!db.objectStoreNames.contains(UNLOCK_META)) db.createObjectStore(UNLOCK_META, { keyPath: "id" });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("打不开 IndexedDB"));
    req.onblocked = () => reject(new Error("IndexedDB 被别的标签页占着"));
  }).catch((e: unknown) => {
    unlockDb = null;
    throw e;
  });
  return unlockDb;
}

function waitRequest<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("IndexedDB 读写出错"));
  });
}

/** 事务提交完才算数（不然写失败会被静默吞掉） */
function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("IndexedDB 读写出错"));
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB 事务被取消"));
  });
}

async function readRecord<T>(store: string, key: string): Promise<T | null> {
  const db = await openUnlockDb();
  const req = db.transaction(store, "readonly").objectStore(store).get(key) as IDBRequest<T | undefined>;
  return (await waitRequest(req)) ?? null;
}

async function writeRecord(store: string, value: unknown): Promise<void> {
  const db = await openUnlockDb();
  const tx = db.transaction(store, "readwrite");
  const done = txDone(tx);
  tx.objectStore(store).put(value);
  await done;
}

async function deleteRecord(store: string, key: string): Promise<void> {
  const db = await openUnlockDb();
  const tx = db.transaction(store, "readwrite");
  const done = txDone(tx);
  tx.objectStore(store).delete(key);
  await done;
}

async function countRecords(): Promise<number> {
  const db = await openUnlockDb();
  return waitRequest<number>(db.transaction(UNLOCK_KEYS, "readonly").objectStore(UNLOCK_KEYS).count());
}

function randomBytes(n: number): Bytes {
  return crypto.getRandomValues(new Uint8Array(n));
}

/** 从 IndexedDB 读回来的可能是 Uint8Array 也可能是 ArrayBuffer，统一成 Uint8Array */
function bytesOf(v: unknown): Bytes | null {
  if (v instanceof Uint8Array) return v as Bytes;
  if (v instanceof ArrayBuffer) return new Uint8Array(v);
  return null;
}

/** 主密码 → 密钥（PBKDF2-SHA256 → AES-GCM 256，不可导出） */
async function deriveKek(master: string, salt: Bytes, iterations: number): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey("raw", textEnc.encode(master), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

/** AES-GCM 256 加密；`aad` 把密文绑在用途上（挪到别处就解不开） */
async function seal(key: CryptoKey, plain: string, aad: string): Promise<{ iv: Bytes; ciphertext: Bytes }> {
  const iv = randomBytes(IV_LEN);
  const data = textEnc.encode(plain);
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: textEnc.encode(aad) }, key, data),
  );
  // 明文用完擦掉（JS 的字符串擦不掉，这里尽力而为）
  data.fill(0);
  return { iv, ciphertext };
}

/** 解密；密钥不对（GCM 认证失败）时返回 null */
async function unseal(key: CryptoKey, iv: Bytes, ciphertext: Bytes, aad: string): Promise<string | null> {
  try {
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv, additionalData: textEnc.encode(aad) },
      key,
      ciphertext,
    );
    return textDec.decode(plain);
  } catch {
    return null;
  }
}

/** meta 里的字节数组读回来可能是 ArrayBuffer，逐项检查并规整 */
async function readMeta(): Promise<VaultMeta | null> {
  const meta = await readRecord<VaultMeta>(UNLOCK_META, UNLOCK_META_ID);
  if (!meta || meta.id !== UNLOCK_META_ID) return null;
  const salt = bytesOf(meta.salt);
  const iv = bytesOf(meta.iv);
  const check = bytesOf(meta.check);
  if (!salt || !iv || !check) return null;
  if (typeof meta.iterations !== "number" || meta.iterations <= 0) return null;
  const fails = meta.fails && typeof meta.fails === "object" ? meta.fails : {};
  return { ...meta, salt, iv, check, fails };
}

async function vaultStatus(): Promise<UnlockVaultStatus> {
  if (!vaultAvailable()) return { enabled: false, unlocked: false, count: 0, available: false };
  try {
    const meta = await readMeta();
    if (!meta) return { enabled: false, unlocked: false, count: 0, available: true };
    return { enabled: true, unlocked: vaultKey !== null, count: await countRecords(), available: true };
  } catch {
    return { enabled: false, unlocked: false, count: 0, available: false };
  }
}

/** 开启自动解锁：建库（主密码的验证串），再把这次要投的密码加密存进去，本页顺手就处于「已解库」状态 */
async function vaultEnable(master: string, hostKey: string | null, password: string | null): Promise<void> {
  if (!vaultAvailable()) throw { kind: "failed", detail: "这个浏览器用不了本地加密存储" } satisfies Problem;
  if (master === "") throw { kind: "failed", detail: "主密码不能为空" } satisfies Problem;
  if (await readMeta()) {
    // 换主密码要先关掉（界面上的「关闭自动解锁」）：关掉会清掉存着的密码，不带旧密钥也能重来
    throw { kind: "failed", detail: "自动解锁已经开着，先关掉再重新设置" } satisfies Problem;
  }
  const salt = randomBytes(SALT_LEN);
  const key = await deriveKek(master, salt, UNLOCK_ITERATIONS);
  const check = await seal(key, UNLOCK_VERIFY, UNLOCK_META_ID);
  const meta: VaultMeta = {
    id: UNLOCK_META_ID,
    version: 1,
    iterations: UNLOCK_ITERATIONS,
    salt,
    iv: check.iv,
    check: check.ciphertext,
    fails: {},
  };
  await writeRecord(UNLOCK_META, meta);
  vaultKey = key;
  if (hostKey !== null && password !== null) await storeSecret(hostKey, password);
}

/**
 * 把一台设备的密码加密存进去（用本页解出来的密钥）。条目自己带着盐和轮数，读出来才知道怎么算；
 * 实现上同一个库共用一把密钥（meta 的盐），免得每解一次库就对每台设备各跑一遍 PBKDF2。
 * 没解库（没开自动解锁、或者刷新之后还没解）就存不了：抛 Problem，界面按「存不进去」处理
 */
async function storeSecret(hostKey: string, password: string): Promise<void> {
  const key = vaultKey;
  const meta = key ? await readMeta() : null;
  if (!key || !meta) {
    throw { kind: "failed", detail: "没开启浏览器的自动解锁，或者本页还没解出主密码" } satisfies Problem;
  }
  const sealed = await seal(key, password, hostKey);
  const record: UnlockRecord = {
    fingerprint: hostKey,
    iv: sealed.iv,
    ciphertext: sealed.ciphertext,
    salt: meta.salt,
    iterations: meta.iterations,
  };
  await writeRecord(UNLOCK_KEYS, record);
}

/** 用主密码解库；不对就数这台设备错了几次，到 MAX_MASTER_TRIES 次清掉它的条目 */
async function vaultUnlock(master: string, hostKey: string | null): Promise<UnlockVaultResult> {
  if (!vaultAvailable()) return { kind: "off" };
  const meta = await readMeta();
  if (!meta) return { kind: "off" };
  const key = await deriveKek(master, meta.salt, meta.iterations);
  if ((await unseal(key, meta.iv, meta.check, UNLOCK_META_ID)) !== UNLOCK_VERIFY) {
    if (hostKey === null) return { kind: "wrong", left: MAX_MASTER_TRIES };
    const fails = { ...meta.fails };
    const tries = (fails[hostKey] ?? 0) + 1;
    if (tries >= MAX_MASTER_TRIES) {
      await deleteRecord(UNLOCK_KEYS, hostKey);
      delete fails[hostKey];
      await writeRecord(UNLOCK_META, { ...meta, fails });
      return { kind: "wiped" };
    }
    fails[hostKey] = tries;
    await writeRecord(UNLOCK_META, { ...meta, fails });
    return { kind: "wrong", left: MAX_MASTER_TRIES - tries };
  }
  vaultKey = key;
  // 输对了一次：这台设备的计数清零（别的设备各算各的）
  if (hostKey !== null && (meta.fails[hostKey] ?? 0) > 0) {
    const fails = { ...meta.fails };
    delete fails[hostKey];
    await writeRecord(UNLOCK_META, { ...meta, fails });
  }
  return { kind: "ok" };
}

/** 忘掉本页解出来的密钥（刷新页面也是这个效果） */
function vaultLock(): void {
  vaultKey = null;
}

/** 关掉自动解锁：连验证串和所有存着的密码一起清掉 */
async function vaultDisable(): Promise<void> {
  vaultLock();
  if (!vaultAvailable()) return;
  try {
    const db = await openUnlockDb();
    const tx = db.transaction([UNLOCK_KEYS, UNLOCK_META], "readwrite");
    const done = txDone(tx);
    tx.objectStore(UNLOCK_KEYS).clear();
    tx.objectStore(UNLOCK_META).clear();
    await done;
  } catch {
    // 库本来就打不开：没什么可清的
  }
}

class WebConsole extends ConsoleLink implements Backend {
  readonly kind = "web" as const;
  /** 在浏览器的标签页里，没有自己的窗口 */
  readonly frame = null;

  /** 浏览器里的自动解锁库（见本文件上面的说明）：默认关闭，用户主动开启之后才有东西 */
  readonly unlockVault: UnlockVault = {
    status: () => vaultStatus(),
    enable: (master, hostKey, password) => vaultEnable(master, hostKey, password),
    unlock: (master, hostKey) => vaultUnlock(master, hostKey),
    lock: () => vaultLock(),
    disable: () => vaultDisable(),
  };

  // 网页版没有系统的凭据库（Keychain / Keystore）：密码用主密码派生的密钥加密后存在浏览器的 IndexedDB 里。
  // 没开启自动解锁、或者本页还没解库时存不进去（抛 Problem），界面提示「这次连接之后要重输」。
  // 服务端不存密码（端到端加密，它只转密文）
  async unlockStore(hostKey: string, password: string): Promise<void> {
    await storeSecret(hostKey, password);
  }

  /** 本页解过库才取得出来；没解（刚打开页面、没开启自动解锁）返回 null，界面会请用户解库 */
  async unlockLoad(hostKey: string): Promise<string | null> {
    const key = vaultKey;
    if (!key) return null;
    const record = await readRecord<UnlockRecord>(UNLOCK_KEYS, hostKey);
    if (!record || record.fingerprint !== hostKey) return null;
    const iv = bytesOf(record.iv);
    const ciphertext = bytesOf(record.ciphertext);
    if (!iv || !ciphertext) return null;
    return unseal(key, iv, ciphertext, hostKey);
  }

  /** 这台设备存过没有：只看库里的记录在不在，不需要先解库 */
  async unlockHas(hostKey: string): Promise<boolean> {
    if (!vaultAvailable()) return false;
    const record = await readRecord<UnlockRecord>(UNLOCK_KEYS, hostKey);
    return !!record && record.fingerprint === hostKey;
  }

  async unlockForget(hostKey: string): Promise<void> {
    if (!vaultAvailable()) return;
    await deleteRecord(UNLOCK_KEYS, hostKey);
  }

  private clips = new Set<Clip>();
  /** 最近一次读到 / 写入的本机剪贴板文本 */
  private clipSeen: string | null = null;
  /** 页面没有焦点时浏览器不让写剪贴板：先记下，回到页面时再写 */
  private clipToWrite: { text: string; revision: number } | null = null;
  private clipRevision = 0;
  private clipWriteTask: Promise<void> | null = null;
  private clipBusy = false;

  constructor() {
    super(async () => consoleUrl());
    setInterval(() => {
      if (document.hasFocus()) void this.syncClipboard(false);
    }, CLIPBOARD_POLL_MS);
    // 在别的程序里复制完切回来：马上同步
    window.addEventListener("focus", () => void this.syncClipboard(false));
  }

  override async appInfo(): Promise<AppInfo> {
    // 界面语言由浏览器决定
    return { ...(await super.appInfo()), lang: getLang() };
  }

  override async connect(
    code: string,
    opts: ConnectOptions,
    view: MediaView,
    onEvent: (ev: SessionEvent) => void,
    clipboard: boolean,
  ): Promise<SessionInfo> {
    const clip: Clip = { sid: null, enabled: clipboard, synced: this.clipSeen };
    this.clips.add(clip);
    const events = (ev: SessionEvent) => {
      if (ev.type === "clipboard") return this.remoteClipboard(clip, ev.text);
      if (ev.type === "closed") this.clips.delete(clip);
      onEvent(ev);
    };
    try {
      const info = await super.connect(code, opts, view, events, clipboard);
      clip.sid = info.sid;
      return info;
    } catch (e) {
      this.clips.delete(clip);
      throw e;
    }
  }

  /** 剪贴板同步的开关在浏览器里 */
  override command(c: Command): Promise<void> {
    if (c.cmd === "clipboardSync") return this.clipboardSync(c.sid, c.enabled);
    if (c.cmd === "disconnect") for (const clip of this.clips) if (clip.sid === c.sid) this.clips.delete(clip);
    return super.command(c);
  }

  // ───────────────────────── 剪贴板 ─────────────────────────

  /** `ask`：没有权限时请求权限（只在用户操作时这样做，浏览器会弹出询问） */
  private async readClipboard(ask: boolean): Promise<string | null> {
    if (!navigator.clipboard?.readText) return null;
    if (!ask) {
      try {
        const p = await navigator.permissions.query({ name: "clipboard-read" as PermissionName });
        if (p.state !== "granted") return null;
      } catch {
        // 不支持查询这个权限（例如 Firefox）：只在用户操作时读
        return null;
      }
    }
    try {
      return await navigator.clipboard.readText();
    } catch {
      return null;
    }
  }

  private writeClipboard(text: string): Promise<void> {
    this.clipToWrite = { text, revision: ++this.clipRevision };
    return this.flushClipboard();
  }

  /** 串行写入，只保留最新待执行值；旧调用的失败不能恢复已经被替换的重试。 */
  private flushClipboard(): Promise<void> {
    if (this.clipWriteTask) return this.clipWriteTask;
    const drain = async () => {
      while (this.clipToWrite !== null) {
        const update = this.clipToWrite;
        try {
          await navigator.clipboard.writeText(update.text);
        } catch {
          if (this.clipToWrite === update) break; // 等下次获得焦点再试
          continue; // 已有更新的值，继续写最新的
        }
        if (this.clipToWrite === update) {
          this.clipSeen = update.text;
          this.clipToWrite = null;
        }
      }
    };
    this.clipWriteTask = drain().finally(() => {
      this.clipWriteTask = null;
    });
    return this.clipWriteTask;
  }

  /** 被控端复制了文本 */
  private remoteClipboard(clip: Clip, text: string) {
    if (!clip.enabled) return;
    clip.synced = text;
    void this.writeClipboard(text);
  }

  /**
   * 本机剪贴板有变化就发给打开了同步的会话。
   *
   * 读到空的时候不发 clipboardCleared：网页版的文件是粘贴时才公告的（见 Session.offerFiles），
   * 浏览器剪贴板里是文件时 readText 也是空的，发了会把刚粘贴的文件撤回。换成文字时 Rust 那边会撤回
   */
  private async syncClipboard(ask: boolean) {
    if (this.clipBusy) return;
    this.clipBusy = true;
    try {
      if (document.hasFocus()) await this.flushClipboard();
      if (this.clipToWrite !== null || this.clipWriteTask !== null) return;
      if (![...this.clips].some((c) => c.enabled && c.sid !== null)) return;
      const revision = this.clipRevision;
      const text = await this.readClipboard(ask);
      // 读取期间收到远端更新：这个读结果属于更早的状态，不能回传。
      if (revision !== this.clipRevision || text === null || text === "" || text.length > MAX_CLIPBOARD) return;
      this.clipSeen = text;
      for (const c of this.clips) {
        if (c.synced === null) {
          c.synced = text;
        } else if (c.sid !== null && c.synced !== text) {
          // 关闭同步的会话也要记下，否则重新打开时会把旧内容发过去
          c.synced = text;
          if (c.enabled) void super.command({ cmd: "clipboard", sid: c.sid, text }).catch(() => {});
        }
      }
    } finally {
      this.clipBusy = false;
    }
  }

  private async clipboardSync(sid: number, enabled: boolean) {
    const clip = [...this.clips].find((c) => c.sid === sid);
    if (!clip) return;
    clip.enabled = enabled;
    if (enabled) {
      // 用户刚打开同步：这时可以请求读剪贴板的权限。现有内容不发送，只同步之后的变化
      const revision = this.clipRevision;
      const text = await this.readClipboard(true);
      if (revision === this.clipRevision && this.clipToWrite === null && text !== null) {
        clip.synced = text;
        this.clipSeen = text;
      }
    }
  }

  async localClipboardText() {
    const text = await this.readClipboard(true);
    if (text === null) throw { kind: "clipboardBlocked" } satisfies Problem;
    return text;
  }

  // 网页版没有被控端模式、托盘和窗口
  async switchToHost() {}
  async setLanguage() {}
  async setTheme(theme: ThemePref) {
    try {
      if (theme === "system") localStorage.removeItem(THEME_KEY);
      else localStorage.setItem(THEME_KEY, theme);
    } catch {
      // 浏览器不让用存储：只在这次有效
    }
  }
  onLangChanged() {
    return () => {};
  }

  // 网页版没有原生菜单栏
  onMenu() {
    return () => {};
  }
  // 也没有「只改设置」的小窗口
  onSettingsOnlyChanged() {
    return () => {};
  }
  async setWindowFullscreen() {}
  onWindowFullscreenExit() {
    return () => {};
  }
  // 网页版也保存"我的设备"，但存在控制台服务器上（不写浏览器的存储）：换浏览器、清站点数据都还在，
  // 哪个浏览器连都一样。服务器存不了（例如旧版本、文件写不进去）时界面会说明只在本页面里
  async loadDevices() {
    // 带了会话 Cookie（或者浏览器把访问密码一直带着），同源请求会自动带上
    const res = await fetch(devicesUrl(), { headers: { accept: "application/json" } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const list: unknown = await res.json();
    if (!Array.isArray(list)) throw new Error("the server didn't send a list of devices");
    return list.filter(isSavedDevice);
  }
  /**
   * 退出登录：让服务端把登录 Cookie 换成过期值，然后回登录页。
   * 没设访问密码的部署点了等于刷新一页（服务端不拦，登录页会直接把人让回去）
   */
  /** 服务端设了 `AIRHAND_WEB_PASSWORD` 吗；问不到就当没设（不显示退出登录，而不是显示一个没用的按钮） */
  async needsLogin(): Promise<boolean> {
    try {
      const res = await fetch(new URL("/api/auth", location.href).href, {
        headers: { accept: "text/plain" },
      });
      return (await res.text()).trim() === "1";
    } catch {
      return false;
    }
  }

  async logout(): Promise<void> {
    const url = new URL("/logout", location.href);
    await fetch(url.href, { method: "POST", credentials: "same-origin" });
    location.assign("/login");
  }

  async saveDevices(devices: SavedDevice[]) {
    const res = await fetch(devicesUrl(), {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(devices),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
  }
}

export function webBackend(): Backend {
  return new WebConsole();
}
