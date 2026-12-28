package expo.modules.forkfiles

import android.app.DownloadManager
import android.net.Uri
import android.os.Environment
import android.webkit.MimeTypeMap
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

private val TYPESCRIPT = setOf("ts", "mts", "cts")
private val REFUSED_IN_NAMES = Regex("[\\x00-\\x1f\\x7f\"*/:<>?\\\\|]")

/** Tells Android which app opens a file, such as its installer for an APK. */
internal fun mimeTypeOf(name: String): String {
  val ending = name.substringAfterLast('.', "").lowercase()
  // Android takes TypeScript for a video, and most of what it does not know here is source code.
  return if (ending in TYPESCRIPT) {
    "text/plain"
  } else {
    MimeTypeMap.getSingleton().getMimeTypeFromExtension(ending) ?: "text/plain"
  }
}

/** With a dot in front, the phone's own apps would not show the file. */
internal fun nameOnPhone(name: String): String =
  name.replace(REFUSED_IN_NAMES, "_").trimStart('.').ifEmpty { "file" }

class ForkFilesModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("ForkFiles")

    Function("mimeTypeOf") { name: String -> mimeTypeOf(name) }

    // Android loads the file itself: it shows how far it is, and goes on when this app is closed.
    AsyncFunction("download") { address: String, name: String ->
      val context = requireNotNull(appContext.reactContext).applicationContext
      val request =
        DownloadManager.Request(Uri.parse(address))
          .setTitle(name)
          .setMimeType(mimeTypeOf(name))
          .setNotificationVisibility(
            DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED,
          )
          .setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, nameOnPhone(name))
      context.getSystemService(DownloadManager::class.java).enqueue(request)
      Unit
    }
  }
}
