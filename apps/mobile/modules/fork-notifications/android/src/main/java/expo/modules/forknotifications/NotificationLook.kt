package expo.modules.forknotifications

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.RemoteInput
import androidx.core.content.ContextCompat
import org.json.JSONObject

/** Android lets the owner give each channel a sound of its own, or switch it off. */
private enum class Channel(val id: String, val label: String, val importance: Int) {
  NEEDS_YOU(
    "fork-needs-you",
    "Questions and permissions",
    NotificationManager.IMPORTANCE_HIGH
  ),
  STOPPED("fork-stopped", "Stopped threads", NotificationManager.IMPORTANCE_HIGH),
  FINISHED("fork-finished", "Finished threads", NotificationManager.IMPORTANCE_DEFAULT)
}

/** How the notifications look. Each `ThreadKey` has one place, so newer news replaces older. */
internal class NotificationLook(private val context: Context, private val state: PhoneState) {
  private val manager = context.getSystemService(NotificationManager::class.java)

  fun show(machine: Machine, thread: ThreadKey, message: JSONObject, silent: Boolean) {
    val alert = Alert(thread, message.getString("alertId"))
    val channel = when (message.getString("channel")) {
      "stopped" -> Channel.STOPPED
      "finished" -> Channel.FINISHED
      else -> Channel.NEEDS_YOU
    }
    val text = message.getString("text")
    // Android would put it beside the title, and cut the title off for it.
    val place = if (state.machines.size > 1) "\nOn ${machine.name}" else ""
    val builder = base(channel, message.getString("title"), text, "$text$place")
      .setWhen(message.getLong("at"))
      .setShowWhen(true)
      .setContentIntent(openThread(thread))
      .setDeleteIntent(tell(alert, NotificationReceiver.DISMISS))
      .setSilent(silent)
    message.getJSONArray("buttons").objects().forEachIndexed { index, button ->
      val label = button.getString("label")
      val intent = tell(alert, NotificationReceiver.ANSWER, "$index") {
        putExtra(NotificationReceiver.ACTION, button.getJSONObject("action").toString())
        putExtra(NotificationReceiver.SAID, label)
      }
      val action = NotificationCompat.Action.Builder(0, label, intent)
        .setAuthenticationRequired(button.optBoolean("needsUnlock"))
      builder.addAction(action.build())
    }
    message.optJSONObject("reply")?.let { builder.addAction(replyAction(alert, it)) }
    notify(tagOf(thread), builder)
  }

  /** The answer is on its way, so there are no buttons. */
  fun showAnswering(answer: Answer, text: String) {
    val builder = base(Channel.NEEDS_YOU, answer.title, text)
      .setContentIntent(openThread(answer.alert.thread))
      .setSilent(true)
    notify(tagOf(answer.alert.thread), builder)
  }

  fun showSent(answer: Answer) {
    val builder = base(Channel.NEEDS_YOU, answer.title, "Sent: ${answer.said}")
      .setSilent(true)
      .setTimeoutAfter(SENT_MS)
    notify(tagOf(answer.alert.thread), builder)
  }

  /** Stands beside the thread's notification, which can hold newer news by now. */
  fun showNotSent(id: String, answer: Answer, refusal: String) {
    val text = "$refusal\nYou wrote: ${answer.said}"
    val builder = base(Channel.NEEDS_YOU, "Not sent · ${answer.title}", text)
      .setContentIntent(openThread(answer.alert.thread))
    notify("$NOT_SENT_TAG$id", builder)
  }

  fun showTest(machine: Machine) {
    val text = "${machine.name} reaches this phone, also while the app is closed."
    notify("$TEST_TAG${machine.id}", base(Channel.NEEDS_YOU, "Notifications work", text))
  }

  fun takeAway(thread: ThreadKey) = manager.cancel(tagOf(thread), ID)

