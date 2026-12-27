package expo.modules.forknotifications

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.core.app.RemoteInput
import org.json.JSONObject

/** Android drops the notifications when the phone restarts and when the app gets a new version. */
class StartReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) = ThreadNotifications.showAgain(context)
}

/** What the owner does with a notification, whether the app is open or closed. */
class NotificationReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val thread = intent.getStringExtra(THREAD)?.let(ThreadKey::parse) ?: return
    val alert = Alert(thread, intent.getStringExtra(ALERT) ?: return)
    if (intent.action == DISMISS) {
      ThreadNotifications.dismiss(context, alert)
    } else {
      answer(context, alert, intent)
    }
  }

  private fun answer(context: Context, alert: Alert, intent: Intent) {
    val typed = RemoteInput.getResultsFromIntent(intent)?.getCharSequence(REPLY)
    val said = intent.getStringExtra(SAID) ?: typed.toString().trim()
    val action = intent.getStringExtra(ACTION)?.let(::JSONObject)
      ?: JSONObject().put("type", "write").put("text", said)
    ThreadNotifications.answer(context, alert, action, said)
  }

  companion object {
    internal const val ANSWER = "expo.modules.forknotifications.ANSWER"
    internal const val DISMISS = "expo.modules.forknotifications.DISMISS"
    internal const val THREAD = "thread"
    internal const val ALERT = "alert"

    /** What a button does, as the server wrote it. */
    internal const val ACTION = "action"

    /** The button's label, which the owner reads while the answer is on its way. */
    internal const val SAID = "said"
    internal const val REPLY = "reply"
  }
}
