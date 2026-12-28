package expo.modules.forknotifications

import android.content.Context
import android.os.SystemClock
import org.json.JSONObject

/** The notifications of the threads that have news, within one change of the phone's state. */
internal class ThreadBoard(
  context: Context,
  private val state: PhoneState,
  private val isOnScreen: (ThreadKey) -> Boolean
) {
  private val look = NotificationLook(context, state)

  /** What a machine sent. */
  fun take(machine: Machine, message: JSONObject) {
    val type = message.getString("type")
    if (type == "test") return look.showTest(machine)
    val ofGuests = message.optString("about") == "guests"
    val thread = ThreadKey(machine.id, message.getString("threadId"), ofGuests)
    // Google can change the order.
    if (message.getLong("at") <= (state.threads[thread]?.at ?: 0)) return
    if (type == "show") show(machine, thread, message)
    if (type == "clear") clear(thread, message.getLong("at"))
  }

  private fun show(machine: Machine, thread: ThreadKey, message: JSONObject) {
    val before = state.threads[thread]
    val alertId = message.getString("alertId")
    val isKnown = before?.alertId == alertId
    val place = when {
      isKnown && before.place != Place.SHOWN -> before.place
      isOnScreen(thread) -> Place.HELD
      else -> Place.SHOWN
    }
    state.threads[thread] = ThreadNews(message.getLong("at"), alertId, place, message)
    if (place == Place.SHOWN) {
      post(machine, thread, message, silent = isKnown || message.getBoolean("silent"))
    }
  }

  private fun clear(thread: ThreadKey, at: Long) {
    val before = state.threads[thread]
    val isAnswering = before?.place == Place.ANSWERING
    // What the owner took away stays away, also when the server brings it back.
    val alertId = if (isAnswering || before?.place == Place.GONE) before.alertId else ""
    val place = if (isAnswering) Place.ANSWERING else Place.GONE
    state.threads[thread] = ThreadNews(at, alertId, place, message = null)
    if (before?.place == Place.SHOWN) look.takeAway(thread)
  }

  private fun post(machine: Machine, thread: ThreadKey, message: JSONObject, silent: Boolean) {
    val now = SystemClock.elapsedRealtime()
    val isQuiet = silent || now - soundAt < ONE_SOUND_MS
    if (!isQuiet) soundAt = now
    look.show(machine, thread, message, isQuiet)
  }

  /** A thread on the screen needs no notification. Held news shows once its thread leaves it. */
  fun followScreen() {
    val now = System.currentTimeMillis()
    for ((thread, news) in state.threads) {
      if (news.place == Place.SHOWN && isOnScreen(thread)) {
        state.threads[thread] = news.copy(place = Place.GONE, message = null)
        look.takeAway(thread)
      } else if (news.place == Place.HELD && !isOnScreen(thread)) {
        state.threads[thread] = news.copy(place = Place.SHOWN)
        val machine = state.machines[thread.machineId]
        if (machine != null && news.message != null) {
          post(machine, thread, news.message, silent = now - news.changedAt > NOTICED_MS)
        }
      }
    }
  }

  fun showAgain() {
    for ((thread, news) in state.threads) {
      val machine = state.machines[thread.machineId]
      if (news.place == Place.SHOWN && machine != null && news.message != null) {
        post(machine, thread, news.message, silent = true)
      }
    }
  }

  fun dismiss(alert: Alert) {
    val news = state.threads[alert.thread]
    if (news?.place == Place.SHOWN && news.alertId == alert.id) {
      state.threads[alert.thread] = news.copy(place = Place.GONE, message = null)
    }
  }

  /** Whether there is something to send. An answer counts once, also when two taps came through. */
  fun answer(alert: Alert, action: JSONObject, said: String): Boolean {
    val news = state.threads[alert.thread]
    val machine = state.machines[alert.thread.machineId]
    val message = news?.message?.takeIf { news.place == Place.SHOWN && news.alertId == alert.id }
    if (machine == null || message == null) return false
    val content = JSONObject()
      .put("type", "act")
      .put("threadId", alert.thread.threadId)
      .put("alertId", alert.id)
      .put("action", action)
    val answer = Answer(alert, message.getString("title"), said)
    val post = Post(machine, content, answer)
    // The server counts one id once, however often the phone posts it.
    content.put("id", post.id)
    state.posts += post
    state.threads[alert.thread] = news.copy(place = Place.ANSWERING)
    look.showAnswering(answer, "Sending: $said")
    return true
  }

  /** The machine cannot be reached right now. */
  fun answerWaits(post: Post) {
    val answer = post.answer ?: return
    if (isAnswering(answer) && state.posts.any { it.id == post.id }) {
      val reason = "${post.machine.name} cannot be reached. The phone keeps trying."
      look.showAnswering(answer, "Not sent yet: ${answer.said}\n$reason")
    }
  }

  /** The machine has the answer. `refusal` says why it did not count, or is null. */
  fun answered(post: Post, refusal: String?) {
    val answer = post.answer ?: return
    if (isAnswering(answer)) endAnswer(post.machine, answer, isDone = refusal == null)
    if (refusal != null) look.showNotSent(post.id, answer, refusal)
  }

  private fun endAnswer(machine: Machine, answer: Answer, isDone: Boolean) {
    val thread = answer.alert.thread
    val news = state.threads.getValue(thread)
    val question = news.message
    if (!isDone && question != null && !isOnScreen(thread)) {
      state.threads[thread] = news.copy(place = Place.SHOWN)
      return look.show(machine, thread, question, silent = true)
    }
    state.threads[thread] = news.copy(place = Place.GONE, message = null)
    if (isDone && !isOnScreen(thread)) look.showSent(answer) else look.takeAway(thread)
  }

  /** Whether the thread's notification still stands for this answer. */
  private fun isAnswering(answer: Answer): Boolean {
    val news = state.threads[answer.alert.thread]
    return news?.place == Place.ANSWERING && news.alertId == answer.alert.id
  }

  /** Google lost messages, so nothing that is shown is sure any more. */
  fun forgetShown() {
    for ((thread, news) in state.threads) {
      if (news.place == Place.SHOWN || news.place == Place.HELD) {
        state.threads[thread] = news.copy(alertId = "", place = Place.GONE, message = null)
        look.takeAway(thread)
      }
    }
  }

  /** Other machines cannot send any more, and get to know it. */
  fun setMachines(wanted: List<Machine>) {
    for (machine in state.machines.values.toList()) {
      if (wanted.any { it.id == machine.id }) continue
      state.machines.remove(machine.id)
      state.posts += Post(machine, JSONObject().put("type", "remove"))
      for (thread in state.threads.keys.filter { it.machineId == machine.id }) {
        state.threads.remove(thread)
        look.takeAway(thread)
      }
    }
    for (machine in wanted) {
      val key = state.machines[machine.id]?.key ?: PushBox.newKey()
      state.machines[machine.id] = machine.copy(key = key)
    }
  }

  private companion object {
    /** Messages that waited for the phone arrive together. Only the first one makes a sound. */
    const val ONE_SOUND_MS = 3_000L

    /** News that was on the screen for this long needs no sound when the owner leaves it. */
    const val NOTICED_MS = 10_000L

    var soundAt = -ONE_SOUND_MS
  }
}
