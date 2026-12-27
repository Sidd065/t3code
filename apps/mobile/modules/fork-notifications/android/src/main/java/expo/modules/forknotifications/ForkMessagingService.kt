package expo.modules.forknotifications

import com.google.firebase.messaging.RemoteMessage
import expo.modules.notifications.service.ExpoFirebaseMessagingService

class ForkMessagingService : ExpoFirebaseMessagingService() {
  override fun onMessageReceived(remoteMessage: RemoteMessage) {
    val machine = remoteMessage.data["machine"]
    val box = remoteMessage.data["box"]
    if (machine == null || box == null) {
      super.onMessageReceived(remoteMessage)
    } else {
      ThreadNotifications.receive(this, machine, box)
    }
  }

  override fun onNewToken(token: String) {
    super.onNewToken(token)
    ThreadNotifications.tellToken(this, token)
  }

  override fun onDeletedMessages() {
    super.onDeletedMessages()
    ThreadNotifications.startOver(this)
  }
}
