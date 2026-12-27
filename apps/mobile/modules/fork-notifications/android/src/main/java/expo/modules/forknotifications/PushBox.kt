package expo.modules.forknotifications

import android.util.Base64
import java.security.GeneralSecurityException
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/** The same format as `pushBox.ts` on the server: nonce, encrypted text and tag, in Base64. */
internal object PushBox {
  private const val KEY_BYTES = 32
  private const val NONCE_BYTES = 12
  private const val TAG_BITS = 128
  private val random = SecureRandom()

  fun newKey(): String = encode(randomBytes(KEY_BYTES))

  fun seal(key: String, text: String): String {
    val nonce = randomBytes(NONCE_BYTES)
    return encode(
      nonce + cipher(Cipher.ENCRYPT_MODE, key, nonce, "to-server").doFinal(text.toByteArray())
    )
  }

  /** Null when somebody without the key wrote it, or changed it. */
  fun open(key: String, box: String): String? = try {
    val bytes = Base64.decode(box, Base64.DEFAULT)
    val cipher = cipher(Cipher.DECRYPT_MODE, key, bytes.copyOf(NONCE_BYTES), "to-phone")
    String(cipher.doFinal(bytes.drop(NONCE_BYTES).toByteArray()))
  } catch (_: GeneralSecurityException) {
    null
  } catch (_: IllegalArgumentException) {
    null
  }

  private fun cipher(mode: Int, key: String, nonce: ByteArray, way: String): Cipher =
    Cipher.getInstance("AES/GCM/NoPadding").apply {
      init(
        mode,
        SecretKeySpec(Base64.decode(key, Base64.DEFAULT), "AES"),
        GCMParameterSpec(TAG_BITS, nonce)
      )
      updateAAD(way.toByteArray())
    }

  private fun randomBytes(count: Int) = ByteArray(count).also(random::nextBytes)

  private fun encode(bytes: ByteArray) = Base64.encodeToString(bytes, Base64.NO_WRAP)
}
