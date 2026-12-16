package app.floq.paymentalerts

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import android.service.notification.NotificationListenerService
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/** JS side: apps/vendor/src/services/paymentAlerts.ts */
class FloqPaymentAlertsModule : Module() {
  companion object {
    @Volatile private var instance: FloqPaymentAlertsModule? = null

    fun emit(alert: Map<String, Any>) {
      try { instance?.sendEvent("onAlert", alert) } catch (e: Exception) { /* app not listening */ }
    }
  }

  private val context: Context
    get() = appContext.reactContext ?: throw IllegalStateException("No React context")

  private fun component() = ComponentName(context, PaymentAlertListener::class.java)

  private fun enabled(): Boolean {
    val flat = Settings.Secure.getString(context.contentResolver, "enabled_notification_listeners") ?: return false
    val me = component()
    return flat.split(":").any { ComponentName.unflattenFromString(it) == me }
  }

  private fun open(intent: Intent): Boolean = try {
    context.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    true
  } catch (e: Exception) {
    false
  }

  override fun definition() = ModuleDefinition {
    Name("FloqPaymentAlerts")
    Events("onAlert")

    OnCreate {
      instance = this@FloqPaymentAlertsModule
      // After an app update Android can leave the listener unbound; ask again.
      try {
        if (enabled()) NotificationListenerService.requestRebind(component())
      } catch (e: Exception) { }
    }
    OnDestroy {
      if (instance === this@FloqPaymentAlertsModule) instance = null
    }

    Function("isEnabled") { enabled() }

    Function("openAccessSettings") {
      val detail = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        Intent(Settings.ACTION_NOTIFICATION_LISTENER_DETAIL_SETTINGS)
          .putExtra(Settings.EXTRA_NOTIFICATION_LISTENER_COMPONENT_NAME, component().flattenToString())
      } else null
      (detail != null && open(detail)) || open(Intent("android.settings.ACTION_NOTIFICATION_LISTENER_SETTINGS"))
    }

    Function("isIgnoringBatteryOptimizations") {
      val pm = context.getSystemService(Context.POWER_SERVICE) as PowerManager
      pm.isIgnoringBatteryOptimizations(context.packageName)
    }

    // App info, where Xiaomi / Oppo / Vivo keep "Battery saver: No restrictions".
    Function("openBatterySettings") {
      open(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${context.packageName}")))
        || open(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))
    }

    Function("pending") { AlertStore.list(context) }

    Function("ack") { ids: List<String> -> AlertStore.remove(context, ids) }

    Function("getPackages") { AlertStore.packages(context).toList() }

    Function("setPackages") { list: List<String> -> AlertStore.setPackages(context, list) }
  }
}
