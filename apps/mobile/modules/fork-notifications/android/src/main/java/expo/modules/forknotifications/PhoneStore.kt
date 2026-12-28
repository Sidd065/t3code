package expo.modules.forknotifications

import android.content.Context
import android.util.AtomicFile
import android.util.Log
import java.io.File
import java.io.FileNotFoundException
import java.io.IOException
import java.util.UUID
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject

/** A machine that may send, as the app last knew it. */
internal data class Machine(
  val id: String,
  val name: String,
  /** Where its server takes posts, the best address first. */
  val urls: List<String>,
  val key: String
)

internal data class ThreadKey(
  val machineId: String,
  val threadId: String,
  /** What guests wrote has a notification of its own, so that it hides nothing of the thread's. */
  val ofGuests: Boolean = false
) {
  override fun toString() = "$machineId/${if (ofGuests) GUESTS else ""}$threadId"

  companion object {
    /** No id of a thread begins like this. */
    private const val GUESTS = "guests:"

    /** The id of a machine has no slash. */
    fun parse(key: String): ThreadKey {
      val place = key.substringAfter('/')
      val threadId = place.removePrefix(GUESTS)
      return ThreadKey(key.substringBefore('/'), threadId, ofGuests = threadId != place)
    }
  }
}

/** What one notification is about. The thread's next one has another id. */
internal data class Alert(val thread: ThreadKey, val id: String)

internal enum class Place {
  SHOWN,

  /** The thread is on the screen, so its notification waits. */
  HELD,

  /** The owner answered, and the machine has not confirmed it yet. */
  ANSWERING,

  /** The owner saw it or took it away, or the server did. */
  GONE
}

/** The newest message about a thread, and what became of it. */
internal data class ThreadNews(
  val at: Long,
  /** Empty once the server took the news back. */
  val alertId: String,
  val place: Place,
  /** Only as long as there can be a notification for it. */
  val message: JSONObject?,
  val changedAt: Long = System.currentTimeMillis()
)

/** An answer from a notification, with what the owner reads until it arrived. */
internal data class Answer(val alert: Alert, val title: String, val said: String)

/** Something for a machine, complete in itself, because the app can remove the machine. */
internal data class Post(
  val machine: Machine,
  val content: JSONObject,
  val answer: Answer? = null,
  val id: String = UUID.randomUUID().toString(),
  val since: Long = System.currentTimeMillis()
)

internal class PhoneState(
  val deviceId: String,
  /** What links into the app begin with. */
  var scheme: String,
  val machines: MutableMap<String, Machine>,
  val threads: MutableMap<ThreadKey, ThreadNews>,
  /** What the machines have not confirmed yet. */
  val posts: MutableList<Post>
)

/**
 * What the phone has to know while the app is closed. No backup has a copy, because a second phone
 * with the same keys would answer for this one.
 */
internal object PhoneStore {
  private const val FILE = "fork-notifications.json"

  /** The server repeats nothing that is older. */
  private const val FORGET_THREAD_MS = 60L * 24 * 60 * 60 * 1000

  /** Runs one change at a time. A change must not start another one. */
  @Synchronized
  fun <T> change(context: Context, change: (PhoneState) -> T): T {
    val file = AtomicFile(File(context.noBackupFilesDir, FILE))
    val before = read(file)
    val state = decode(before)
    val result = change(state)
    val oldest = System.currentTimeMillis() - FORGET_THREAD_MS
    state.threads.values.removeAll { it.place == Place.GONE && it.changedAt < oldest }
    val after = encode(state).toString()
    if (after != before) write(file, after)
    return result
  }

  private fun read(file: AtomicFile): String? = try {
    String(file.readFully())
  } catch (_: FileNotFoundException) {
    null
  }

  private fun write(file: AtomicFile, text: String) = try {
    val stream = file.startWrite()
    try {
      stream.write(text.toByteArray())
      file.finishWrite(stream)
    } catch (error: IOException) {
      file.failWrite(stream)
      throw error
    }
  } catch (error: IOException) {
    // A full phone still shows what arrives.
    Log.w("ForkNotifications", "The state was not saved", error)
  }

  private fun decode(text: String?): PhoneState = try {
    val root = JSONObject(text ?: "{}")
    PhoneState(
      deviceId = root.optString("deviceId").ifEmpty { UUID.randomUUID().toString() },
      scheme = root.optString("scheme"),
      machines = root.optJSONArray("machines").objects().map(::machineOf)
        .associateByTo(mutableMapOf()) { it.id },
      threads = root.optJSONArray("threads").objects()
        .associateTo(mutableMapOf()) { ThreadKey.parse(it.getString("thread")) to newsOf(it) },
      posts = root.optJSONArray("posts").objects().map(::postOf).toMutableList()
    )
  } catch (error: JSONException) {
    // The machines get new keys the next time that the app connects to them.
    Log.w("ForkNotifications", "The stored state is broken", error)
    PhoneState(UUID.randomUUID().toString(), "", mutableMapOf(), mutableMapOf(), mutableListOf())
  }

  private fun encode(state: PhoneState) = JSONObject()
    .put("deviceId", state.deviceId)
    .put("scheme", state.scheme)
    .put("machines", JSONArray(state.machines.values.map(::json)))
    .put("threads", JSONArray(state.threads.map { (thread, news) -> json(thread, news) }))
    .put("posts", JSONArray(state.posts.map(::json)))

  private fun json(machine: Machine) = JSONObject()
    .put("id", machine.id)
    .put("name", machine.name)
    .put("urls", JSONArray(machine.urls))
    .put("key", machine.key)

  private fun machineOf(json: JSONObject) = Machine(
    id = json.getString("id"),
    name = json.getString("name"),
    urls = json.getJSONArray("urls").let { urls -> List(urls.length(), urls::getString) },
    key = json.getString("key")
  )

  private fun json(thread: ThreadKey, news: ThreadNews) = JSONObject()
    .put("thread", thread.toString())
    .put("at", news.at)
    .put("alertId", news.alertId)
    .put("place", news.place.name)
    .put("message", news.message)
    .put("changedAt", news.changedAt)

  private fun newsOf(json: JSONObject) = ThreadNews(
    at = json.getLong("at"),
    alertId = json.getString("alertId"),
    place = Place.entries.find { it.name == json.getString("place") } ?: Place.GONE,
    message = json.optJSONObject("message"),
    changedAt = json.getLong("changedAt")
  )

  private fun json(post: Post) = JSONObject()
    .put("id", post.id)
    .put("since", post.since)
    .put("machine", json(post.machine))
    .put("content", post.content)
    .put("answer", post.answer?.let(::json))

  private fun postOf(json: JSONObject) = Post(
    machine = machineOf(json.getJSONObject("machine")),
    content = json.getJSONObject("content"),
    answer = json.optJSONObject("answer")?.let(::answerOf),
    id = json.getString("id"),
    since = json.getLong("since")
  )

  private fun json(answer: Answer) = JSONObject()
    .put("thread", answer.alert.thread.toString())
    .put("alertId", answer.alert.id)
    .put("title", answer.title)
    .put("said", answer.said)

  private fun answerOf(json: JSONObject) = Answer(
    alert = Alert(ThreadKey.parse(json.getString("thread")), json.getString("alertId")),
    title = json.getString("title"),
    said = json.getString("said")
  )
}

internal fun JSONArray?.objects(): List<JSONObject> =
  if (this == null) emptyList() else List(length(), ::getJSONObject)
