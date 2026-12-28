package expo.modules.forkupdates

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentSender
import android.content.pm.PackageInstaller
import android.content.pm.PackageInstaller.SessionParams
import android.os.Build
import androidx.core.content.IntentCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ProcessLifecycleOwner
import java.io.File
import java.security.DigestInputStream
import java.security.MessageDigest

/** Android ends this app when it replaces it, so all that comes back is why it did not. */
internal object Installation {
  @Volatile private var onRefused: ((String) -> Unit)? = null

  @Volatile private var question: Intent? = null

  fun start(context: Context, file: File, sha256: String, onRefused: (String) -> Unit) {
    stop(context)
    this.onRefused = onRefused
    val params = SessionParams(SessionParams.MODE_FULL_INSTALL).apply {
      setAppPackageName(context.packageName)
      setSize(file.length())
      if (Build.VERSION.SDK_INT >= 31) {
        setRequireUserAction(SessionParams.USER_ACTION_NOT_REQUIRED)
      }
    }
    val installer = context.packageManager.packageInstaller
    val id = installer.createSession(params)
    installer.openSession(id).use { session ->
      if (session.copyOf(file) == sha256) {
        session.commit(statusOf(context, id))
      } else {
        session.abandon()
        file.delete()
        refuse("The download was damaged.")
      }
    }
  }

  fun stop(context: Context) {
    onRefused = null
    question = null
    val installer = context.packageManager.packageInstaller
    installer.mySessions.forEach { runCatching { installer.abandonSession(it.sessionId) } }
  }

  fun refuse(reason: String) {
    onRefused?.invoke(reason)
    onRefused = null
  }

  fun ask(context: Context, question: Intent) {
    this.question = question
    ask(context)
  }

  /** Android shows its question only above an app that is on the screen. */
  fun ask(context: Context) {
    val isOnScreen =
      ProcessLifecycleOwner.get().lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)
    val intent = question ?: return
    if (!isOnScreen) return
    question = null
    context.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
  }

  private fun PackageInstaller.Session.copyOf(file: File): String {
    val digest = MessageDigest.getInstance("SHA-256")
    openWrite("app.apk", 0, file.length()).use { out ->
      DigestInputStream(file.inputStream(), digest).use { it.copyTo(out) }
      fsync(out)
    }
    return digest.digest().joinToString("") { "%02x".format(it) }
  }

  private fun statusOf(context: Context, id: Int): IntentSender {
    // Android writes the status into the intent.
    val change = if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0
    val intent = Intent(context, InstallReceiver::class.java)
    return PendingIntent
      .getBroadcast(context, id, intent, PendingIntent.FLAG_UPDATE_CURRENT or change)
      .intentSender
  }
}

/** Success reaches the new version of the app: the old one has ended by then. */
class InstallReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val failure = PackageInstaller.STATUS_FAILURE
    when (intent.getIntExtra(PackageInstaller.EXTRA_STATUS, failure)) {
      PackageInstaller.STATUS_SUCCESS -> UpdatedNotification.show(context)
      PackageInstaller.STATUS_PENDING_USER_ACTION ->
        IntentCompat.getParcelableExtra(intent, Intent.EXTRA_INTENT, Intent::class.java)
          ?.let { Installation.ask(context, it) }
      PackageInstaller.STATUS_FAILURE_ABORTED ->
        Installation.refuse("Android installs it only with your permission.")
      else -> {
        val reason = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE)
        Installation.refuse("Android did not install it: $reason")
      }
    }
  }
}
