package expo.modules.forknotifications

import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.PowerManager
import android.provider.Settings
import com.google.firebase.messaging.FirebaseMessaging
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record

internal class MachineInput : Record {
  @Field val id: String = ""

  @Field val name: String = ""

  @Field val urls: List<String> = emptyList()
}

class ForkNotificationsModule : Module() {
  private val context: Context
    get() = requireNotNull(appContext.reactContext).applicationContext

  override fun definition() = ModuleDefinition {
    Name("ForkNotifications")

    OnCreate {
      ThreadNotifications.watchScreen(context)
      Outbox.send(context)
    }

    AsyncFunction("setMachines") { scheme: String, machines: List<MachineInput> ->
      val wanted = machines.map { Machine(it.id, it.name, it.urls, key = "") }
      val (deviceId, keys) = ThreadNotifications.setMachines(context, scheme, wanted)
      mapOf("deviceId" to deviceId, "keys" to keys)
    }

    AsyncFunction("readToken") { promise: Promise ->
      try {
        FirebaseMessaging.getInstance().token.addOnCompleteListener { task ->
          if (task.isSuccessful) {
            promise.resolve(task.result)
          } else {
            val reason = generateSequence<Throwable>(task.exception) { it.cause }.last().message
            promise.reject("ERR_TOKEN", "Google Play services said $reason.", task.exception)
          }
        }
      } catch (error: IllegalStateException) {
        promise.reject("ERR_FIREBASE", "This build of the app has no Firebase settings.", error)
      }
    }

    AsyncFunction("test") { machineId: String, promise: Promise ->
      Outbox.test(context, machineId) { promise.resolve(it) }
    }

    Function("setThreadOnScreen") { machineId: String?, threadId: String? ->
      val isThread = machineId != null && threadId != null
      ThreadNotifications.setThreadOnScreen(
        context,
        if (isThread) ThreadKey(machineId, threadId) else null
      )
    }

    Function("isBatteryFree") {
      context.getSystemService(PowerManager::class.java).isIgnoringBatteryOptimizations(
        context.packageName
      )
    }

    Function("askForBattery") { askForBattery() }
  }

  /** Google Play forbids this question to most apps. This app is not there. */
  @SuppressLint("BatteryLife")
  private fun askForBattery() {
    val intent = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS)
      .setData(Uri.fromParts("package", context.packageName, null))
      .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    context.startActivity(intent)
  }
}
