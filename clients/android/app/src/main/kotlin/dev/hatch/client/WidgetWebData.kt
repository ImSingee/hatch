package dev.hatch.client

import android.util.Log
import android.webkit.CookieManager
import android.webkit.WebStorage
import androidx.webkit.WebStorageCompat
import androidx.webkit.WebViewFeature
import kotlin.coroutines.resume
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

/**
 * What web widgets keep in WebView's default profile. NSH's `incognito`
 * keeps no website data apart on Android: a web widget's handoff cookie (a
 * session cookie of the account) and what its page stores land in the
 * profile every NSH web view shares, and stay there after the view.
 */
object WidgetWebData {
    private const val TAG = "HatchWidgets"

    private suspend fun origins(storage: WebStorage): Map<*, *> =
        suspendCancellableCoroutine { done -> storage.getOrigins { done.resume(it ?: emptyMap<Any, Any>()) } }

    /**
     * Deletes every cookie and all storage of the default profile, and
     * answers whether WebView then reports none: false when it still holds
     * some or WebView cannot start (missing, being updated). Only
     * `deleteBrowsingData` deletes Cache Storage and service workers; a
     * WebView without it gets the older calls, and a page that used those
     * keeps the next account from starting until WebView is updated.
     */
    suspend fun clear(): Boolean =
        withContext(Dispatchers.Main) {
            try {
                val cookies = CookieManager.getInstance()
                val storage = WebStorage.getInstance()
                if (WebViewFeature.isFeatureSupported(WebViewFeature.DELETE_BROWSING_DATA)) {
                    withTimeoutOrNull(30_000) {
                        suspendCancellableCoroutine<Unit> { done -> WebStorageCompat.deleteBrowsingData(storage) { done.resume(Unit) } }
                    } ?: return@withContext false
                }
                withTimeoutOrNull(10_000) {
                    suspendCancellableCoroutine<Unit> { done -> cookies.removeAllCookies { done.resume(Unit) } }
                } ?: return@withContext false
                cookies.flush()
                storage.deleteAllData()
                // WebView deletes storage on a thread of its own, and keeps listing an origin it emptied
                // (with no usage): done once none uses any.
                val cleared =
                    withTimeoutOrNull(10_000) {
                        while (origins(storage).values.any { (it as? WebStorage.Origin)?.usage != 0L }) delay(100)
                        true
                    } ?: false
                cleared && !cookies.hasCookies()
            } catch (error: Exception) {
                Log.e(TAG, "could not clear what web widgets kept", error)
                false
            }
        }
}
