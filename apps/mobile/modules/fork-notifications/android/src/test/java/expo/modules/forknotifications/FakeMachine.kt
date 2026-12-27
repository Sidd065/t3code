package expo.modules.forknotifications

import java.net.InetAddress
import java.net.ServerSocket
import java.security.SecureRandom
import java.util.Base64
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec
import kotlin.concurrent.thread
import org.json.JSONObject

/** A server of the fork as the phone sees it: it takes posts, and can encrypt for the phone. */
internal class FakeMachine(val id: String) {
  private val socket = ServerSocket(0, 50, InetAddress.getLoopbackAddress())
  private val posts = LinkedBlockingQueue<JSONObject>()
  val url = "http://127.0.0.1:${socket.localPort}/"

  /** Set by the test once the phone made it. */
  var key = ""

  /** Status and body of every answer from now on. */
  @Volatile var says = 200 to """{"refusal":null}"""

  init {
    thread(isDaemon = true) {
      while (!socket.isClosed) runCatching { socket.accept().use(::serve) }
    }
  }

  private fun serve(client: java.net.Socket) {
    val input = client.getInputStream()
    val head = StringBuilder()
    while (!head.endsWith("\r\n\r\n")) head.append(input.read().toChar())
    val length = Regex("content-length: (\\d+)", RegexOption.IGNORE_CASE).find(head)!!
    val body = JSONObject(String(input.readNBytes(length.groupValues[1].toInt())))
    val (status, text) = says
    if (status == 200) posts += JSONObject(crypt("to-server", body.getString("box")))
    val answer = "HTTP/1.1 $status x\r\ncontent-length: ${text.length}\r\nconnection: close\r\n\r\n"
    client.getOutputStream().write((answer + text).toByteArray())
  }

  fun nextPost(): JSONObject = checkNotNull(posts.poll(10, TimeUnit.SECONDS)) { "Nothing came" }

  fun close() = socket.close()

  /** For the phone, as `pushBox.ts` on the server does it. */
  fun seal(message: JSONObject): String {
    val nonce = ByteArray(12).also(SecureRandom()::nextBytes)
    val text = cipher(Cipher.ENCRYPT_MODE, nonce, "to-phone").doFinal("$message".toByteArray())
    return Base64.getEncoder().encodeToString(nonce + text)
  }

  private fun crypt(way: String, box: String): String {
    val bytes = Base64.getDecoder().decode(box)
    val nonce = bytes.copyOf(12)
    return String(cipher(Cipher.DECRYPT_MODE, nonce, way).doFinal(bytes, 12, bytes.size - 12))
  }

  private fun cipher(mode: Int, nonce: ByteArray, way: String) =
    Cipher.getInstance("AES/GCM/NoPadding").apply {
      init(
        mode,
        SecretKeySpec(Base64.getDecoder().decode(key), "AES"),
        GCMParameterSpec(128, nonce)
      )
      updateAAD(way.toByteArray())
    }
}
