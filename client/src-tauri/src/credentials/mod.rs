//! 控制端记住的"此设备的解锁密码"（见 `airhand_proto::session` 的"远程解锁"、
//! `host/unlock.rs` 的被控端一半）。
//!
//! 为什么不再放系统凭据库：macOS 钥匙串每一条的访问控制绑在**代码签名身份**上，我们的分发包
//! 用的是自签名证书，于是每次读密码都要用户输一遍登录钥匙串的密码，连"始终允许"都存不住
//! （见 `docs/architecture.md` 与本次改造方案）。所以改成应用自己存：
//!
//! * **位置**：和 `config.toml` 同一个目录下的 `credentials.json`（macOS
//!   `~/Library/Application Support/app.airhand.client/`、Linux `~/.config/airhand/`、
//!   Windows 安装目录）。目录 700、文件 600，先写临时文件再改名；
//! * **加密**：密钥由**本机标识**（macOS 的 `kern.uuid`、Linux 的 `/etc/machine-id`，见
//!   [`machine`]）经 HKDF-SHA256 派生，密码用 AES-256-GCM 加密，AAD 绑定对方的公钥：
//!   换个账户名、或者把文件拷到别的电脑上都解不开；
//! * **Windows**：不自己派生密钥，每条密码交给 DPAPI（只有本账户能解），和 `config.toml`
//!   里身份密钥是同一套做法；
//! * **老数据**：老版本存在系统凭据库里的密码，第一次用到时由 [`legacy`] 搬过来。
//!
//! 一条 = 一个对方的端到端加密公钥（64 位十六进制，[`airhand_link::SessionInfo::host_key`]）。
//! 按公钥而不是控制码或者设备名，是因为只有公钥能说明"这是同一台机器"：控制码会换、别名会改、
//! 两台机器的名字可能一样，万一记错了对象就是把本机的登录密码交给别人。
//!
//! 界面上"记住此密码"只是让下一次连接时自动取出来发出去，取消勾选就删掉这一项。

pub(crate) mod commands;
mod legacy;
#[cfg(not(windows))]
mod machine;

use std::collections::BTreeMap;
use std::path::PathBuf;

use airhand_link::Problem;
use serde::{Deserialize, Serialize};
use tracing::warn;

/// 文件的格式版本。将来换算法时用新的版本号写，读到不认识的版本就报错、**不覆盖**别人的文件
const VERSION: u32 = 1;

/// 文件名（和 `config.toml` 放在一起）
const FILE_NAME: &str = "credentials.json";

/// 笔误 / 空密码不往库里写：写进去之后本机的人就不知道里面是哪来的东西
const MAX_CHARS: usize = 512;

/// 文件里记的 KDF 名字：将来换算法时靠它认出旧文件
#[cfg(not(windows))]
const KDF: &str = "hkdf-sha256/aes-256-gcm";
#[cfg(windows)]
const KDF: &str = "dpapi";

/// HKDF 的 info：换个用途/换代时改这里，老文件自然解不开
#[cfg(not(windows))]
const HKDF_INFO: &[u8] = b"airhand/cred/v1/unlock";
#[cfg(not(windows))]
const SALT_LEN: usize = 16;
#[cfg(not(windows))]
const IV_LEN: usize = 12;
#[cfg(not(windows))]
const KEY_LEN: usize = 32;

/// `credentials.json` 的内容：一个版本号、一段 KDF 说明、文件级的 salt（Windows 上没有），
/// 以及按公钥分条的密文
#[derive(Debug, Serialize, Deserialize)]
struct Store {
    #[serde(default = "version_now")]
    version: u32,
    /// 写这个文件时用的算法（`entries` 里每条共用）
    #[serde(default, skip_serializing_if = "String::is_empty")]
    kdf: String,
    /// HKDF 的 salt（十六进制）。随机、每次新建文件时生成一次，跟着文件走
    #[serde(default, skip_serializing_if = "String::is_empty")]
    salt: String,
    #[serde(default)]
    entries: BTreeMap<String, Sealed>,
}

