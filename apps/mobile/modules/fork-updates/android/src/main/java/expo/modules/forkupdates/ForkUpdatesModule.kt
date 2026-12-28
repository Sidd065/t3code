package expo.modules.forkupdates

import android.content.Context
import android.net.Uri
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File

class ForkUpdatesModule : Module() {
  private val context: Context
    get() = requireNotNull(appContext.reactContext).applicationContext

  override fun definition() = ModuleDefinition {
    Name("ForkUpdates")

    OnCreate { UpdatedNotification.takeAway(context) }

    OnActivityEntersForeground { Installation.ask(context) }

    AsyncFunction("install") { uri: String, sha256: String, promise: Promise ->
      val file = File(checkNotNull(Uri.parse(uri).path))
      Installation.start(context, file, sha256) { reason -> promise.resolve(reason) }
    }

    Function("stop") { Installation.stop(context) }
  }
}
