package expo.modules.forkupdates

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat

/** Android does not let an app open itself again, so this one leads back into it. */
internal object UpdatedNotification {
  private const val ID = 1
  private const val TAG = "fork-updated"

  fun show(context: Context) {
    val packages = context.packageManager
    val version = packages.getPackageInfo(context.packageName, 0).versionName
    val icon = packages.getApplicationInfo(context.packageName, PackageManager.GET_META_DATA)
      .metaData
      ?.getInt("expo.modules.notifications.default_notification_icon")
      ?.takeIf { it != 0 }
    val open = packages.getLaunchIntentForPackage(context.packageName)?.let {
      PendingIntent.getActivity(context, 0, it, PendingIntent.FLAG_IMMUTABLE)
    }
    val manager = context.getSystemService(NotificationManager::class.java)
    if (Build.VERSION.SDK_INT >= 26) {
      val importance = NotificationManager.IMPORTANCE_HIGH
      manager.createNotificationChannel(NotificationChannel(TAG, "Updates of this app", importance))
    }
    val notification = NotificationCompat.Builder(context, TAG)
      .setSmallIcon(icon ?: android.R.drawable.stat_sys_download_done)
      .setContentTitle("Updated to $version")
      .setContentText("Tap to open the app again.")
      .setPriority(NotificationCompat.PRIORITY_HIGH)
      .setContentIntent(open)
      .setAutoCancel(true)
      .build()
    manager.notify(TAG, ID, notification)
  }

  fun takeAway(context: Context) =
    context.getSystemService(NotificationManager::class.java).cancel(TAG, ID)
}