fn version_now() -> u32 {
    VERSION
}

impl Store {
    fn empty() -> Store {
        Store {
            version: VERSION,
            kdf: KDF.to_string(),
            salt: String::new(),
            entries: BTreeMap::new(),
        }
    }
}

/// 一条密码：IV + 密文（AES-GCM 时密文里带着 tag；Windows 上是 DPAPI 的输出）
#[derive(Debug, Serialize, Deserialize)]
struct Sealed {
    #[serde(default, skip_serializing_if = "String::is_empty")]
    iv: String,
    ct: String,
}

/// 记下这台设备的解锁密码（覆盖旧的那次）。`password` 为空就是删掉
pub(crate) fn store(host_key: &str, password: &str) -> Result<(), Problem> {
    if password.is_empty() {
        return forget(host_key);
    }
    if password.chars().count() > MAX_CHARS {
        return Err(Problem::failed("the password is too long"));
    }
    let account = account(host_key).ok_or_else(|| Problem::failed("invalid host key"))?;
    let mut store = read_store()?;
    let sealed = seal(&mut store, &account, password)?;
    store.entries.insert(account.clone(), sealed);
    write_store(&store)?;
    // 老凭据库里的同一条删掉：留着的话将来回滚到老版本还会再弹一次授权框
    legacy::forget(&account);
    Ok(())
}

/// 这台设备记住的解锁密码；没记住是 `None`
pub(crate) fn load(host_key: &str) -> Result<Option<String>, Problem> {
    let Some(account) = account(host_key) else {
        return Ok(None);
    };
    let mut store = read_store()?;
    if let Some(sealed) = store.entries.get(&account) {
        match open(&store, &account, sealed) {
            Some(password) => return Ok(Some(password)),
            None => {
                // 解不开：换了台机器（文件被拷过来）、机器标识变了、或者文件被改过。
                // 当成"没记住"处理——让用户再输一遍，比报一个说不清的错误好；
                // 顺手把这一条删掉，免得界面上一直显示"已保存"但其实取不出来
                warn!(
                    "the saved unlock password for this host could not be decrypted; forgetting it"
                );
                store.entries.remove(&account);
                if let Err(e) = write_store(&store) {
                    warn!("could not update {}: {e}", FILE_NAME);
                }
                return Ok(None);
            }
        }
    }

    // 老版本存在系统凭据库里的：取出来搬进新库（这一次可能弹一次授权框，之后就再也不弹）
    let Some(password) = legacy::read(&account) else {
        return Ok(None);
    };
    match seal(&mut store, &account, &password) {
        Ok(sealed) => {
            store.entries.insert(account.clone(), sealed);
            match write_store(&store) {
                // 搬成功了才删旧的；写失败就留着，下次接着搬
                Ok(()) => legacy::forget(&account),
                Err(e) => warn!("could not migrate the saved unlock password: {e}"),
            }
        }
        Err(e) => warn!("could not migrate the saved unlock password: {e}"),
    }
    Ok(Some(password))
}

/// 忘掉这台设备的解锁密码（没有也算成功）
pub(crate) fn forget(host_key: &str) -> Result<(), Problem> {
    let Some(account) = account(host_key) else {
        return Ok(());
    };
    let mut store = read_store()?;
    if store.entries.remove(&account).is_some() {
        write_store(&store)?;
    }
    // 旧的也删掉（没有、删不掉都不算错）
    legacy::forget(&account);
    Ok(())
}

/// 这台设备存过密码没有。**不取明文**——界面只是想显示"已保存"，
/// 每次打开设置面板都把密码解一遍没必要（老凭据库那边也是只查属性）
pub(crate) fn has(host_key: &str) -> Result<bool, Problem> {
    let Some(account) = account(host_key) else {
        return Ok(false);
    };
    if read_store()?.entries.contains_key(&account) {
        return Ok(true);
    }
    Ok(legacy::exists(&account))
}

