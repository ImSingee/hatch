package dev.hatch.client

import android.app.AlertDialog
import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Intent
import android.net.ConnectivityManager
import android.net.Network
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Log
import androidx.browser.customtabs.CustomTabsIntent
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.ProcessLifecycleOwner
import dev.hatch.app.core.AppStorage
import dev.hatch.app.core.PlatformUiGrant
import dev.hatch.app.core.StrictJson
import dev.hatch.app.core.UrlConnectionTransport
import dev.hatch.shell.ActionId
import dev.hatch.shell.AppEngine
import dev.hatch.shell.DeviceAccount
import dev.hatch.shell.DeviceHttpServed
import dev.hatch.shell.WaitingAlert
import dev.hatch.shell.WidgetWebDataOwner
import dev.hatch.shell.AnnouncementClient
import dev.hatch.shell.AnnouncementFeed
import dev.hatch.shell.AppPackages
import dev.hatch.shell.BlockingHttp
import dev.hatch.shell.CallScope
import dev.hatch.shell.CentralServer
import dev.hatch.shell.FileAnnouncementStore
import dev.hatch.shell.HatchLinks
import dev.hatch.shell.HostCall
import dev.hatch.shell.HostContract
import dev.hatch.shell.HostOpen
import dev.hatch.shell.HealthStore
import dev.hatch.shell.InstanceClient
import dev.hatch.shell.InstanceHost
import dev.hatch.shell.InstanceHostDelegate
import dev.hatch.shell.InstanceOrigin
import dev.hatch.shell.InstancePackageSource
import dev.hatch.shell.InstanceTrust
import dev.hatch.shell.OpenPlan
import dev.hatch.shell.PendingOpens
import dev.hatch.shell.PlatformUiChoice
import dev.hatch.shell.PlatformUiPackages
import dev.hatch.shell.PlatformUiRefresh
import dev.hatch.shell.RefreshSchedule
import dev.hatch.shell.Role
import dev.hatch.shell.RunningPackage
import dev.hatch.shell.ShellServices
import dev.hatch.shell.SystemClock
import dev.hatch.shell.ThemeGround
import java.io.File
import java.io.IOException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.asExecutor
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * The app's host for the platform UI, one per process: the saved instances
 * and the engine that runs the platform UI, for the instance picker or for
 * one signed-in instance. Switching stops the engine and starts the right
 * one ("One instance per engine"). The engine lives in the activity on
 * screen; without one, the shell remembers which engine to start when one
 * comes back. Everything here runs on the main thread.
 */
class Shell(private val app: HatchApplication) : InstanceHostDelegate, ShellServices {
    val scope = MainScope()
    val transport = UrlConnectionTransport()

    /** Where requests block: the instance's, and the Apps' host calls. */
    val network = Dispatchers.IO.asExecutor()
    val client = InstanceClient(BlockingHttp(transport, network))
    val instances =
        InstanceHost(
            KeystoreStorage(File(app.filesDir, "instances")),
            client,
            scope,
            SystemClock,
            // Plain http on loopback in development builds only.
            allowLoopbackHttp = BuildConfig.DEBUG,
        )

    /** What is different in the app made for one App; null in Hatch itself. */
    val standalone = StandaloneShell.of(app)

    /** Whether this app is for the App: any in Hatch itself. What an earlier build, for another App, left on the device goes. */
    val own: (origin: String, appId: String) -> Boolean = { origin, appId -> standalone?.links?.app?.isOwn(origin, appId) != false }

    /** The central server's announcements, for every engine; null in a build without one. */
    val announcements: AnnouncementFeed? =
        CentralServer.of(
                BuildConfig.CENTRAL_SERVER_URL,
                BuildConfig.CENTRAL_SERVER_KEYS.split(' ').filter { it.isNotEmpty() },
                allowLoopbackHttp = BuildConfig.DEBUG,
            )
            ?.let { server ->
                AnnouncementFeed(
                    server,
                    AnnouncementClient(
                        "android",
                        BuildConfig.VERSION_NAME,
                        BuildConfig.VERSION_CODE.toString(),
                        BuildConfig.RELEASE_CHANNEL,
                        Build.VERSION.RELEASE,
                    ),
                    BlockingHttp(transport, network),
                    FileAnnouncementStore(File(app.noBackupFilesDir, "announcements.json")),
                    scope,
                )
            }

