package dev.hatch.client

import android.annotation.SuppressLint
import android.content.ComponentName
import android.content.Context
import android.content.pm.PackageManager
import android.net.ConnectivityManager
import android.net.LinkProperties
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.util.Log
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.withResumed
import dev.hatch.app.core.AppDescription
import dev.hatch.app.core.AppStorage
import dev.hatch.shell.AppSessionEvents
import dev.hatch.shell.DeviceAccount
import dev.hatch.shell.DeviceHttp
import dev.hatch.shell.DeviceHttpHost
import dev.hatch.shell.DeviceHttpNetworks
import dev.hatch.shell.DeviceHttpPlace
import dev.hatch.shell.DeviceHttpRun
import dev.hatch.shell.DeviceHttpServed
import java.net.Inet4Address
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

/**
 * The Apps' HTTP servers on this device (`docs/device-http.md`): what
 * [DeviceHttpHost] needs of Android. On the main thread.
 */
class Servers(private val app: HatchApplication, private val shell: Shell) {
    /** False in the app of an App that has no server: its manifest lacks what one needs. */
    private val offered = isOffered(app)
    private val networks = LanNetworks(app) { host.networkChanged() }
    private val kept = app.getSharedPreferences("servers", Context.MODE_PRIVATE)

    /** While somebody who was let in is connected, and a moment for everyone else: a device that sleeps would leave them without the answer. */
    private val awake =
        app.getSystemService(PowerManager::class.java)?.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "$TAG:connected")?.apply { setReferenceCounted(false) }

    val host: DeviceHttpHost =
        DeviceHttpHost(
            shell.scope,
            DeviceHttpHost.Shell(
                store = { shell.alarms.consents(it) },
                directory = { AppStorage.accountDirectory(BuiltInPlatformUi.apps(app, it.origin), AppStorage.accountKey(it.user)) },
                ask = { account, appId -> shell.alarms.standing.ask(account, appId) },
                networks = networks,
                changed = ::changed,
                busy = ::busy,
                now = SystemClock::elapsedRealtime,
                mayListen = ::mayListen,
                log = { Log.i(TAG, it) },
            ),
        )

    /** The servers that go on off screen, which [ServerService] shows. */
    val held: List<DeviceHttpServed>
        get() = host.served.filter { it.state.inBackground }

    init {
        if (offered) networks.start()
        shell.scope.launch { HostText.languages.collect { ServerService.running?.show() } }
    }

    /** For a run of [described] in a window; null where it may have no server. */
    fun run(account: DeviceAccount, described: AppDescription, events: AppSessionEvents, onScreen: () -> Boolean, send: (String, Map<String, Any?>) -> Unit): DeviceHttpRun? =
        if (offered) host.run(account, described, events.session, events.hold, onScreen, send) else null

    private fun changed(served: List<DeviceHttpServed>) {
        // One that pauses off screen would end as the device locks itself.
        shell.shownScreen?.staysOn(served.any { it.isReachable && !it.state.inBackground })
        ServerService.follow(app, held.isNotEmpty()) { shell.scope.launch { host.stopHeld() } }
        shell.serversChanged(served)
        if (held.isNotEmpty()) shell.scope.launch { askToShow() }
    }

    /** No timeout: every connection has an end ([DeviceHttp]). */
    @SuppressLint("WakelockTimeout")
    private fun busy(connected: Boolean) {
        if (connected) awake?.acquire() else if (awake?.isHeld == true) awake.release()
    }

    /** Android 17 lets no app take connections from the local network before the user allowed it. */
    private suspend fun mayListen(): Boolean? {
        if (!shell.localNetwork.mayAsk) return true
        val allowed = shell.localNetwork.ask()
        // The system answers before the App is in front of the user again.
        if (allowed == true) withTimeoutOrNull(BACK_MILLIS) { shell.shownScreen?.lifecycle?.withResumed {} }
        return allowed
    }

    /** Once: without the permission the system keeps the notification, and its "Stop", to itself. */
    private suspend fun askToShow() {
        if (Build.VERSION.SDK_INT < 33 || app.checkSelfPermission(Glances.NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) return
        if (kept.getBoolean(ASKED, false)) return
        val screen = shell.shownScreen?.takeIf { it.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED) } ?: return
        kept.edit().putBoolean(ASKED, true).apply()
        screen.askForNotifications()
        ServerService.running?.show()
    }

    companion object {
        private const val TAG = "HatchServers"
        private const val ASKED = "asked-for-notifications"
        private const val BACK_MILLIS = 3_000L

        fun isOffered(context: Context): Boolean =
            try {
                context.packageManager.getServiceInfo(ComponentName(context, ServerService::class.java), 0)
                true
            } catch (_: PackageManager.NameNotFoundException) {
                false
            }

        /** What the user is asked before an App has a server for those [scope] names: the title, for the App's name, and the rest. */
        fun question(context: Context, scope: Map<String, List<String>>): Pair<Int, String> =
            when (DeviceHttp.Access.of(scope)) {
                DeviceHttp.Access.LINK -> R.string.consent_server_title to HostText.get(context, R.string.consent_server)
                DeviceHttp.Access.OPEN -> R.string.consent_server_open_title to HostText.get(context, R.string.consent_server_open)
            }
    }
}

/** The Wi-Fi and Ethernet networks this device is in, one address each, as the system tells of them. */
private class LanNetworks(context: Context, private val changed: () -> Unit) : DeviceHttpNetworks {
    private class Known(var capabilities: NetworkCapabilities? = null, var link: LinkProperties? = null)

    private val connectivity = context.getSystemService(ConnectivityManager::class.java)
    private val known = linkedMapOf<Network, Known>()
    private var places = emptyList<DeviceHttpPlace>()

    override fun places() = places

    fun start() {
        // Without a word on the internet: one that leads nowhere else has devices in it too.
        val request =
            NetworkRequest.Builder().addTransportType(NetworkCapabilities.TRANSPORT_WIFI).addTransportType(NetworkCapabilities.TRANSPORT_ETHERNET).build()
        connectivity?.registerNetworkCallback(
            request,
            object : ConnectivityManager.NetworkCallback() {
                override fun onCapabilitiesChanged(network: Network, capabilities: NetworkCapabilities) =
                    look { known.getOrPut(network, ::Known).capabilities = capabilities }

                override fun onLinkPropertiesChanged(network: Network, link: LinkProperties) = look { known.getOrPut(network, ::Known).link = link }

                override fun onLost(network: Network) = look { known -= network }
            },
            Handler(Looper.getMainLooper()),
        )
    }

    private fun look(change: () -> Unit) {
        change()
        val now = known.flatMap { (network, its) -> places(network, its.capabilities ?: return@flatMap emptyList(), its.link ?: return@flatMap emptyList()) }
        if (now == places) return
        places = now
        changed()
    }

    private fun places(network: Network, capabilities: NetworkCapabilities, link: LinkProperties): List<DeviceHttpPlace> =
        link.linkAddresses.mapNotNull { its ->
            val address = its.address as? Inet4Address ?: return@mapNotNull null
            DeviceHttpPlace.of(
                DeviceHttpPlace.Network(
                    address,
                    its.prefixLength,
                    network.networkHandle,
                    isLan = capabilities.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) || capabilities.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET),
                    isVpn = capabilities.hasTransport(NetworkCapabilities.TRANSPORT_VPN) || !capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN),
                    isOwn = Build.VERSION.SDK_INT >= 35 && capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_LOCAL_NETWORK),
                )
            )
        }
}