/// 库里的账户名：对方的公钥（统一小写）。不是公钥就 `None`
fn account(host_key: &str) -> Option<String> {
    let account = host_key.trim();
    // 只认 64 位十六进制（对方的公钥）。空串或者别的形状说明界面传错了：宁可存不进去，
    // 也不要把密码挂在一个说不清是谁的账户下面
    if account.len() != 64 || !account.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    Some(account.to_ascii_lowercase())
}

/// 文件的位置：和 `config.toml` 在同一个目录里
fn file_path() -> Option<PathBuf> {
    #[cfg(test)]
    if let Some(path) = TEST_FILE.with(|p| p.borrow().clone()) {
        return Some(path);
    }
    Some(crate::config::path()?.parent()?.join(FILE_NAME))
}

fn read_store() -> Result<Store, Problem> {
    let Some(path) = file_path() else {
        // 找不到用户目录（极少见）：这次运行按空库处理，写入时会报错
        return Ok(Store::empty());
    };
    let text = match std::fs::read_to_string(&path) {
        Ok(text) => text,
        // 还没存过（第一次用、用户删掉了）：从空库开始
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Store::empty()),
        Err(e) => {
            return Err(Problem::failed(format!(
                "could not read {}: {e}",
                path.display()
            )));
        }
    };
    let store: Store = match serde_json::from_str(&text) {
        Ok(store) => store,
        Err(e) => {
            // 文件被改坏了：当成空库（下次写入会重写它），但日志里留一句
            warn!(
                "the saved unlock passwords in {} are unreadable: {e}",
                path.display()
            );
            return Ok(Store::empty());
        }
    };
    if store.version != VERSION {
        // 新版本写的文件：不猜它的格式，也不覆盖它
        return Err(Problem::failed(format!(
            "the saved unlock passwords use format version {}, this version only knows {VERSION}",
            store.version
        )));
    }
    Ok(store)
}

fn write_store(store: &Store) -> Result<(), Problem> {
    let Some(path) = file_path() else {
        return Err(Problem::failed(
            "could not find a folder to save the unlock password in",
        ));
    };
    let mut data = serde_json::to_vec_pretty(store).map_err(|e| Problem::failed(format!("{e}")))?;
    data.push(b'\n');
    write_file(&path, &data)
}

/// 先写临时文件再改名：写到一半断电也不会把库弄坏。目录不存在时创建（第一次用）；
/// macOS / Linux 上目录只有本账户能进（700），文件只有本账户能读写（600）
#[cfg(unix)]
fn write_file(path: &std::path::Path, data: &[u8]) -> Result<(), Problem> {
    use std::io::Write;
    use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt};

    if let Some(dir) = path.parent() {
        std::fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(dir)
            .map_err(|e| Problem::failed(format!("could not create {}: {e}", dir.display())))?;
    }
    let tmp = path.with_extension("json.tmp");
    let _ = std::fs::remove_file(&tmp);
    let mut f = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(&tmp)
        .map_err(|e| Problem::failed(format!("could not write {}: {e}", tmp.display())))?;
    // umask 只会去掉权限，这里再明确设一次
    f.set_permissions(std::fs::Permissions::from_mode(0o600))
        .and_then(|()| f.write_all(data))
        .and_then(|()| f.sync_all())
        .map_err(|e| Problem::failed(format!("could not write {}: {e}", tmp.display())))?;
    std::fs::rename(&tmp, path)
        .map_err(|e| Problem::failed(format!("could not save {}: {e}", path.display())))
}

#[cfg(not(unix))]
fn write_file(path: &std::path::Path, data: &[u8]) -> Result<(), Problem> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)
            .map_err(|e| Problem::failed(format!("could not create {}: {e}", dir.display())))?;
    }
    let tmp = path.with_extension("json.tmp");
    let _ = std::fs::remove_file(&tmp);
    std::fs::write(&tmp, data)
        .map_err(|e| Problem::failed(format!("could not write {}: {e}", tmp.display())))?;
    std::fs::rename(&tmp, path)
        .map_err(|e| Problem::failed(format!("could not save {}: {e}", path.display())))
}

