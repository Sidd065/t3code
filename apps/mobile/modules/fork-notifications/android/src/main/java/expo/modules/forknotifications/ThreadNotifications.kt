package expo.modules.forknotifications

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.util.Log
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.ProcessLifecycleOwner
import java.util.concurrent.Executors
import org.json.JSONException
import org.json.JSONObject

/**
 * Everything that can happen to the notifications: a message comes, the owner does something, or
 * another thread is on the screen. The app is closed most of the time, so nothing here needs its
 * JavaScript.
 */
internal object ThreadNotifications {
  private val looks = Executors.newSingleThreadExecutor()

  @Volatile private var threadOnScreen: ThreadKey? = null

  private fun isOnScreen(thread: ThreadKey): Boolean {
    val app = ProcessLifecycleOwner.get().lifecycle.currentState
    val isThere = threadOnScreen == thread.copy(ofGuests = false)
    return isThere && app.isAtLeast(Lifecycle.State.RESUMED)
  }

  private fun <T> onBoard(context: Context, action: ThreadBoard.(PhoneState) -> T): T =
    PhoneStore.change(context) { ThreadBoard(context, it, ::isOnScreen).action(it) }

  /** A message that Google brought. Without the machine's key it means nothing. */
  fun receive(context: Context, machineId: String, box: String) = onBoard(context) { state ->
    val machine = state.machines[machineId] ?: return@onBoard
    val text = PushBox.open(machine.key, box) ?: return@onBoard
    try {
      take(machine, JSONObject(text))
    } catch (error: JSONException) {
      Log.w("ForkNotifications", "This app does not know such a message", error)
    }
  }

  fun showAgain(context: Context) {
    onBoard(context) { showAgain() }
    Outbox.send(context)
  }

  fun dismiss(context: Context, alert: Alert) = onBoard(context) { dismiss(alert) }

  fun answer(context: Context, alert: Alert, action: JSONObject, said: String) {
    if (onBoard(context) { answer(alert, action, said) }) Outbox.send(context)
  }

  fun answerWaits(context: Context, post: Post) = onBoard(context) { answerWaits(post) }

  /** The post arrived, or there is no more hope for it. Another try can have been faster. */
  fun posted(context: Context, post: Post, refusal: String?) = onBoard(context) { state ->
    if (state.posts.removeAll { it.id == post.id }) answered(post, refusal)
  }

  /** The machines that may send from now on. Answers with the phone's id and a key for each. */
  fun setMachines(
    context: Context,
    scheme: String,
    wanted: List<Machine>
  ): Pair<String, Map<String, String>> {
    val phone = onBoard(context) { state ->
      state.scheme = scheme
      setMachines(wanted)
      state.deviceId to state.machines.mapValues { it.value.key }
    }
    Outbox.send(context)
    return phone
  }

  /** Firebase delivers to another address from now on. */
  fun tellToken(context: Context, token: String) =
    tellAll(context, JSONObject().put("type", "token").put("token", token))

  /** Google dropped messages, so the machines send everything again that is still news. */
  fun startOver(context: Context) {
    onBoard(context) { forgetShown() }
    tellAll(context, JSONObject().put("type", "sendAgain"))
  }

  private fun tellAll(context: Context, content: JSONObject) {
    PhoneStore.change(context) { state ->
      state.posts.removeAll { it.content.getString("type") == content.getString("type") }
      state.posts += state.machines.values.map { Post(it, content) }
    }
    Outbox.send(context)
  }

  fun setThreadOnScreen(context: Context, thread: ThreadKey?) {
    threadOnScreen = thread
    looks.execute { followScreen(context) }
  }

  fun watchScreen(context: Context) {
    val observer = object : DefaultLifecycleObserver {
      override fun onResume(owner: LifecycleOwner) = looks.execute { followScreen(context) }

      override fun onStop(owner: LifecycleOwner) = looks.execute { followScreen(context) }
    }
    Handler(Looper.getMainLooper()).post {
      ProcessLifecycleOwner.get().lifecycle.addObserver(observer)
    }
  }

  fun followScreen(context: Context) = onBoard(context) { followScreen() }
}
