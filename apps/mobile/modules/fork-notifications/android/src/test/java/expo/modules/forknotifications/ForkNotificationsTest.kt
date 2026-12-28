package expo.modules.forknotifications

import android.app.Activity
import android.app.Application
import android.app.Notification
import android.app.NotificationManager
import android.app.RemoteInput
import android.content.ComponentName
import android.content.Intent
import android.content.IntentFilter
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleRegistry
import androidx.lifecycle.ProcessLifecycleOwner
import java.time.Duration
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowSystemClock

private const val THREAD = "import:claudeAgent:1/a b"
private var startMinutes = 0L

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [26, 33, 36], manifest = Config.NONE)
class ForkNotificationsTest {
  private lateinit var context: Application
  private lateinit var manager: NotificationManager
  private lateinit var lifecycle: LifecycleRegistry
  private val server = FakeMachine("one")
  private var clock = 0L

  @Before
  fun setUp() {
    context = RuntimeEnvironment.getApplication()
    manager = context.getSystemService(NotificationManager::class.java)
    shadowOf(manager).setNotificationsEnabled(true)
    lifecycle = ProcessLifecycleOwner.get().lifecycle as LifecycleRegistry
    lifecycle.currentState = Lifecycle.State.CREATED
    val launcher = ComponentName(context, Activity::class.java)
    shadowOf(context.packageManager).addActivityIfNotPresent(launcher)
    shadowOf(context.packageManager).addIntentFilterForActivity(
      launcher,
      IntentFilter(Intent.ACTION_MAIN).apply { addCategory(Intent.CATEGORY_LAUNCHER) }
    )
    // The clock starts again with each test, and the time of the last sound does not.
    startMinutes += 1
    ShadowSystemClock.advanceBy(Duration.ofMinutes(startMinutes))
    use(server)
  }

  @After
  fun tearDown() = server.close()

  private fun use(vararg machines: FakeMachine) {
    val wanted = machines.map { Machine(it.id, "Machine ${it.id}", listOf(it.url), key = "") }
    val (_, keys) = ThreadNotifications.setMachines(context, "companion", wanted)
    machines.forEach { it.key = keys.getValue(it.id) }
  }

  private fun question(alertId: String, vararg changes: Pair<String, Any>) = JSONObject()
    .put("type", "show")
    .put("threadId", THREAD)
    .put("at", ++clock)
    .put("alertId", alertId)
    .put("channel", "needsYou")
    .put("title", "Question · Tidy up")
    .put("text", "Delete these?")
    .put("silent", false)
    .put(
      "buttons",
      JSONArray().put(
        JSONObject().put("label", "Yes")
          .put("action", JSONObject().put("type", "choose").put("option", 0))
      )
    )
    .put("reply", JSONObject().put("label", "Reply").put("choices", JSONArray()))
    .apply { changes.forEach { (name, value) -> put(name, value) } }

  private fun clear() = JSONObject().put("type", "clear").put("threadId", THREAD).put("at", ++clock)

  private fun gets(message: JSONObject, from: FakeMachine = server) =
    ThreadNotifications.receive(context, from.id, from.seal(message))

  private fun shown(): List<Notification> = manager.activeNotifications.map { it.notification }

  private fun Notification.text() = extras.getCharSequence(Notification.EXTRA_TEXT).toString()

  private fun Notification.title() = extras.getString(Notification.EXTRA_TITLE)

  private fun Notification.isSilent() = group == "silent"

  private fun Notification.tap(label: String, typed: String? = null) {
    val action = actions.first { "${it.title}" == label }
    val intent = Intent(shadowOf(action.actionIntent).savedIntent)
    if (typed != null) {
      val results =
        Bundle().apply { putCharSequence(action.remoteInputs.single().resultKey, typed) }
      RemoteInput.addResultsToIntent(action.remoteInputs, intent, results)
    }
    NotificationReceiver().onReceive(context, intent)
  }

