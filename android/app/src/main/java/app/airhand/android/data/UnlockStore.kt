package app.airhand.android.data

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Log
import java.io.File
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * 远程解锁屏幕用的密码（见方案文档的"远程解锁"）：用 Android Keystore 里的 AES 密钥加密，
 * 密文放在应用自己的数据目录里，钥匙永远不出 Keystore（不 root 的话拿不到）。
 *
 * 一把被控端一把钥匙，别名里带对方的公钥指纹：多台设备各存各的，换了机器也对不上。
 * 公钥不是 64 位十六进制的（旧版本、还没连上过）一律不存。
 */
internal object UnlockStore {
    private const val TAG = "airhand"
    private const val PREFIX = "airhand.unlock."
    private const val TRANSFORM = "AES/GCM/NoPadding"
    private const val IV_CHARS = 12
    private const val TAG_BITS = 128

    /** 公钥指纹：64 位十六进制（大小写不影响）才算 */
    private fun key(hostKey: String?): String? =
        hostKey?.trim()?.lowercase()?.takeIf { it.length == 64 && it.all { c -> c in '0'..'9' || c in 'a'..'f' } }

    private fun file(context: Context, key: String): File = File(context.filesDir, "unlock-$key.bin")

    private fun keystore(): KeyStore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

    /** 这把钥匙；还没有时建一个（第一次存密码） */
    private fun secret(key: String, create: Boolean): SecretKey? {
        val ks = keystore()
        (ks.getKey(PREFIX + key, null) as? SecretKey)?.let { return it }
        if (!create) return null
        val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        gen.init(
            KeyGenParameterSpec.Builder(
                PREFIX + key,
                KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
            )
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build(),
        )
        return gen.generateKey()
    }

    /** 存下来的密码；没存过、解不开（系统换过锁屏密码、备份恢复过来钥匙没了）时为 null */
    fun load(context: Context, hostKey: String?): String? {
        val k = key(hostKey) ?: return null
        val f = file(context, k)
        if (!f.exists()) return null
        return try {
            val bytes = f.readBytes()
            if (bytes.size <= IV_CHARS) return null
            val sk = secret(k, create = false) ?: return null
            val cipher = Cipher.getInstance(TRANSFORM)
            cipher.init(Cipher.DECRYPT_MODE, sk, GCMParameterSpec(TAG_BITS, bytes, 0, IV_CHARS))
            val plain = cipher.doFinal(bytes, IV_CHARS, bytes.size - IV_CHARS)
            String(plain, Charsets.UTF_8)
        } catch (e: Exception) {
            // 解不开就当没存过：不要把密码、更不要把密文打进日志
            Log.w(TAG, "can't read the saved unlock password")
            null
        }
    }

    /** 存密码（空字符串等于删掉） */
    fun save(context: Context, hostKey: String?, password: String) {
        val k = key(hostKey) ?: return
        if (password.isEmpty()) return forget(context, hostKey)
        try {
            val sk = secret(k, create = true) ?: return
            val cipher = Cipher.getInstance(TRANSFORM)
            cipher.init(Cipher.ENCRYPT_MODE, sk)
            val iv = cipher.iv
            val body = cipher.doFinal(password.toByteArray(Charsets.UTF_8))
            file(context, k).writeBytes(iv + body)
        } catch (e: Exception) {
            Log.w(TAG, "can't save the unlock password: $e")
        }
    }

    /** 删掉存下来的密码（连同钥匙） */
    fun forget(context: Context, hostKey: String?) {
        val k = key(hostKey) ?: return
        runCatching { file(context, k).delete() }
        runCatching { keystore().deleteEntry(PREFIX + k) }
    }
}