    /** The Apps' home-screen widgets and Live Activities, of every instance. */
    val glances = Glances(app, this)

    /** The Apps' alarms, of every instance, and what the device's user lets the Apps use. */
    val alarms = Alarms(app, this)
    val questions = ConsentQuestions(this)

    /** The health data on this device; null where the Apps get none. */
    val health: HealthStore? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) SystemHealth.of(app) { shownScreen } else null

    /** The Apps' background tasks, of every instance. */
    val tasks = BackgroundApps(app, this)

    /** The Apps' sound and video: one player, whichever instance is on screen. */
    val media = AppMedia(app, this)

    /** The Apps' actions in the launcher, of every instance. */
    val actions = Actions(app, this)

    /** The Apps' HTTP servers on this device, of every instance. */
    val servers = Servers(app, this)
    val localNetwork = LocalNetwork()
    private val main = Handler(Looper.getMainLooper())

    private var screen: ShellActivity? = null

    init {
        // What Apps held in a run that stopped goes.
        scope.launch(Dispatchers.IO) { NativeDevice.dropEarlier(app) }
    }

    /** What the user downloads. */
    val downloads =
        Downloads(app, File(app.cacheDir, "downloads"), scope, network, { screen }) { name, why ->
            alert { activity ->
                AlertDialog.Builder(activity)
                    .setTitle(
                        name?.let { HostText.get(activity, R.string.could_not_download_named, it) }
                            ?: HostText.get(activity, R.string.could_not_download)
                    )
                    .setMessage(why)
                    .setPositiveButton(HostText.get(activity, R.string.ok), null)
            }
        }
    private var engine: PlatformEngine? = null

    /** The engine the shell runs, or starts once a screen is back. */
    private var role: Role? = null

    /** The role asked for last: a start waits until the call that asked has its answer, and only the newest runs. */
    private var pending: Role? = null

    /** Counts starts: a start that waits (for a permission) runs only if no newer one began meanwhile. */
    private var starts = 0

    /** The link (or opened push) waiting for a signed-in engine to listen. */
    private val opens = PendingOpens(android.os.SystemClock::elapsedRealtime)

    /** Each instance's one trust store, shared by everything started for it. */
    /** Whose data web widgets left in WebView's default profile (NSH's `incognito` keeps none apart on Android). */
    private val widgetData = WidgetWebDataOwner(File(app.noBackupFilesDir, "widget-web-data.json")) { WidgetWebData.clear() }

    private val waitingAlert = WaitingAlert<ShellActivity>()
    private val trusts = mutableMapOf<String, InstanceTrust>()

    /** Each instance's native App packages, in its one trust store. */
    private val appPackages = mutableMapOf<String, AppPackages>()

    /** Whether the app is in the foreground: a hidden App's background time runs only while it is not. */
    val inForeground: Boolean
        get() = ProcessLifecycleOwner.get().lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)

    /** How often the app left the screen. */
    private var departures = 0

    /** Another number for each time the app is in the foreground; null while it is not. */
    val stay: Int?
        get() = departures.takeIf { inForeground }

    /**
     * The instances' own platform UI packages; null when only the built-in
     * copy runs: the built-in grant is unreadable, or this is the app made
     * for one App, where an instance's copy may be one that shows the Desk
     * whatever `hello` says.
     */
    private val packages: PlatformUiPackages? =
        if (standalone != null) null
        else runCatching { PlatformUiGrant.read(StrictJson.read(BuiltInPlatformUi.grant(app)!!)) }
            .onFailure { Log.e(TAG, "the built-in grant is unreadable: instances' packages are not used", it) }
            .getOrNull()
            ?.let { grant ->
                PlatformUiPackages(
                    directory = { BuiltInPlatformUi.packages(app, it) },
                    trust = ::trust,
                    hostGrant = grant,
                    hostMajors = HostContract.MAJOR..HostContract.MAJOR,
                    hostBuild = BuiltInPlatformUi.digest(app),
                )
            }

    /** When the running engine checks its instance's package and trust material. */
    private var schedule: RefreshSchedule? = null

    private val connectivity = app.getSystemService(ConnectivityManager::class.java)

    /**
     * Whether the device was online at the last change: a check runs when it
     * comes back. Read at launch, so a launch offline checks once a network
     * arrives (the callback reports one that is there at once).
     */
    private var online = connectivity?.activeNetwork != null

    init {
        instances.delegate = this
        standalone?.let { instances.keepOnly(it.links.app.origin) }
        // The launcher shows words of the app's.
        scope.launch { HostText.languages.collect { actions.changed() } }
        announcements?.onChange = { engine?.host?.announcementsChanged(it) }
        announcements?.onFailure = { Log.w(TAG, "announcements: $it") }
        connectivity?.registerDefaultNetworkCallback(
            object : ConnectivityManager.NetworkCallback() {
                override fun onAvailable(network: Network) {
                    main.post { networkChanged(true) }
                }

                override fun onLost(network: Network) {
                    main.post { networkChanged(false) }
                }
            }
        )
        ProcessLifecycleOwner.get().lifecycle.addObserver(
            object : DefaultLifecycleObserver {
                /** The first start follows the launch, which checks nothing yet. */
                private var launched = false

                override fun onStart(owner: LifecycleOwner) {
                    glances.setForeground(true)
                    alarms.inFront()
                    health?.look()
                    tasks.scheduleSoon()
                    actions.inFront()
                    announcements?.setActive(true)
                    if (launched) enteredForeground() else launched = true
                }

                override fun onStop(owner: LifecycleOwner) {
                    departures += 1
                    announcements?.setActive(false)
                    glances.setForeground(false)
                    engine?.appActive(false)
                }
            }
        )
        // What web widgets of an account no longer signed in kept (an offline sign-out's cookie among it).
        scope.launch { widgetData.sweep(::signedInUser) }
        // A sign-out the app stopped in: the instance shows signed out until this ends it.
        for (origin in instances.interruptedSignOuts) {
            scope.launch { instances.signOut(origin) { moveAside -> if (moveAside) appsSignedOut(origin) } }
        }
        // What a sign-out moved aside and did not delete (it failed, or the app stopped first).
        scope.launch(Dispatchers.IO) {
            for (instance in File(app.filesDir, "apps").listFiles(File::isDirectory).orEmpty()) {
                if (!AppStorage.deleteForgotten(instance)) Log.e(TAG, "some of what the Apps saved for a signed-out account is still on the device")
            }
        }
    }

    // Screens

    /** What web Apps of an earlier launch left is deleted once, after the first screen is up. */
    private var webProfilesSwept = false

    /**
     * WebView starts on this thread: not in a process that only draws a
     * widget or runs a tap, which has no screen.
     */
    private fun sweepWebProfiles() {
        if (webProfilesSwept) return
        webProfilesSwept = true
        Looper.myQueue().addIdleHandler {
            scope.launch { WebProfiles.ready(app) }
            false
        }
    }

    /** The screen, while there is one that can show something over it. */
    val shownScreen: ShellActivity?
        get() = screen?.takeUnless { it.isFinishing }

    /** An activity is on screen: it runs the engine the shell is on (at launch: the last instance, else the picker). */
    fun attach(activity: ShellActivity) {
        screen?.let { detach(it) }
        screen = activity
        localNetwork.attach(activity)
        sweepWebProfiles()
        // A session that ended while no screen was there sends the picker.
        val kept = role?.takeIf { it !is Role.SignedIn || instances.session(it.origin) != null }
        start(pending ?: kept ?: instances.launchRole)
        pending = null
        // A dialog asked for while no screen was there, after the screen's own start.
        main.post { if (screen === activity && !activity.isFinishing) waitingAlert.attached(activity) }
    }

    /** The activity goes away: its engine goes with it; a sign-in under way does not. */
    fun detach(activity: ShellActivity) {
        if (screen !== activity) return
        stopEngine(keepSignIn = true)
        localNetwork.detach(activity)
        downloads.detached()
        // A question over this screen went with it.
        glances.ask.answered(seen = false)
        screen = null
    }

    // Links

    /**
     * The instance the app shows: the one asked for last (its engine may
     * still be starting), or before the first start the one it starts with.
     */
    private val shownInstance: String?
        get() = ((pending ?: role ?: instances.launchRole) as? Role.SignedIn)?.origin

    /**
     * Opens a `hatch:` link the system or a web App handed the app (this
     * build's own scheme in a development build). False for any other
     * address; a malformed link opens nothing.
     */
    fun openUrl(url: String): Boolean {
        var text = url
        val scheme = BuildConfig.URL_SCHEME
        if (scheme != "hatch" && text.startsWith("$scheme:", ignoreCase = true)) text = "hatch:" + text.substring(scheme.length + 1)
        if (!HatchLinks.isLink(text)) return false
        val link = HatchLinks.parse(text, allowLoopbackHttp = BuildConfig.DEBUG)
        if (link == null) {
            Log.i(TAG, "ignored a link this app cannot open")
            return true
        }
        open(HostOpen.Link(link.path), link.instance, trusted = false)
        return true
    }

    /**
     * Sends [open] to the engine of the instance it names (null: the one
     * shown), once that engine listens ([OpenPlan]): after the user agreed
     * to leave the instance shown, unless [trusted]. The app made for one
     * App hands what is not that App's to Hatch.
     */
    fun open(open: HostOpen, instance: String?, trusted: Boolean) {
        if (standalone?.takes(open, instance) == false) return
        when (val plan = OpenPlan.of(instance, trusted, shownInstance) { instances.session(it) != null }) {
            is OpenPlan.Deliver -> {
                opens.put(open, plan.origin)
                deliverOpen()
            }
            OpenPlan.Hold -> {
                opens.put(open, null)
                deliverOpen()
            }
            is OpenPlan.SwitchTo -> {
                if (!plan.confirm) return switchTo(plan.origin, open)
                val name = InstanceOrigin.displayName(plan.origin)
                alert { screen ->
                    AlertDialog.Builder(screen)
                        .setTitle(HostText.get(screen, R.string.open_on_title, name))
                        .setMessage(HostText.get(screen, if (open is HostOpen.Push) R.string.open_on_push else R.string.open_on_link))
                        .setNegativeButton(HostText.get(screen, R.string.cancel), null)
                        .setPositiveButton(HostText.get(screen, R.string.open_on_confirm)) { _, _ -> switchTo(plan.origin, open) }
                }
            }
            is OpenPlan.Unavailable -> {
                val name = InstanceOrigin.displayName(plan.origin)
                alert { screen ->
                    AlertDialog.Builder(screen)
                        .setTitle(HostText.get(screen, R.string.not_signed_in_title, name))
                        .setMessage(HostText.get(screen, R.string.not_signed_in_message, HostText.appName(screen)))
                        .setPositiveButton(HostText.get(screen, R.string.ok), null)
                }
            }
        }
    }

    /**
     * To [origin], from its widget that asks to sign in again: the picker,
     * which lists it, or its platform UI if it was signed in to since.
     */
    fun signIn(origin: String) {
        if (instances.session(origin) != null) {
            if (shownInstance != origin) instances.select(origin)
        } else if ((pending ?: role) != Role.Picker) {
            startEngine(Role.Picker)
        }
    }

    private fun switchTo(origin: String, open: HostOpen) {
        opens.put(open, origin)
        if (shownInstance == origin) return deliverOpen()
        // Signed out meanwhile: the open waits, and goes with the session.
        if (instances.select(origin)["selected"] != true) opens.drop(origin)
    }

    /** An engine said `hello`: the open waiting for its instance goes to it. */
    fun listening(engine: PlatformEngine) {
        if (this.engine !== engine) return
        deliverOpen()
        if (pending == null) standalone?.listening(engine)
    }

    /** The user chose a shortcut of the icon ([StandaloneShell]). An engine about to be replaced does not get it. */
    fun shortcut(command: String?) {
        screen?.exitFullscreen()
        standalone?.perform(command, engine?.takeIf { it.listening && pending == null })
    }

    /** Hands the waiting open to the running engine if it is the one it waits for and it listens. */
    private fun deliverOpen() {
        // An engine about to be replaced never takes it: the next one does.
        if (pending != null) return
        val engine = engine?.takeIf { it.listening } ?: return
        val origin = (engine.role as? Role.SignedIn)?.origin ?: return
        val open = opens.take(origin) ?: return
        // An engine not given the capability does not listen for the event.
        if (open.capability !in engine.host.implemented) return
        // What it opens may show beside an App, or under it.
        screen?.exitFullscreen()
        engine.send(open.event.wire, open.data)
    }

    /** The Apps' servers changed: the platform UI marks them in its list of Apps. */
    fun serversChanged(served: List<DeviceHttpServed>) {
        engine?.let { engine -> engine.host.serversChanged(served.filter { it.account.origin == (engine.role as? Role.SignedIn)?.origin }) }
    }

    /** An App lies over the platform UI in full screen, or no longer does. */
    fun covered(covered: Boolean) {
        engine?.host?.covered(covered)
    }

    /** Shows a dialog on the screen, or on the next one when none is there. */
    private fun alert(build: (ShellActivity) -> AlertDialog.Builder) {
        main.post { waitingAlert.show(screen?.takeUnless { it.isFinishing }) { it.exitFullscreen(); build(it).show() } }
    }

    /** The system's back that no engine took by itself (see `ShellRoot`): the platform UI's own, else false and the app goes to the background. */
    fun back(): Boolean = engine?.view?.handleBack() == true

    /** The screen's configuration changed; the activity keeps its engine through it. */
    fun configurationChanged() {
        engine?.configurationChanged()
    }

    // Engines

    /** The instance's native App packages. */
    fun appPackages(origin: String): AppPackages =
        appPackages.getOrPut(origin) {
            AppPackages(File(BuiltInPlatformUi.apps(app, origin), "packages"), trust(origin)) {
                // An App's open revoked more in the store the platform UI runs from: that UI is checked now.
                if ((engine?.role as? Role.SignedIn)?.origin == origin) schedule?.recheck()
            }
        }

    /** What runs the App now. */
    fun appEngine(origin: String, appId: String): AppEngine = engineOf(origin)?.appEngine(appId) ?: AppEngine.None

    /** Returns once the App that starts now runs or failed to. */
    suspend fun appStarted(origin: String, appId: String) {
        engineOf(origin)?.appStarted(appId)
    }

    private fun engineOf(origin: String) = engine?.takeIf { (it.role as? Role.SignedIn)?.origin == origin }

    /**
     * An App's call or open, or a download, was refused the session's [token]
     * with HTTP 401. An App's backend or a reverse proxy may have said it, so
     * [origin] is asked whether the session ended: by the platform UI that
     * shows it, or from here for an App a widget's tap runs without one.
     */
    fun appsUnauthorized(origin: String, token: String) {
        val engine = engine
        if (engine != null && (engine.role as? Role.SignedIn)?.origin == origin) return engine.host.refused(token)
        scope.launch { if (instances.confirmsRefusal(origin, token)) sessionRefused(origin, token) }
    }

    /** The instance refused the session's [token]: it ended, and the picker replaces an engine that showed it. */
    fun sessionRefused(origin: String, token: String) {
        if (instances.expire(origin, token) && (engine?.role as? Role.SignedIn)?.origin == origin) startEngine(Role.Picker)
    }

    /** Ends the running Apps of [origin] whose release key was revoked, on screen or for a widget's tap. */
    private fun endRevokedApps(origin: String, revocations: String?) {
        val revoked: suspend (RunningPackage) -> Boolean = { appPackages(origin).revoked(it, revocations) }
        scope.launch { glances.headless.endRevoked(origin, revoked) }
        val apps = engine?.takeIf { (it.role as? Role.SignedIn)?.origin == origin }?.apps ?: return
        scope.launch { apps.endRevoked(revoked) }
    }

    /** The instance's one trust store. */
    private fun trust(origin: String): InstanceTrust =
        trusts.getOrPut(origin) {
            InstanceTrust(
                BuiltInPlatformUi.instanceFiles(app, origin),
                scratch = File(app.cacheDir, "trust-scratch"),
                revoking = { revocations -> endRevokedApps(origin, revocations) },
                makeStore = ::NshStore,
            )
        }

    /**
     * Stops the engine and starts [role]'s: for a signed-in instance, the
     * instance's package if one on this device passes every check, else the
     * built-in copy; an instance on the local network once the user allows
     * reaching it. The network is not waited for.
     */
    private fun start(role: Role, builtIn: Boolean = false) {
        starts += 1
        val start = starts
        this.role = role
        stopEngine()
        if (role !is Role.SignedIn) {
            // No widget runs now: what those of an account signed out of, removed or expired kept goes.
            scope.launch { widgetData.sweep(::signedInUser) }
            forgetLanguage()
        }
        val screen = screen ?: return
        if (role !is Role.SignedIn) return run(role, screen, PlatformUiChoice.BuiltIn)
        glances.syncSoon()
        // Those an expired session left wait for this sign-in.
        tasks.scheduleSoon()
        // Another account's alarms, sound and actions on this instance end with this one's sign-in.
        scope.launch {
            // Who that is, is asked before each: by the end of the one before it may be yet another.
            signedInUser(role.origin)?.let { alarms.host.signedOut(role.origin, except = it) }
            signedInUser(role.origin)?.let { media.center.signedOut(role.origin, except = it) }
            signedInUser(role.origin)?.let {
                actions.signedOut(role.origin, except = it)
                actions.center.read(role.origin)
            }
        }
        scope.launch {
            if (localNetwork.mayAsk) localNetwork.allow(role.origin)
            if (start != starts || this@Shell.screen !== screen) return@launch
            // Its web widgets write into WebView's one shared profile: never on another account's data.
            val user = signedInUser(role.origin)
            if (user == null || !widgetData.claim(role.origin, user)) {
                if (start != starts || this@Shell.screen !== screen) return@launch
                instances.couldNotStart(role.origin)
                start(Role.Picker)
                if (user != null) couldNotOpen(role.origin, IOException(HostText.get(screen, R.string.widget_data_left)))
                return@launch
            }
            if (start != starts || this@Shell.screen !== screen) return@launch
            val choice = (if (builtIn) null else packages?.choose(role.origin)) ?: PlatformUiChoice.BuiltIn
            if (start == starts && this@Shell.screen === screen) {
                run(role, screen, choice)
            } else {
                (choice as? PlatformUiChoice.Instance)?.opened?.close()
            }
        }
    }

    /**
     * The language the last user chose is kept while someone is signed in to
     * a saved instance; the next user's screens follow the device.
     */
    private fun forgetLanguage() {
        if (!instances.anySignedIn) HostText.language = null
    }

    private fun signedInUser(origin: String): String? = instances.session(origin)?.second?.id

    private fun stopEngine(keepSignIn: Boolean = false) {
        schedule?.stop()
        schedule = null
        engine?.stop(keepSignIn)
        engine = null
        // The next engine lies on the built-in theme until it read one.
        screen?.show(ThemeGround.BUILT_IN, ThemeGround.BUILT_IN)
    }

    private fun run(role: Role, screen: ShellActivity, choice: PlatformUiChoice) {
        val next = PlatformEngine(screen, role, this)
        screen.show(next.view)
        engine = next
        try {
            next.load(choice) { failedStart(next) }
            screen.showFailure(null)
        } catch (error: Exception) {
            Log.e(TAG, "cannot start the platform UI", error)
            next.stop()
            engine = null
            if (choice is PlatformUiChoice.Instance) {
                // Nothing here is the package's fault (the host's storage or grant): the built-in copy, then the picker.
                choice.opened.close()
                return run(role, screen, PlatformUiChoice.BuiltIn)
            }
            if (role is Role.SignedIn) {
                // Nothing here is the instance's doing (the host's storage or grant): the picker, and why.
                instances.couldNotStart(role.origin)
                start(Role.Picker)
                return couldNotOpen(role.origin, error)
            }
            screen.showFailure(HostText.get(screen, R.string.could_not_start, HostText.appName(screen)))
            return
        }
        if (role is Role.SignedIn) watch(role, next)
    }

    /** The instance's package did not start: it runs no more on this build, and the built-in copy starts. */
    private fun failedStart(engine: PlatformEngine) {
        val role = engine.role as? Role.SignedIn ?: return
        val running = engine.running ?: return
        if (this.engine !== engine) return
        scope.launch {
            // Refused before the restart, off the main thread.
            packages?.refuse(role.origin, running.sha256)
            if (this@Shell.engine !== engine) return@launch
            // The built-in copy, not another package staged meanwhile: that one runs from the next start.
            start(role, builtIn = true)
        }
    }

    /**
     * Checks the instance's package and trust in the background while its
     * engine runs: a newer package runs from the next start; a revocation of
     * the package that runs restarts the engine at once.
     */
    private fun watch(role: Role.SignedIn, engine: PlatformEngine) {
        val packages = packages ?: return
        val origin = role.origin
        val schedule =
            RefreshSchedule(scope) {
                val token = instances.session(origin)?.first
                if (this.engine !== engine || token == null) return@RefreshSchedule true
                val source = InstancePackageSource(origin, token, transport, network)
                try {
                    val found = packages.refresh(origin, source, engine.running)
                    Log.i(TAG, "platform UI package check: $found")
                    // The built-in copy, as for a package that did not start.
                    if (found == PlatformUiRefresh.Revoked && this.engine === engine) start(role, builtIn = true)
                    true
                } catch (cancelled: CancellationException) {
                    // The engine stopped, or the instance was removed, during the check.
                    currentCoroutineContext().ensureActive()
                    true
                } catch (error: Exception) {
                    Log.i(TAG, "platform UI package check failed: $error")
                    false
                }
            }
        this.schedule = schedule
        schedule.now()
    }

    private fun networkChanged(online: Boolean) {
        val back = online && !this.online
        this.online = online
        if (back) schedule?.now()
    }

    /** The app is back in front: the session may have ended meanwhile, and the themes may have changed. */
    private fun enteredForeground() {
        schedule?.now()
        engine?.appActive(true)
        val host = engine?.host ?: return
        host.refreshThemes()
        scope.launch { host.checkSession() }
    }

    fun localNetworkAnswered(granted: Boolean?) = localNetwork.answered(granted)

    /** Before the picker reaches an instance: the local network permission, if it lives there. */
    suspend fun beforeCall(call: HostCall, data: Any?) {
        if (call != HostCall.InstancesAdd && call != HostCall.SignInBegin) return
        if (!localNetwork.mayAsk) return
        val origin = ((data as? Map<*, *>)?.get("origin") as? String)?.let(InstanceOrigin::normalize) ?: return
        localNetwork.allow(origin)
    }

    // InstanceHostDelegate

    override fun startEngine(role: Role) {
        // After the call that asked has its answer, and on a later turn, so
        // the engine that asked receives it before it stops.
        pending = role
        CallScope.afterReply {
            main.post {
                val next = pending ?: return@post
                if (screen == null) return@post
                pending = null
                start(next)
            }
        }
    }

    override fun signInEnded(attemptId: String, outcome: String) {
        // One that failed may have dropped the session it was to replace.
        forgetLanguage()
        engine?.host?.signInEnded(attemptId, outcome)
    }

    override fun signedOut(origin: String) = forgetLanguage()

    /** What users shared from the Apps of [origin] goes with its session. */
    private fun dropShared(origin: String) {
        val delete = NativeDevice.dropShared(origin)
        scope.launch(Dispatchers.IO) { delete() }
    }

    override suspend fun willSignOut(origin: String, token: String?) {
        opens.drop(origin)
        downloads.stopAll(origin)
        dropShared(origin)
        // Here too: [appsSignedOut] does not run where the start of the sign-out could not be saved.
        glances.headless.stop(origin)
        servers.host.end(origin)
        tasks.host.signedOut(origin)
        alarms.host.signedOut(origin)
        media.center.signedOut(origin)
        actions.signedOut(origin)
        try {
            glances.host.signedOut(origin)
        } catch (error: IOException) {
            // It shows nothing any more; the file is another account's to replace, and goes with the instance.
            Log.e(TAG, "some of what the widgets of an instance showed is still on the device", error)
        }
        // While the session still works: the instance drops this device's registration.
        if (token == null) return
        try {
            push?.signedOut(origin, token)
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            Log.e(TAG, "could not drop this device's push registration", error)
            throw error
        }
    }

    override fun expired(origin: String) {
        forgetLanguage()
        opens.drop(origin)
        downloads.stopAll(origin)
        dropShared(origin)
        glances.expired(origin)
        servers.host.end(origin)
        // The icon shows none of it; a pinned one says to sign in again.
        actions.changed()
        // Not after the tasks, which may take a while to end: by then another sign-in may play.
        scope.launch { media.center.signedOut(origin) }
        scope.launch { tasks.host.expired(origin) }
    }

    override suspend fun removed(origin: String) {
        downloads.stopAll(origin)
        dropShared(origin)
        // A check or App load under way is given up first, so nothing writes the files back.
        glances.headless.stop(origin)
        servers.host.end(origin)
        tasks.host.signedOut(origin)
        media.center.signedOut(origin)
        actions.signedOut(origin)
        packages?.remove(origin)
        appPackages.remove(origin)?.remove()
        trusts.remove(origin)?.remove()
        // The instance stays listed, to be removed again, while any of its files are left.
        withContext(Dispatchers.IO) {
            for (directory in BuiltInPlatformUi.directories(app, origin)) {
                if (!directory.deleteRecursively()) throw IOException("Some of the instance's files are still on the device.")
            }
        }
        servers.host.deleted(origin)
    }

    // ShellServices

    override suspend fun open(url: String, inApp: Boolean): Boolean {
        val screen = screen ?: return false
        val uri = Uri.parse(url)
        return try {
            if (inApp) {
                CustomTabsIntent.Builder().setShowTitle(true).build().launchUrl(screen, uri)
            } else {
                screen.startActivity(Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE))
            }
            true
        } catch (_: ActivityNotFoundException) {
            false
        }
    }

    override fun download(url: String, origin: String, token: String): Boolean =
        downloads.start(origin, refused = { appsUnauthorized(origin, token) }) { directory ->
            // The session goes to the file's own address only: a redirect is an answer that is no file.
            downloads.get(url, directory, headers = { address -> if (address == url) mapOf("Authorization" to "Bearer $token") else null })
        }

    override fun showLicenses(): Boolean {
        val screen = screen ?: return false
        if (NoticesActivity.load(screen) == null) return false
        screen.startActivity(Intent(screen, NoticesActivity::class.java))
        return true
    }

    override fun copy(text: String): Boolean =
        try {
            app.getSystemService(ClipboardManager::class.java).setPrimaryClip(ClipData.newPlainText("", text))
            true
        } catch (error: RuntimeException) {
            // The system's clipboard service refused it; the text stays out of the log.
            Log.w(TAG, "the clipboard took nothing: ${error.javaClass.simpleName}")
            false
        }

    override val takesActions: Boolean
        get() = actions.takesPins

    override suspend fun actions(account: DeviceAccount, appId: String) = actions.center.offered(account, appId)

    override suspend fun pin(account: DeviceAccount, appId: String, name: String) =
        instances.session(account.origin)?.second?.id == account.user && actions.pin(ActionId(account.origin, appId, name))

    override suspend fun consents(account: DeviceAccount) = alarms.standing.consents(account)

    override suspend fun withdraw(account: DeviceAccount, appId: String, capability: String) =
        alarms.standing.withdraw(account, appId, capability)

    override fun stopServer(session: String) = servers.host.stop(session)

    override val language: String?
        get() = HostText.language

    override fun languageChanged(language: String?) {
        HostText.language = language
    }

    override fun groundRead(ground: ThemeGround, below: ThemeGround) {
        screen?.show(ground, below)
    }

    override suspend fun appsSignedOut(origin: String) {
        // An App running with no window ends like those on screen.
        glances.headless.stop(origin)
        servers.host.end(origin)
        tasks.host.signedOut(origin)
        // While their record is where they look for it.
        alarms.host.signedOut(origin)
        media.center.signedOut(origin)
        actions.signedOut(origin)
        val apps = BuiltInPlatformUi.apps(app, origin)
        // One rename while the session is still kept; the deletion, which can take long, comes after.
        val moved =
            withContext(Dispatchers.IO) {
                runCatching { AppStorage.moveAside(apps) }
                    .getOrElse { error ->
                        Log.e(TAG, "could not move aside what the Apps saved for an instance", error)
                        false
                    }
            }
        // What could not even be moved stays where only that account's next sign-in opens it,
        // until the next sign-out or the instance's removal.
        if (moved) servers.host.deleted(origin) else Log.e(TAG, "some of what the Apps saved for an instance is still on the device")
        // What is left of it goes at the next launch.
        scope.launch(Dispatchers.IO) {
            if (!AppStorage.deleteForgotten(apps)) Log.e(TAG, "some of what the Apps saved for a signed-out account is still on the device")
        }
    }

    /** Tells the user, over the picker, why the instance did not open. */
    private fun couldNotOpen(origin: String, error: Exception) {
        val name = InstanceOrigin.displayName(origin)
        // After the picker's own start, on a later turn.
        alert { screen ->
            AlertDialog.Builder(screen)
                .setTitle(HostText.get(screen, R.string.could_not_open_title, name))
                .setMessage(HostText.get(screen, R.string.could_not_open_message, error.message ?: error.toString()))
                .setPositiveButton(HostText.get(screen, R.string.ok), null)
        }
    }

    private companion object {
        const val TAG = "HatchShell"
    }
}