  @Test
  fun readsWhatTheServerEncrypted() {
    val key = "BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc="
    val box = "DtFI5efJQednkXug4aJcJtaHV9Rdg4dbpiw9CYLg" +
      "uMhPURFUCZylQU9QPzLItredD7nu56aKyD1od2kej32Crw=="
    assertEquals("Grüße ✓", JSONObject(PushBox.open(key, box)!!).getString("note"))
    assertNull(PushBox.open(PushBox.newKey(), box))
    assertNull(PushBox.open(key, "nonsense"))
  }

  @Test
  fun aTapReachesTheMachineOnce() {
    gets(question("ask"))
    val notification = shown().single()
    assertEquals("Question · Tidy up", notification.title())
    assertFalse(notification.isSilent())
    val link = shadowOf(notification.contentIntent).savedIntent.data!!
    assertEquals(listOf("one", THREAD), link.pathSegments)

    notification.tap("Yes")
    notification.tap("Yes")
    Outbox.sendAll(context)

    val post = server.nextPost()
    assertEquals("act", post.getString("type"))
    assertEquals(THREAD, post.getString("threadId"))
    assertEquals("ask", post.getString("alertId"))
    assertEquals("""{"type":"choose","option":0}""", post.getJSONObject("action").toString())
    assertEquals("Sent: Yes", shown().single().text())
    assertTrue(PhoneStore.change(context) { it.posts.isEmpty() })

    // The answer changed the thread, so its next question replaces the confirmation.
    gets(question("next"))
    shown().single().tap("Reply", typed = " Only the old ones ")
    Outbox.sendAll(context)
    val reply = server.nextPost()
    assertEquals("Only the old ones", reply.getJSONObject("action").getString("text"))
    assertTrue(reply.getString("id") != post.getString("id"))
  }

  @Test
  fun anAnswerWaitsForTheMachine() {
    server.says = 502 to "The tunnel has no server"
    gets(question("ask"))
    shown().single().tap("Yes")
    assertFalse(Outbox.sendAll(context))
    assertTrue(shown().single().text().startsWith("Not sent yet: Yes"))
    // The server does not know of the answer yet, so its news stays the same.
    gets(question("ask", "text" to "Delete these? It continues at 12:00"))
    assertTrue(shown().single().text().startsWith("Not sent yet: Yes"))

    server.says = 200 to """{"refusal":null}"""
    assertTrue(Outbox.sendAll(context))
    assertEquals("Sent: Yes", server.nextPost().let { shown().single().text() })
  }

  @Test
  fun aRefusedAnswerSaysWhyAndLeavesTheQuestion() {
    server.says = 200 to """{"refusal":"Pick one of the options."}"""
    gets(question("ask"))
    shown().single().tap("Reply", typed = "Maybe")
    Outbox.sendAll(context)

    val (question, refusal) = shown().sortedBy { it.title()!!.length }
    assertEquals("Question · Tidy up", question.title())
    assertEquals("Yes", "${question.actions.first().title}")
    assertEquals("Not sent · Question · Tidy up", refusal.title())
    assertEquals("Pick one of the options.\nYou wrote: Maybe", refusal.text())
  }

  @Test
  fun keepsTheOrderAndWhatTheOwnerTookAway() {
    val late = question("old")
    gets(question("ask"))
    gets(late)
    gets(question("ask", "text" to "Delete these files?"))
    assertEquals("Delete these files?", shown().single().text())
    assertTrue(shown().single().isSilent())

    val swipe = shadowOf(shown().single().deleteIntent).savedIntent
    manager.cancelAll()
    NotificationReceiver().onReceive(context, swipe)
    gets(question("ask", "text" to "Delete these 3 files?"))
    gets(clear())
    gets(question("ask"))
    assertTrue(shown().isEmpty())

    gets(question("next"))
    val lateClear = clear()
    gets(question("newest"))
    gets(lateClear)
    assertEquals(1, shown().size)
    gets(clear())
    assertTrue(shown().isEmpty())
  }

