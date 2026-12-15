package app.floq.paymentalerts

import android.app.Notification
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import org.json.JSONObject

/**
 * Sees the notifications Android shows, keeps only those from the owner's
 * UPI apps that mention a rupee amount, and queues them for the app. Parsing
 * ("received ₹55.02") happens in the app's JavaScript, so it can be fixed by
 * an over-the-air update when a UPI app changes its wording.
 */
class PaymentAlertListener : NotificationListenerService() {
  private val amount = Regex("(₹|rs\\.?|inr)\\s*[0-9]", RegexOption.IGNORE_CASE)

  override fun onNotificationPosted(sbn: StatusBarNotification?) {
    if (sbn == null) return
    try {
      val ctx = applicationContext
      if (!AlertStore.packages(ctx).contains(sbn.packageName)) return
      val extras = sbn.notification?.extras ?: return
      val title = extras.getCharSequence(Notification.EXTRA_TITLE)?.toString() ?: ""
      val text = listOfNotNull(
        extras.getCharSequence(Notification.EXTRA_TEXT)?.toString(),
        extras.getCharSequence(Notification.EXTRA_BIG_TEXT)?.toString(),
        extras.getCharSequence(Notification.EXTRA_SUB_TEXT)?.toString()
      ).filter { it.isNotBlank() }.distinct().joinToString(" · ")
      // Only alerts that carry an amount; everything else is never stored.
      if (!amount.containsMatchIn("$title $text")) return

      val alert = JSONObject()
        .put("id", "${sbn.packageName}:${sbn.id}:${sbn.postTime}")
        .put("packageName", sbn.packageName)
        .put("title", title.take(200))
        .put("text", text.take(500))
        .put("postedAt", sbn.postTime)
      if (AlertStore.add(ctx, alert)) FloqPaymentAlertsModule.emit(AlertStore.toMap(alert))
    } catch (e: Exception) {
      // Never crash the listener over one odd notification.
    }
  }
}