/// 当前的机器标识（测试里可以换成固定值，免得依赖跑测试的那台机器）
#[cfg(not(windows))]
fn machine_identity() -> Result<Vec<u8>, Problem> {
    #[cfg(test)]
    if let Some(id) = TEST_IDENTITY.with(|i| i.borrow().clone()) {
        return Ok(id);
    }
    machine::identity().ok_or_else(|| Problem::failed("could not read this computer's identity"))
}

/// 这一条密文的 AAD：绑住对方的公钥，密文挪到别的账户下面也解不开
#[cfg(not(windows))]
fn aad(account: &str) -> String {
    format!("airhand/cred/v1/unlock/{account}")
}

/// 派生文件的密钥：`HKDF-SHA256(ikm = 机器标识, salt = 文件里的 salt, info = HKDF_INFO)`
#[cfg(not(windows))]
fn derive_key(salt: &[u8]) -> Result<[u8; KEY_LEN], Problem> {
    use ring::hkdf;

    let ikm = machine_identity()?;
    let prk = hkdf::Salt::new(hkdf::HKDF_SHA256, salt).extract(&ikm);
    let mut key = [0u8; KEY_LEN];
    prk.expand(&[HKDF_INFO], hkdf::HKDF_SHA256)
        .and_then(|okm| okm.fill(&mut key))
        .map_err(|_| Problem::failed("could not derive the encryption key"))?;
    Ok(key)
}

#[cfg(not(windows))]
fn seal(store: &mut Store, account: &str, password: &str) -> Result<Sealed, Problem> {
    use base64::Engine;
    use base64::engine::general_purpose::STANDARD;
    use ring::aead;

    // salt 跟着文件走：新文件（或者被删掉重建）时生成一次
    if store.salt.is_empty() || store.kdf != KDF {
        let salt: [u8; SALT_LEN] = rand::random();
        store.salt = to_hex(&salt);
        store.kdf = KDF.to_string();
    }
    let salt = from_hex(&store.salt)
        .ok_or_else(|| Problem::failed("the saved unlock passwords have a broken salt"))?;
    let key = aead::LessSafeKey::new(
        aead::UnboundKey::new(&aead::AES_256_GCM, &derive_key(&salt)?)
            .map_err(|_| Problem::failed("could not set up the encryption key"))?,
    );
    let iv: [u8; IV_LEN] = rand::random();
    let mut buf = password.as_bytes().to_vec();
    key.seal_in_place_append_tag(
        aead::Nonce::assume_unique_for_key(iv),
        aead::Aad::from(aad(account).as_bytes()),
        &mut buf,
    )
    .map_err(|_| Problem::failed("could not encrypt the unlock password"))?;
    Ok(Sealed {
        iv: to_hex(&iv),
        ct: STANDARD.encode(&buf),
    })
}

/// 解开一条：`None` = 解不开（换了台机器、文件被改过、格式不认识）
#[cfg(not(windows))]
fn open(store: &Store, account: &str, sealed: &Sealed) -> Option<String> {
    use base64::Engine;
    use base64::engine::general_purpose::STANDARD;
    use ring::aead;

    let salt = from_hex(&store.salt)?;
    let iv: [u8; IV_LEN] = from_hex(&sealed.iv)?.try_into().ok()?;
    let mut buf = STANDARD.decode(&sealed.ct).ok()?;
    let key = aead::LessSafeKey::new(
        aead::UnboundKey::new(&aead::AES_256_GCM, &derive_key(&salt).ok()?).ok()?,
    );
    let plain = key
        .open_in_place(
            aead::Nonce::assume_unique_for_key(iv),
            aead::Aad::from(aad(account).as_bytes()),
            &mut buf,
        )
        .ok()?;
    String::from_utf8(plain.to_vec()).ok()
}

