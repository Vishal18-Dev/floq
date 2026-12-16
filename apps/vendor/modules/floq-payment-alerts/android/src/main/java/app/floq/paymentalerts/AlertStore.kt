package app.floq.paymentalerts

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject

/**
 * Payment alerts waiting to reach the floq server, kept on the phone so none
 * is lost when the shop's internet drops or the app is closed. The app sends
 * them when it can and removes each one the server has answered.
 */
object AlertStore {
  private const val PREFS = "floq_payment_alerts"
  private const val KEY_QUEUE = "queue"
  private const val KEY_PACKAGES = "packages"
  private const val MAX_ITEMS = 300
  private const val MAX_AGE_MS = 48L * 60 * 60 * 1000

  // Business and personal UPI apps small shops use. The app can replace this
  // list (setPackages) without a new APK.
  val DEFAULT_PACKAGES = setOf(
    "com.phonepe.app.business",                   // PhonePe Business
    "com.phonepe.app",                            // PhonePe
    "com.paytm.business",                         // Paytm for Business
    "net.one97.paytm",                            // Paytm
    "com.bharatpe.app",                           // BharatPe for Business
    "com.google.android.apps.nbu.paisa.merchant", // Google Pay for Business
    "com.google.android.apps.nbu.paisa.user",     // Google Pay
    "in.org.npci.upiapp",                         // BHIM
    "com.dreamplug.androidapp",                   // CRED
    "in.amazon.mShop.android.shopping"            // Amazon Pay
  )

  private fun prefs(ctx: Context) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

  @Synchronized
  fun packages(ctx: Context): Set<String> =
    prefs(ctx).getStringSet(KEY_PACKAGES, null)?.toSet() ?: DEFAULT_PACKAGES

  @Synchronized
  fun setPackages(ctx: Context, list: List<String>) {
    prefs(ctx).edit().putStringSet(KEY_PACKAGES, list.toSet()).apply()
  }

  /** Adds an alert; false when it was already queued. */
  @Synchronized
  fun add(ctx: Context, alert: JSONObject): Boolean {
    val now = System.currentTimeMillis()
    val current = read(ctx)
    val kept = JSONArray()
    var duplicate = false
    for (i in 0 until current.length()) {
      val a = current.getJSONObject(i)
      if (now - a.optLong("postedAt", now) > MAX_AGE_MS) continue
      if (a.optString("id") == alert.optString("id")) duplicate = true
      kept.put(a)
    }
    if (!duplicate) kept.put(alert)
    // Oldest first; drop the oldest past the cap.
    val start = maxOf(0, kept.length() - MAX_ITEMS)
    val out = JSONArray()
    for (i in start until kept.length()) out.put(kept.get(i))
    prefs(ctx).edit().putString(KEY_QUEUE, out.toString()).apply()
    return !duplicate
  }

  @Synchronized
  fun list(ctx: Context): List<Map<String, Any>> {
    val arr = read(ctx)
    val out = ArrayList<Map<String, Any>>()
    for (i in 0 until arr.length()) out.add(toMap(arr.getJSONObject(i)))
    return out
  }

  @Synchronized
  fun remove(ctx: Context, ids: List<String>) {
    val drop = ids.toSet()
    val arr = read(ctx)
    val out = JSONArray()
    for (i in 0 until arr.length()) {
      val a = arr.getJSONObject(i)
      if (!drop.contains(a.optString("id"))) out.put(a)
    }
    prefs(ctx).edit().putString(KEY_QUEUE, out.toString()).apply()
  }

  fun toMap(a: JSONObject): Map<String, Any> = mapOf(
    "id" to a.optString("id"),
    "packageName" to a.optString("packageName"),
    "title" to a.optString("title"),
    "text" to a.optString("text"),
    "postedAt" to a.optLong("postedAt").toDouble()
  )

  private fun read(ctx: Context): JSONArray =
    try { JSONArray(prefs(ctx).getString(KEY_QUEUE, "[]")) } catch (e: Exception) { JSONArray() }
}
