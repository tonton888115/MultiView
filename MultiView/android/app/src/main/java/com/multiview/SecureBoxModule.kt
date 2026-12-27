package com.multiview

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import java.security.KeyStore
import java.security.SecureRandom
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

// ログイン情報(OAuth のトークンと Kick の Client Secret)を保存前に暗号化するモジュール。
// 鍵は Android Keystore(端末の安全な領域)に作り、アプリの外へは出ない。iOS の Keychain に相当。
// 形式: Base64(IV 12 バイト + AES-256-GCM の暗号文)。
class SecureBoxModule(context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
  override fun getName(): String = "SecureBox"

  @ReactMethod
  fun encrypt(plain: String, promise: Promise) {
    try {
      val cipher = Cipher.getInstance(TRANSFORMATION)
      cipher.init(Cipher.ENCRYPT_MODE, key(create = true))
      val iv = cipher.iv
      val sealed = cipher.doFinal(plain.toByteArray(Charsets.UTF_8))
      promise.resolve(Base64.encodeToString(iv + sealed, Base64.NO_WRAP))
    } catch (error: Throwable) {
      promise.reject("E_SECURE_BOX", error.message ?: "encrypt failed", error)
    }
  }

  @ReactMethod
  fun decrypt(encoded: String, promise: Promise) {
    try {
      val bytes = Base64.decode(encoded, Base64.NO_WRAP)
      if (bytes.size <= IV_BYTES) {
        promise.reject(E_KEY_INVALID, "sealed data is too short")
        return
      }
      // 鍵が無い(アプリのデータ消去・端末の移行など)なら、二度と読めないので「無効」と伝える。
      val secretKey = key(create = false)
      if (secretKey == null) {
        promise.reject(E_KEY_INVALID, "key not found")
        return
      }
      val cipher = Cipher.getInstance(TRANSFORMATION)
      cipher.init(Cipher.DECRYPT_MODE, secretKey, GCMParameterSpec(TAG_BITS, bytes, 0, IV_BYTES))
      val plain = cipher.doFinal(bytes, IV_BYTES, bytes.size - IV_BYTES)
      promise.resolve(String(plain, Charsets.UTF_8))
    } catch (error: AEADBadTagException) {
      promise.reject(E_KEY_INVALID, "sealed data does not match the key", error)
    } catch (error: IllegalArgumentException) {
      promise.reject(E_KEY_INVALID, "sealed data is not valid", error)
    } catch (error: Throwable) {
      // それ以外(Keystore が一時的に使えない等)は呼び出し側で再試行し、保存データは消さない。
      promise.reject("E_SECURE_BOX", error.message ?: "decrypt failed", error)
    }
  }

  // OAuth の state / PKCE 用の暗号用乱数(JS の Math.random は推測できるため使わない)。
  @ReactMethod
  fun randomBytes(count: Int, promise: Promise) {
    try {
      val bytes = ByteArray(count.coerceIn(1, MAX_RANDOM_BYTES))
      secureRandom.nextBytes(bytes)
      promise.resolve(Base64.encodeToString(bytes, Base64.NO_WRAP))
    } catch (error: Throwable) {
      promise.reject("E_SECURE_BOX", error.message ?: "random failed", error)
    }
  }

  private val secureRandom = SecureRandom()

  private fun key(create: Boolean): SecretKey? {
    val store = KeyStore.getInstance(KEYSTORE).apply { load(null) }
    (store.getEntry(ALIAS, null) as? KeyStore.SecretKeyEntry)?.let { return it.secretKey }
    if (!create) {
      return null
    }
    val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE)
    generator.init(
      KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
        .setKeySize(256)
        .build(),
    )
    return generator.generateKey()
  }

  private companion object {
    const val KEYSTORE = "AndroidKeyStore"
    const val ALIAS = "multiview.auth.v1"
    const val TRANSFORMATION = "AES/GCM/NoPadding"
    const val IV_BYTES = 12
    const val TAG_BITS = 128
    const val E_KEY_INVALID = "E_KEY_INVALID"
    const val MAX_RANDOM_BYTES = 1024
  }
}
