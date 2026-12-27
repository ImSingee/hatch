package dev.hatch.client

import android.content.pm.PackageManager
import android.os.Build
import android.util.Log
import dev.hatch.shell.InstanceOrigin
import dev.hatch.shell.LocalAddresses
import java.net.InetAddress
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.DelicateCoroutinesApi
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.GlobalScope
import kotlinx.coroutines.async
import kotlinx.coroutines.withTimeoutOrNull

/**
 * Android 17's local network permission: asked when the app is about to
 * reach an instance whose address is on the local network, or an App starts
 * a server there ([Servers]), never at launch. Declining it is the user's
 * choice: the instance then does not answer, and the App has no server.
 */
class LocalNetwork {
    private var screen: ShellActivity? = null
    private var asking: CompletableDeferred<Boolean?>? = null

    fun attach(activity: ShellActivity) {
        screen = activity
    }

    fun detach(activity: ShellActivity) {
        if (screen !== activity) return
        screen = null
        answered(null)
    }

    /** Whether the system would ask: Android 17 or later, not granted yet. */
    val mayAsk: Boolean
        get() {
            val screen = screen ?: return false
            return Build.VERSION.SDK_INT >= 37 &&
                screen.checkSelfPermission(PERMISSION) != PackageManager.PERMISSION_GRANTED
        }

    /** Asks for the permission if [origin] lives on the local network; returns once the user answered. */
    suspend fun allow(origin: String) {
        if (!mayAsk) return
        val host = InstanceOrigin.parts(origin)?.host?.removePrefix("[")?.removeSuffix("]") ?: return
        if (!LocalAddresses.isMulticastDnsName(host) && !resolvesLocal(host)) return
        ask()
    }

    /** Asks for the permission; whether the user gave it, or null when the question went away unanswered. */
    suspend fun ask(): Boolean? {
        val screen = screen ?: return null
        val answer = asking ?: CompletableDeferred<Boolean?>().also {
            asking = it
            screen.requestLocalNetwork()
        }
        return answer.await().also { Log.i(TAG, "local network permission: $it") }
    }

    /** The system's request is gone: the user's answer, or null for none. */
    fun answered(granted: Boolean?) {
        asking?.complete(granted)
        asking = null
    }

    /** Resolved off the main thread, given up after a moment: an unknown answer asks nothing. */
    @OptIn(DelicateCoroutinesApi::class)
    private suspend fun resolvesLocal(host: String): Boolean {
        val lookup = GlobalScope.async(Dispatchers.IO) { runCatching { InetAddress.getAllByName(host).toList() }.getOrNull() }
        val addresses = withTimeoutOrNull(RESOLVE_MILLIS) { lookup.await() } ?: return false
        return LocalAddresses.anyLocal(addresses)
    }

    companion object {
        const val PERMISSION = "android.permission.ACCESS_LOCAL_NETWORK"
        private const val RESOLVE_MILLIS = 3_000L
        private const val TAG = "HatchLocalNetwork"
    }
}
