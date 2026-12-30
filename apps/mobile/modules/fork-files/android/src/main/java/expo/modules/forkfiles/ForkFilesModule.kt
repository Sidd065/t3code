package expo.modules.forkfiles

import android.app.DownloadManager
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Environment
import android.provider.MediaStore
import android.webkit.MimeTypeMap
import androidx.core.content.FileProvider
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File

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

private fun cachedAttachment(context: Context, uri: String): File {
  val source = Uri.parse(uri)
  require(source.scheme == "file")
  val file = File(requireNotNull(source.path)).canonicalFile
  val downloads = File(context.cacheDir, "t3-attachment-downloads").canonicalFile
  require(file.isFile && file.startsWith(downloads))
  return file
}

class ForkFilesModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("ForkFiles")

    Function("mimeTypeOf") { name: String -> mimeTypeOf(name) }

    // Sharing back into this single-task app can deliver onNewIntent without an
    // activity result. Waiting for one would block every subsequent share.
    AsyncFunction("shareAttachment") { uri: String, mime: String, title: String ->
      val activity = requireNotNull(appContext.currentActivity)
      val file = cachedAttachment(activity, uri)
      val content =
        FileProvider.getUriForFile(activity, "${activity.packageName}.SharingFileProvider", file)
      val send =
        Intent(Intent.ACTION_SEND)
          .setType(mime)
          .putExtra(Intent.EXTRA_STREAM, content)
          .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
      activity.startActivity(Intent.createChooser(send, title))
    }

    // Only expose a complete file. MediaStore gives collisions their own names.
    AsyncFunction("publishDownload") { uri: String, name: String ->
      require(android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.Q)
      val context = requireNotNull(appContext.reactContext).applicationContext
      val file = cachedAttachment(context, uri)
      val resolver = context.contentResolver
      val values = ContentValues().apply {
        put(MediaStore.MediaColumns.DISPLAY_NAME, nameOnPhone(name))
        put(MediaStore.MediaColumns.MIME_TYPE, mimeTypeOf(name))
        put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS)
        put(MediaStore.MediaColumns.IS_PENDING, 1)
      }
      val row = checkNotNull(resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values))
      var published = false
      try {
        checkNotNull(resolver.openOutputStream(row)).use { output ->
          file.inputStream().use { input -> check(input.copyTo(output) == file.length()) }
        }
        values.clear()
        values.put(MediaStore.MediaColumns.IS_PENDING, 0)
        check(resolver.update(row, values, null, null) == 1)
        published = true
      } finally {
        if (!published) runCatching { resolver.delete(row, null, null) }
      }
      // Android may add a suffix when another file has the same name.
      runCatching {
        val columns = arrayOf(MediaStore.MediaColumns.DISPLAY_NAME)
        resolver.query(row, columns, null, null, null)?.use { cursor ->
          if (cursor.moveToFirst()) cursor.getString(0) else null
        }
      }.getOrNull() ?: nameOnPhone(name)
    }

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