  @Test
  fun aThreadOnTheScreenHasNoNotificationUntilTheOwnerLeavesIt() {
    gets(question("before"))
    lifecycle.currentState = Lifecycle.State.RESUMED
    ThreadNotifications.setThreadOnScreen(context, ThreadKey("one", THREAD))
    ThreadNotifications.followScreen(context)
    assertTrue(shown().isEmpty())

    gets(question("ask"))
    gets(question("elsewhere", "threadId" to "other", "title" to "Elsewhere"))
    assertEquals("Elsewhere", shown().single().title())

    lifecycle.currentState = Lifecycle.State.CREATED
    ThreadNotifications.followScreen(context)
    assertEquals(
      listOf("Elsewhere", "Question · Tidy up"),
      shown().map { it.title() }.sortedBy { it }
    )
    ThreadNotifications.setThreadOnScreen(context, null)
  }

  @Test
  fun whatGuestsWroteStandsBesideTheThread() {
    val send = JSONObject().put("label", "Send").put("needsUnlock", true)
      .put("action", JSONObject().put("type", "guests").put("send", true))

    fun fromAnna(alertId: String) = question(
      alertId,
      "about" to "guests",
      "title" to "Message from Anna",
      "buttons" to JSONArray().put(send)
    )
    gets(question("ask"))
    gets(fromAnna("hello"))
    val both = shown().sortedBy { it.title() }
    assertEquals(listOf("Message from Anna", "Question · Tidy up"), both.map { it.title() })
    if (Build.VERSION.SDK_INT >= 31) {
      val needUnlock = both.map { it.actions.first().isAuthenticationRequired }
      assertEquals(listOf(true, false), needUnlock)
    }
    val link = shadowOf(both.first().contentIntent).savedIntent.data!!
    assertEquals(listOf("one", THREAD), link.pathSegments)

    lifecycle.currentState = Lifecycle.State.RESUMED
    ThreadNotifications.setThreadOnScreen(context, ThreadKey("one", THREAD))
    ThreadNotifications.followScreen(context)
    assertTrue(shown().isEmpty())
    ThreadNotifications.setThreadOnScreen(context, null)

    gets(question("next"))
    gets(fromAnna("more"))
    gets(clear())
    shown().single().tap("Send")
    Outbox.sendAll(context)
    val post = server.nextPost()
    assertEquals(THREAD, post.getString("threadId"))
    assertEquals("more", post.getString("alertId"))
  }

  @Test
  fun comesBackWhenThePhoneStarts() {
    gets(question("ask"))
    gets(question("no", "threadId" to "other", "title" to "Elsewhere"))
    val swipe = shown().single { it.title() == "Elsewhere" }.deleteIntent
    NotificationReceiver().onReceive(context, shadowOf(swipe).savedIntent)
    manager.cancelAll()

    StartReceiver().onReceive(context, Intent(Intent.ACTION_BOOT_COMPLETED))
    assertEquals("Question · Tidy up", shown().single().title())
    assertTrue(shown().single().isSilent())
  }

  @Test
  fun manyLateMessagesMakeOneSound() {
    gets(question("a", "threadId" to "a"))
    gets(question("b", "threadId" to "b"))
    SystemClock.sleep(5_000)
    gets(question("c", "threadId" to "c"))
    assertEquals(1, shown().count { it.isSilent() })
  }

  @Test
  fun aRemovedMachineGetsToKnowItAndIsSilent() {
    val second = FakeMachine("two")
    use(server, second)
    gets(question("ask"), from = second)
    gets(question("ask", "threadId" to "mine"))
    assertEquals(
      listOf("Delete these?\nOn Machine one", "Delete these?\nOn Machine two"),
      shown().map { "${it.extras.getCharSequence(Notification.EXTRA_BIG_TEXT)}" }.sorted()
    )

    use(server)
    Outbox.sendAll(context)
    assertEquals("remove", second.nextPost().getString("type"))
    gets(question("more"), from = second)
    assertEquals(1, shown().size)
    second.close()
  }
}