/// Windows：每条密码交给 DPAPI（只有本账户能解），和 `config.toml` 里的身份密钥同一套做法
#[cfg(windows)]
fn seal(_store: &mut Store, _account: &str, password: &str) -> Result<Sealed, Problem> {
    let ct = crate::config::secret::seal_bytes(
        password.as_bytes(),
        crate::config::secret::Kind::UnlockPassword,
    )
    .map_err(|e| Problem::failed(format!("{e:#}")))?;
    Ok(Sealed {
        iv: String::new(),
        ct,
    })
}

#[cfg(windows)]
fn open(_store: &Store, _account: &str, sealed: &Sealed) -> Option<String> {
    let raw =
        crate::config::secret::open_bytes(&sealed.ct, crate::config::secret::Kind::UnlockPassword)
            .ok()?;
    String::from_utf8(raw).ok()
}

#[cfg(not(windows))]
fn to_hex(bytes: &[u8]) -> String {
    let mut text = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        text.push_str(&format!("{b:02x}"));
    }
    text
}

#[cfg(not(windows))]
fn from_hex(text: &str) -> Option<Vec<u8>> {
    if text.len() % 2 != 0 {
        return None;
    }
    let mut bytes = Vec::with_capacity(text.len() / 2);
    for pair in text.as_bytes().chunks(2) {
        let pair = std::str::from_utf8(pair).ok()?;
        bytes.push(u8::from_str_radix(pair, 16).ok()?);
    }
    Some(bytes)
}

// 单测里把文件路径和机器标识换成固定的，不碰开发机上真正的库
#[cfg(test)]
thread_local! {
    static TEST_FILE: std::cell::RefCell<Option<PathBuf>> = const { std::cell::RefCell::new(None) };
    #[cfg(not(windows))]
    static TEST_IDENTITY: std::cell::RefCell<Option<Vec<u8>>> = const { std::cell::RefCell::new(None) };
}

#[cfg(test)]
mod tests {
    use super::*;

    const HOST_A: &str = "629254be11111111111111111111111111111111111111111111111111111111";
    const HOST_B: &str = "7f3c2d1988888888888888888888888888888888888888888888888888888888";

    /// 每个测试用自己的临时目录和自己的机器标识（测试是并行跑的）
    struct Sandbox {
        dir: PathBuf,
    }

    impl Sandbox {
        fn new(tag: &str, identity: &[u8]) -> Sandbox {
            let dir = std::env::temp_dir().join(format!(
                "airhand-credentials-{tag}-{:016x}",
                rand::random::<u64>()
            ));
            // 真实环境里这个目录是 `config.rs` 建的（700），这里照着建
            #[cfg(unix)]
            {
                use std::os::unix::fs::DirBuilderExt;
                std::fs::DirBuilder::new()
                    .recursive(true)
                    .mode(0o700)
                    .create(&dir)
                    .unwrap();
            }
            #[cfg(not(unix))]
            std::fs::create_dir_all(&dir).unwrap();
            let file = dir.join(FILE_NAME);
            TEST_FILE.with(|p| *p.borrow_mut() = Some(file));
            #[cfg(not(windows))]
            TEST_IDENTITY.with(|i| *i.borrow_mut() = Some(identity.to_vec()));
            Sandbox { dir }
        }

        fn file(&self) -> PathBuf {
            self.dir.join(FILE_NAME)
        }
    }

    impl Drop for Sandbox {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }

    #[test]
    fn stores_and_reads_back_a_password() {
        let sandbox = Sandbox::new("roundtrip", b"machine-a");
        assert!(!has(HOST_A).unwrap());
        assert_eq!(load(HOST_A).unwrap(), None);

        store(HOST_A, "hunter2").unwrap();
        assert!(has(HOST_A).unwrap());
        assert_eq!(load(HOST_A).unwrap(), Some("hunter2".to_string()));

        // 文件里不该出现明文
        let text = std::fs::read_to_string(sandbox.file()).unwrap();
        assert!(!text.contains("hunter2"), "{text}");

        // 每条按公钥分开：大写也认（设备列表里存的是大写）
        store(HOST_B, "another").unwrap();
        assert_eq!(
            load(&HOST_A.to_uppercase()).unwrap(),
            Some("hunter2".into())
        );
        assert_eq!(load(HOST_B).unwrap(), Some("another".into()));

        // 覆盖写
        store(HOST_A, "hunter3").unwrap();
        assert_eq!(load(HOST_A).unwrap(), Some("hunter3".into()));

        // 空密码 = 删掉
        store(HOST_A, "").unwrap();
        assert!(!has(HOST_A).unwrap());
        assert_eq!(load(HOST_A).unwrap(), None);
        assert_eq!(load(HOST_B).unwrap(), Some("another".into()));

        forget(HOST_B).unwrap();
        assert!(!has(HOST_B).unwrap());
    }

    #[cfg(unix)]
    #[test]
    fn only_the_owner_can_read_the_file() {
        use std::os::unix::fs::PermissionsExt;

        let sandbox = Sandbox::new("mode", b"machine-a");
        store(HOST_A, "hunter2").unwrap();
        let mode = std::fs::metadata(sandbox.file())
            .unwrap()
            .permissions()
            .mode();
        assert_eq!(mode & 0o777, 0o600, "{mode:o}");
        let dir = std::fs::metadata(&sandbox.dir)
            .unwrap()
            .permissions()
            .mode();
        assert_eq!(dir & 0o777, 0o700, "{dir:o}");
    }

    #[cfg(not(windows))]
    #[test]
    fn another_computer_cannot_read_it() {
        let sandbox = Sandbox::new("other-machine", b"machine-a");
        store(HOST_A, "hunter2").unwrap();
        assert_eq!(load(HOST_A).unwrap(), Some("hunter2".into()));

        // 把同一份文件拿到另一台"机器"上：解不开，也不该报错
        TEST_IDENTITY.with(|i| *i.borrow_mut() = Some(b"machine-b".to_vec()));
        assert_eq!(load(HOST_A).unwrap(), None);
        // 解不开的那条被顺手删掉，界面不会一直显示"已保存"
        assert!(!has(HOST_A).unwrap());
        drop(sandbox);
    }

    #[test]
    fn refuses_a_file_from_a_newer_version() {
        let sandbox = Sandbox::new("version", b"machine-a");
        store(HOST_A, "hunter2").unwrap();
        let text = std::fs::read_to_string(sandbox.file()).unwrap();
        std::fs::write(
            sandbox.file(),
            text.replace("\"version\": 1", "\"version\": 99"),
        )
        .unwrap();
        assert!(load(HOST_A).is_err());
        assert!(has(HOST_A).is_err());
        // 不认识的版本不能被覆盖
        let text = std::fs::read_to_string(sandbox.file()).unwrap();
        assert!(text.contains("\"version\": 99"), "{text}");
    }

    #[test]
    fn rejects_keys_that_are_not_a_host_key() {
        // 空串、控制码、设备名都不能当账户：这些都不是"同一台机器"的证明
        assert!(account("").is_none());
        assert!(account("123456").is_none());
        assert!(account("MacBook Pro").is_none());
        assert!(account(&"a".repeat(63)).is_none());
        assert!(account(&"a".repeat(65)).is_none());
        assert!(account(&format!("{}z", "a".repeat(63))).is_none());
        // 大写也认，但库里统一小写（设备列表里存的是大写）
        assert_eq!(account(&"A".repeat(64)).unwrap(), "a".repeat(64));
    }

    #[test]
    fn refuses_an_over_long_password() {
        let sandbox = Sandbox::new("long", b"machine-a");
        assert!(store(HOST_A, &"x".repeat(MAX_CHARS + 1)).is_err());
        assert!(store(HOST_A, &"x".repeat(MAX_CHARS)).is_ok());
        assert_eq!(load(HOST_A).unwrap(), Some("x".repeat(MAX_CHARS)));
        drop(sandbox);
    }
}
