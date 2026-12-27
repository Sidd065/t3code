package expo.modules.forknotifications

import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context
import android.os.Build
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Callable
import java.util.concurrent.Executors
import java.util.concurrent.Future
import org.json.JSONException
import org.json.JSONObject

/**
 * Brings answers from notifications to their machine, with or without the app. Each post stays in
 * the store until the machine has it, and Android tries again when there is a network.
 */
internal object Outbox {
  private const val JOB_ID = 1_730_100_000
  private const val TRY_AGAIN_MS = 30_000L
  private const val GIVE_UP_MS = 24L * 60 * 60 * 1000
  private const val PATH = "/api/fork/phone"
  private const val CONNECT_MS = 8_000

  /** Some answers take the server this long, because it stops a turn first. */
  private const val REPLY_MS = 35_000

  private class Reply(val refusal: String?)

  private val pool = Executors.newCachedThreadPool()
  private val underway = mutableMapOf<String, Future<Boolean>>()

  /** Tries right away. The job takes over when that fails, or when Android ends the app. */
  fun send(context: Context) {
    val app = context.applicationContext
    if (PhoneStore.change(app) { it.posts.isEmpty() }) return
    val scheduler = app.getSystemService(JobScheduler::class.java)
    val job = JobInfo.Builder(JOB_ID, ComponentName(app, OutboxJobService::class.java))
      .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
      .setBackoffCriteria(TRY_AGAIN_MS, JobInfo.BACKOFF_POLICY_LINEAR)
    if (Build.VERSION.SDK_INT >= 31) job.setExpedited(true)
    scheduler.schedule(job.build())
    pool.execute { if (sendAll(app)) scheduler.cancel(JOB_ID) }
  }

  /** Whether nothing is left. */
  fun sendAll(context: Context): Boolean = PhoneStore.change(context) { it.posts.toList() }
    .map { post -> tryNow(context, post) }
    .all { it.get() }

  /** The job and a tap can come at the same time, and then share one try. */
  private fun tryNow(context: Context, post: Post): Future<Boolean> = synchronized(underway) {
    underway.getOrPut(post.id) { pool.submit(Callable { deliver(context, post) }) }
  }

  private fun deliver(context: Context, post: Post): Boolean {
    val reply = ask(context, post.machine, post.content)
    val isLost = reply == null && System.currentTimeMillis() - post.since > GIVE_UP_MS
    when {
      reply != null -> ThreadNotifications.posted(context, post, reply.refusal)
      isLost -> ThreadNotifications.posted(context, post, "${post.machine.name} is gone.")
      else -> ThreadNotifications.answerWaits(context, post)
    }
    synchronized(underway) { underway.remove(post.id) }
    return reply != null || isLost
  }

  /** Asks a machine for a test message. `done` gets the reason why there will be none, or null. */
  fun test(context: Context, machineId: String, done: (String?) -> Unit) = pool.execute {
    val machine = PhoneStore.change(context) { it.machines[machineId] }
    val reply = machine?.let { ask(context, it, JSONObject().put("type", "test")) }
    val lost = "This phone cannot reach the machine while the app is closed."
    done(if (reply == null) lost else reply.refusal)
  }

  /** Null when no address of the machine answers. */
  private fun ask(context: Context, machine: Machine, content: JSONObject): Reply? {
    val body = JSONObject()
      .put("deviceId", PhoneStore.change(context) { it.deviceId })
      .put("box", PushBox.seal(machine.key, content.toString()))
      .toString()
    return machine.urls.firstNotNullOfOrNull { url -> post(machine, url, body) }
  }

  private fun post(machine: Machine, url: String, body: String): Reply? = try {
    val connection = URL(url.trimEnd('/') + PATH).openConnection() as HttpURLConnection
    try {
      connection.connectTimeout = CONNECT_MS
      connection.readTimeout = REPLY_MS
      connection.instanceFollowRedirects = false
      connection.requestMethod = "POST"
      connection.setRequestProperty("content-type", "application/json")
      connection.doOutput = true
      connection.outputStream.use { it.write(body.toByteArray()) }
      when (connection.responseCode) {
        200 -> replyOf(connection.inputStream.use { it.readBytes() })
        400 -> Reply("The app and ${machine.name} have different versions. Update both.")
        410 -> Reply("${machine.name} does not know this phone any more. Open the app once.")
        // The tunnel is up and the server is not, or the address is another machine's now.
        else -> null
      }
    } finally {
      connection.disconnect()
    }
  } catch (_: IOException) {
    null
  }

  /** Null for a page that a Wi-Fi network shows instead. */
  private fun replyOf(body: ByteArray): Reply? = try {
    val json = JSONObject(String(body))
    val refusal = json.get("refusal")
    Reply(if (refusal == JSONObject.NULL) null else refusal.toString())
  } catch (_: JSONException) {
    null
  }
}

class OutboxJobService : JobService() {
  override fun onStartJob(params: JobParameters): Boolean {
    Thread { jobFinished(params, !Outbox.sendAll(applicationContext)) }.start()
    return true
  }

  override fun onStopJob(params: JobParameters): Boolean = true
}