  private fun replyAction(alert: Alert, reply: JSONObject): NotificationCompat.Action {
    val label = reply.getString("label")
    val choices = reply.getJSONArray("choices")
    val input = RemoteInput.Builder(NotificationReceiver.REPLY)
      .setLabel(label)
      .setChoices(Array(choices.length(), choices::getString))
      .build()
    val intent = tell(alert, NotificationReceiver.ANSWER, NotificationReceiver.REPLY)
    return NotificationCompat.Action.Builder(0, label, intent)
      .addRemoteInput(input)
      .setAllowGeneratedReplies(false)
      // Whoever finds the phone can tap a button, but not write to an agent.
      .setAuthenticationRequired(true)
      .build()
  }

  private fun base(
    channel: Channel,
    title: String,
    text: String,
    expandedText: String = text
  ): NotificationCompat.Builder {
    if (Build.VERSION.SDK_INT >= 26) {
      manager.createNotificationChannels(
        Channel.entries.map { NotificationChannel(it.id, it.label, it.importance) }
      )
    }
    val isHigh = channel.importance == NotificationManager.IMPORTANCE_HIGH
    val priority = if (isHigh) NotificationCompat.PRIORITY_HIGH else 0
    val color = fromManifest("color")?.let { ContextCompat.getColor(context, it) }
    return NotificationCompat.Builder(context, channel.id)
      .setSmallIcon(fromManifest("icon") ?: android.R.drawable.stat_notify_chat)
      .setColor(color ?: NotificationCompat.COLOR_DEFAULT)
      .setContentTitle(title)
      .setContentText(text)
      .setStyle(NotificationCompat.BigTextStyle().bigText(expandedText))
      .setPriority(priority)
      .setDefaults(NotificationCompat.DEFAULT_ALL)
      .setAutoCancel(true)
  }

  private fun notify(tag: String, builder: NotificationCompat.Builder) =
    manager.notify(tag, ID, builder.build())

  /** The icon and the color that the app's configuration has for notifications. */
  private fun fromManifest(name: String): Int? = context.packageManager
    .getApplicationInfo(context.packageName, PackageManager.GET_META_DATA)
    .metaData
    ?.getInt("expo.modules.notifications.default_notification_$name")
    ?.takeIf { it != 0 }

  private fun openThread(thread: ThreadKey): PendingIntent? {
    val intent = context.packageManager.getLaunchIntentForPackage(context.packageName)
      ?: return null
    val path = "threads/${Uri.encode(thread.machineId)}/${Uri.encode(thread.threadId)}"
    intent.setAction(Intent.ACTION_VIEW)
      .setData(Uri.parse("${state.scheme}://$path"))
      .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
    return PendingIntent.getActivity(context, 0, intent, UPDATE or PendingIntent.FLAG_IMMUTABLE)
  }

  /** Android tells two of these apart by action and address, and not by the extras. */
  private fun tell(
    alert: Alert,
    action: String,
    part: String = "",
    fill: Intent.() -> Unit = {}
  ): PendingIntent {
    val address = Uri.fromParts("notification", "${alert.thread}/${alert.id}", part)
    val intent = Intent(action, address, context, NotificationReceiver::class.java)
      .putExtra(NotificationReceiver.THREAD, "${alert.thread}")
      .putExtra(NotificationReceiver.ALERT, alert.id)
      .apply(fill)
    // Android writes the reply into the intent.
    val isOpen = part == NotificationReceiver.REPLY && Build.VERSION.SDK_INT >= 31
    val change = if (isOpen) PendingIntent.FLAG_MUTABLE else PendingIntent.FLAG_IMMUTABLE
    return PendingIntent.getBroadcast(context, 0, intent, UPDATE or change)
  }

  private companion object {
    const val ID = 1
    const val NOT_SENT_TAG = "fork-not-sent:"
    const val TEST_TAG = "fork-test:"
    const val SENT_MS = 4_000L
    const val UPDATE = PendingIntent.FLAG_UPDATE_CURRENT

    fun tagOf(thread: ThreadKey) = "fork-thread:$thread"
  }
}
