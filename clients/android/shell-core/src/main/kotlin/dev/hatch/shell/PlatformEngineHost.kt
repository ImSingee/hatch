package dev.hatch.shell

import dev.hatch.app.core.AppAction
import dev.hatch.app.core.AppScope
import dev.hatch.app.core.NativeConsentEntry
import java.io.File
import java.io.IOException
import java.net.URI
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** Where the host sends an engine its events (`NshView.send`). */
interface EngineEvents {
    fun send(event: String, data: Any?)

    /** The UI called `hello` with its contract major (null if unreadable): it runs, and refuses this host unless the host serves that major. */
    fun helloReceived(contractMajor: Int?)
}

/** What the app does for the platform UI outside the engine. */
interface ShellServices {
    /** Opens a link the UI may open: in the browser, or in the app. */
    suspend fun open(url: String, inApp: Boolean): Boolean

    /** Fetches a file of [origin] with the session's [token], and lets the user pick where it is saved; it says itself when that fails. */
    fun download(url: String, origin: String, token: String): Boolean

    /** Shows the open source notices of what the app bundles. */
    fun showLicenses(): Boolean

    /** Puts [text] on the clipboard, in place of what is there; whether it is there now. */
    fun copy(text: String): Boolean

    /** What the account's user allows its Apps on this device. */
    suspend fun consents(account: DeviceAccount): List<NativeConsentEntry>

    /** Takes one of those back, with what the App kept by it; false when that could not be written. */
    suspend fun withdraw(account: DeviceAccount, appId: String, capability: String): Boolean

    /** Ends the server of the App in [session], if it has one. */
    fun stopServer(session: String)

    /** Whether the launcher takes a shortcut from the app. */
    val takesActions: Boolean

    /** What the App offers the account outside its window now. Throws [IOException] where that cannot be learnt. */
    suspend fun actions(account: DeviceAccount, appId: String): List<AppAction>

    /** Asks the launcher to put one of those on the home screen; whether that now asks the user. */
    suspend fun pin(account: DeviceAccount, appId: String, name: String): Boolean

    /** The user's language as the instance stores it, null to follow the device: kept for the engines after this one ([language]). */
    fun languageChanged(language: String?)

    /** The language [languageChanged] gave last, for `hello`. */
    val language: String?

    /**
     * What the status bar lies on, and what shows until the engine draws: the
     * theme of the App that has the screen, else the user's own. [below] is
     * what the navigation bar lies on.
     */
    fun groundRead(ground: ThemeGround, below: ThemeGround)

    /**
     * The App sessions of [origin] ended and its account signs out: what its
     * Apps saved on this device is moved aside, before the session is
     * forgotten, and deleted afterwards in the background. A failure does
     * not stop the sign-out.
     */
    suspend fun appsSignedOut(origin: String)

    /** The push channel, if this build has one ([PushProvider]); without it `push` is not listed. */
    val push: PushProvider?
        get() = null
}

/**
 * Answers the `hatch.host.*` calls of one engine of the platform UI, for the
 * role the host started it in and for that engine's whole life
 * (`docs/platform-ui-host.md`). The app registers a handler only for the
 * calls [handled] lists: any other call is one the host does not handle.
 *
 * Runs on [scope]'s single thread, as [InstanceHost] does.
 */
class PlatformEngineHost(
    val role: Role,
    private val instances: InstanceHost,
    private val client: InstanceClient,
    private val events: EngineEvents,
    private val services: ShellServices,
    private val hostVersion: String,
    private val scope: CoroutineScope,
    /** The app's announcements; null in a build without a central server. */
    private val announcements: AnnouncementFeed? = null,
    /** In the app made for one App: its links. */
    private val standalone: StandaloneLinks? = null,
    /** Where the account's Apps keep what they save, on a signed-in engine; the themes they had last go there too. */
    accountDirectory: File? = null,
) {
    /** A refused call: NSH rejects it with this message. */
    class Refusal(message: String) : Exception(message)

    /**
     * The contract minor the UI said in `hello`, null before it and for one that said none: what a UI older than this
     * host does not know is held back by it ("Contract version"), see [mayBeCovered] and [offersServers].
     */
    var uiMinor: Int? = null
        private set

    /** False once the engine stopped: its late calls change nothing. */
    var running = true
        private set

    /** The check of the session that is out, and the token it asks about. */
    private var checking: Pair<String, Job>? = null

    /**
     * The App sessions of a signed-in engine, which it opens with
     * `apps.open`; every one ends when the engine stops. Null for the picker,
     * and for an engine whose sessions are not set up (yet): its `apps.open`
     * answers that no App runs here.
     */
    var apps: AppSessions? = null
        set(value) {
            field = value
            value?.themes = themes
        }

    /** The optional capabilities this engine's host implements: push only with a provider, announcements only with a central server. */
    val implemented: Set<Capability> =
        implemented(push = services.push != null, announcements = announcements != null, actions = services.takesActions).let {
            if (standalone == null) it else StandaloneApp.capabilities(it)
        }

    /** The calls the engine may make: the app registers handlers for these only, and its grant names no other ([PlatformGrant]). */
    val handled: List<HostCall> = handled(role, implemented, standalone != null)

    private val origin: String? = (role as? Role.SignedIn)?.origin

    /** The themes of a signed-in engine and its Apps. */
    val themes: EngineThemes? =
        origin?.let { origin ->
            EngineThemes(
                origin,
                standalone?.app?.id,
                client,
                accountDirectory,
                scope,
                token = { instances.session(origin)?.first },
                ownRead = { events.send(HostEvent.Theme.wire, mapOf("theme" to it.nsh)) },
                appChanged = { appId, theme -> apps?.themeChanged(appId, theme) },
                groundRead = services::groundRead,
            )
        }

    /**
     * Ends the engine's part: nothing it asked for afterwards runs. A
     * picker's sign-in ends with it unless [keepSignIn]: the engine went with
     * its screen (an activity the system destroyed while the user approves in
     * the browser), and the approval starts the instance on the next screen.
     */
    fun stop(keepSignIn: Boolean = false) {
        if (running) announcements?.engineStopped()
        running = false
        themes?.stop()
        apps?.endAll(AppSessions.Reason.SIGNED_OUT)
        if (role == Role.Picker && !keepSignIn) instances.cancelSignIn()
    }

    /** Starts reading the platform UI's theme, before the engine asks for it. */
    fun start() {
        // An app made for one App starts on the one it had last.
        themes?.tellGround()
        refreshThemes()
    }

    // Calls

    /**
     * Answers [call] and hands the answer to [resolve], or its refusal to
     * [reject], before anything the call started that must wait for it
     * ([CallScope.afterReply]): an engine that asked to be replaced, by
     * signing out or choosing another instance, gets its answer first.
     */
    suspend fun reply(call: HostCall, data: Any?, resolve: (Any?) -> Unit, reject: (String) -> Unit) {
        val callScope = CallScope()
        try {
            withContext(CallScope.element(callScope)) {
                try {
                    resolve(answer(call, data))
                } catch (refusal: Refusal) {
                    reject(refusal.message ?: "Refused.")
                }
            }
        } finally {
            callScope.finish()
        }
    }

    suspend fun answer(call: HostCall, data: Any?): Any? {
        if (!running || call !in handled) throw Refusal("${call.wire} is not handled here.")
        val input = data as? Map<*, *> ?: emptyMap<String, Any?>()
        return when (call) {
            HostCall.Hello -> {
                val contract = input["contract"] as? Map<*, *>
                val major = (contract?.get("major") as? Number)?.toInt()
                uiMinor = (contract?.get("minor") as? Number)?.toInt()
                events.helloReceived(major)
                // NSH keeps the event until the UI listens.
                events.send(HostEvent.WindowChanged.wire, folds.hello())
                announcements?.let { events.send(HostEvent.AnnouncementsChanged.wire, it.hello()) }
                val hello = HostContract.hello(role, if (offersServers) implemented else implemented - Capability.Servers, "Hatch", hostVersion, services.language)
                if (standalone == null) hello else hello + ("app" to standalone.app.json)
            }
            HostCall.SessionGet -> origin?.let { instances.sessionAnswer(it) }
            HostCall.SessionExpired -> {
                sessionExpired(input)
                null
            }
            HostCall.SessionSignOut -> signOut()
            HostCall.UrlOpen -> mapOf("opened" to open(input))
            HostCall.ThemeChanged -> {
                themes?.refresh(apps?.nativeApps.orEmpty(), always = true)
                null
            }
            HostCall.ThemeShown -> {
                themes?.shows((input["appId"] as? String)?.takeIf(AppScope::isAppId))
                null
            }
            HostCall.LanguageChanged -> {
                services.languageChanged(input["language"] as? String)
                null
            }
            HostCall.LicensesShow -> mapOf("opened" to services.showLicenses())
            HostCall.ClipboardWrite -> mapOf("copied" to services.copy(text(input, "text", max = MAX_COPIED)))
            HostCall.ConsentsList ->
                mapOf(
                    "consents" to
                        try {
                            services.consents(account())
                        } catch (error: IOException) {
                            throw Refusal(error.message ?: "The consents cannot be read.")
                        }.map {
                            mapOf("appId" to it.appId, "capability" to it.capability, "params" to it.params, "at" to it.at?.toString())
                        }
                )
            HostCall.ConsentsWithdraw ->
                mapOf("withdrawn" to services.withdraw(account(), text(input, "appId"), text(input, "capability")))
            HostCall.ActionsList ->
                mapOf(
                    "actions" to
                        try {
                            services.actions(account(), text(input, "appId"))
                        } catch (error: IOException) {
                            throw Refusal(error.message ?: "The App's actions cannot be read.")
                        }.map { mapOf("name" to it.name, "title" to it.title) }
                )
            HostCall.ActionsPin -> mapOf("asked" to services.pin(account(), text(input, "appId"), text(input, "name")))
            HostCall.InstancesChoose -> {
                instances.delegate?.startEngine(Role.Picker)
                mapOf("opened" to true)
            }
            HostCall.InstancesList -> instances.list()
            HostCall.InstancesAdd -> instances.add(text(input, "origin"))
            HostCall.InstancesRemove -> instances.remove(text(input, "origin"))
            HostCall.InstancesSelect -> instances.select(text(input, "origin"))
            HostCall.SignInBegin -> instances.beginSignIn(text(input, "origin"))
            HostCall.SignInCancel -> {
                instances.cancelSignIn(text(input, "attemptId"))
                null
            }
            HostCall.ThemeGet -> mapOf("ok" to true, "theme" to themes?.ownTheme()?.nsh)
            // The platform UI draws its own title and keeps its own route.
            HostCall.NavSetTitle, HostCall.NavSetRoute -> mapOf("ok" to true)
            // The flat envelope every App host call answers with (`docs/app-native-runtime.md`).
            HostCall.NavOpen -> mapOf("ok" to false, "code" to "unimplemented", "message" to "The platform UI opens Apps itself.")
            HostCall.AppsOpen -> {
                if (input["surface"] == "page") {
                    val path = (input["path"] as? String)?.takeIf { path -> origin?.let { InstancePages.opens(path, it) } == true }
                        ?: return AppSessions.answer(AppOpenFailure(AppOpenFailure.NOT_FOUND, "No page of the instance shows here."))
                    return apps?.openPage(path) ?: AppSessions.answer(AppOpenFailure.signedOut("No page shows here."))
                }
                // A request it cannot read names no App it can find, which the contract answers with `not_found`.
                val request =
                    AppOpenRequest.read(input)
                        ?: return AppSessions.answer(AppOpenFailure(AppOpenFailure.NOT_FOUND, "apps.open needs { appId, slug, name, runtime }."))
                if (standalone != null) {
                    if (request.appId != standalone.app.id) {
                        return AppSessions.answer(AppOpenFailure(AppOpenFailure.NOT_FOUND, "This app runs one App."))
                    }
                    request.slug?.let(standalone::learned)
                }
                apps?.open(request) ?: AppSessions.answer(AppOpenFailure.signedOut("No App runs here."))
            }
            HostCall.AppsAttach -> {
                val sessionId = text(input, "sessionId")
                val viewId = text(input, "viewId")
                mapOf("attached" to (apps?.attach(sessionId, viewId) ?: false))
            }
            HostCall.AppsClose -> {
                apps?.close(text(input, "sessionId"), byUser = input["byUser"] == true)
                null
            }
            HostCall.WidgetsUnits -> {
                val units = WidgetUnits.read(input["units"]) ?: throw Refusal("widgets.units needs { sessionId, units }.")
                apps?.widgetUnits(text(input, "sessionId"), units)
                null
            }
            HostCall.WidgetsRefresh -> {
                val requestId = text(input, "requestId")
                apps?.widgetRefresh(text(input, "sessionId"), requestId)
                null
            }
            HostCall.PushGet -> push().state(signedIn()).json
            HostCall.PushSet -> {
                val enabled = input["enabled"] as? Boolean ?: throw Refusal("push.set needs { enabled }.")
                push().set(signedIn(), enabled).json
            }
            HostCall.PushOpenSettings -> mapOf("opened" to push().openSettings())
            HostCall.ServersStop -> {
                services.stopServer(text(input, "sessionId"))
                null
            }
            HostCall.NotificationsDeleted,
            HostCall.CameraCapture,
            HostCall.StandaloneGet,
            HostCall.StandaloneCreate,
            HostCall.StandaloneOpen,
            HostCall.StandaloneRemove,
            HostCall.MenuBarGet,
            HostCall.MenuBarSet,
            HostCall.MenuBarOpenAtLogin,
            -> throw Refusal("${call.wire} is not handled here.")
        }
    }

    private fun push(): PushProvider = services.push ?: throw Refusal("Push is not available in this app.")

    private fun signedIn(): String = origin ?: throw Refusal("No session.")

    /** Whose Apps this engine shows: never what the UI says. */
    private fun account(): DeviceAccount {
        val origin = signedIn()
        val (_, user) = instances.session(origin) ?: throw Refusal("No session.")
        return DeviceAccount(origin, user.id)
    }

    private val folds = WindowFolds.Reporter()

    /**
     * The app read where the display folds across this engine's view (at
     * its start, and whenever the window's layout or the view's place
     * changes): `window.changed` once they changed and the UI reads folds.
     */
    fun foldsRead(regions: List<WindowFolds.Region>) {
        if (!running) return
        folds.read(regions)?.let { events.send(HostEvent.WindowChanged.wire, it) }
    }

    /**
     * Whether an App may fill the screen over this engine's UI. An older one
     * would mark what arrives under the App as read, so with it Apps are
     * offered no full screen.
     */
    val mayBeCovered: Boolean
        get() = (uiMinor ?: 0) >= HostContract.COVERED_MINOR

    /** An App lies over the UI now, or no longer does: `covered`. */
    fun covered(covered: Boolean) {
        if (running) events.send(HostEvent.Covered.wire, mapOf("covered" to covered))
    }

    /** Whether the Apps may have a server on the device: an older UI neither shows which do, nor can end one. */
    val offersServers: Boolean
        get() = (uiMinor ?: 0) >= HostContract.SERVERS_MINOR

    /** What the Apps' servers are changed: `servers.changed`, without those that only wait for their App to be shown. */
    fun serversChanged(served: List<DeviceHttpServed>) {
        if (!running || !offersServers || HostCall.ServersStop !in handled) return
        val listed =
            served.filter { it.isReachable || it.state.inBackground }.map {
                mapOf("sessionId" to it.session, "appId" to it.appId, "reachable" to it.isReachable, "reason" to it.state.reason?.id)
            }
        events.send(HostEvent.ServersChanged.wire, mapOf("servers" to listed))
    }

    /** The announcements to show changed: `announcements.changed`. */
    fun announcementsChanged(payload: Map<String, Any?>) {
        if (running) events.send(HostEvent.AnnouncementsChanged.wire, payload)
    }

    /** The provider's state for this engine's instance changed: `push.changed`, to an engine that was given `push`. */
    fun pushChanged(state: PushState) {
        if (!running || origin == null || Capability.Push.wire !in HostContract.capabilities(role, implemented)) return
        events.send(HostEvent.PushChanged.wire, state.json)
    }

    private fun text(input: Map<*, *>, key: String, max: Int = 2048): String {
        val value = input[key] as? String
        if (value == null || value.toByteArray().size > max) throw Refusal("$key must be a string.")
        return value
    }

    /** The UI's report of a refused token: matched by the token, the origin compared once written the same way. */
    private fun sessionExpired(input: Map<*, *>) {
        val origin = origin ?: return
        val token = input["token"] as? String ?: return
        if ((input["origin"] as? String)?.let(InstanceOrigin::normalize) != origin) return
        refused(token)
    }

    /**
     * Something was refused the session's [token] with HTTP 401: the platform
     * UI's request, an App's call or open, a download. An App's backend or a
     * reverse proxy may have said it, so the instance is asked; only its own
     * refusal ends the session.
     */
    fun refused(token: String) {
        val origin = origin ?: return
        if (!running || instances.session(origin)?.first != token) return
        scope.launch(CallScope.none) { checkSession() }
    }

    /**
     * `session.signOut`, in the order of `docs/platform-ui-host.md`:
     * the App sessions end (each with `apps.closed` `signed_out`), what
     * their Apps saved on the device is moved aside, then the push
     * registration and the session on the instance go, then
     * `session.changed` with null; the picker starts once the UI has the
     * answer. The app stopping on the way leaves the account either signed
     * in with its Apps' data, or signed out with data the next launch deletes.
     */
    private suspend fun signOut(): Map<String, Any?> {
        val origin = origin ?: return mapOf("signedOut" to false)
        instances.signOut(origin) { moveAside ->
            // Ended already if the engine stopped meanwhile.
            apps?.endAll(AppSessions.Reason.SIGNED_OUT)
            // The start of the sign-out could not be saved: what the Apps kept stays under the
            // account (an app stopped before the forget comes back signed in, with it).
            if (!moveAside) return@signOut
            // A failure here never keeps the session: what is left stays where
            // only that account's next sign-in opens it, or goes at the next launch.
            try {
                services.appsSignedOut(origin)
            } catch (error: CancellationException) {
                throw error
            } catch (_: Exception) {
                // The app logged it.
            }
        }
        if (!running) return mapOf("signedOut" to true)
        events.send(HostEvent.SessionChanged.wire, null)
        instances.delegate?.startEngine(Role.Picker)
        return mapOf("signedOut" to true)
    }

    private suspend fun open(input: Map<*, *>): Boolean {
        if (input["mode"] == "download") {
            val file = input["url"] as? String
            val session = origin?.let(instances::session)
            if (origin == null || session == null || file == null || !DownloadFile.isInstanceFile(file, origin)) {
                throw Refusal("This is not a file of the instance.")
            }
            return services.download(file, origin, session.first)
        }
        val text = input["url"] as? String ?: return false
        if (text.toByteArray().size > 8192) return false
        val scheme = runCatching { URI(text).scheme?.lowercase() }.getOrNull() ?: return false
        if (scheme !in OPENABLE) return false
        val inApp = input["mode"] == "inApp" && (scheme == "https" || scheme == "http")
        return services.open(text, inApp)
    }

    // Themes

    /**
     * Reads the platform UI's theme and that of each App that runs again: this
     * device hears of no change made elsewhere. What changed is sent to what
     * is drawn in it.
     */
    fun refreshThemes() {
        if (running) themes?.refresh(apps?.nativeApps.orEmpty(), always = false)
    }

    // From the host

    /** A sign-in the picker started ended. */
    fun signInEnded(attemptId: String, outcome: String) {
        if (!running || role != Role.Picker) return
        events.send(HostEvent.SignInEnded.wire, mapOf("attemptId" to attemptId, "outcome" to outcome))
    }

    /**
     * Asks the instance whether the session still stands: when the app came
     * back to the foreground, and when something was refused its token
     * ([refused]). A refusal ends it (the picker starts); no answer keeps it;
     * a renamed user is sent along. Who asks while a check of the same token
     * is out waits for that one.
     */
    suspend fun checkSession() {
        val origin = origin ?: return
        if (!running) return
        val token = instances.session(origin)?.first ?: return
        checking?.takeIf { it.first == token && it.second.isActive }?.let { return it.second.join() }
        val check = scope.launch(CallScope.none) { check(origin, token) }
        checking = token to check
        check.join()
    }

    private suspend fun check(origin: String, token: String) {
        val check = client.checkSession(origin, token)
        if (!running || instances.session(origin)?.first != token) return
        when (check) {
            InstanceClient.SessionCheck.Refused ->
                if (instances.expire(origin, token)) instances.delegate?.startEngine(Role.Picker)
            is InstanceClient.SessionCheck.User -> {
                if (instances.session(origin)?.second == check.user) return
                instances.update(check.user, origin)
                events.send(HostEvent.SessionChanged.wire, instances.sessionAnswer(origin))
            }
            InstanceClient.SessionCheck.Unknown -> Unit
        }
    }

    companion object {
        /** The optional capabilities this host implements. */
        val IMPLEMENTED: Set<Capability> =
            setOf(
                Capability.UrlOpen,
                Capability.AppsOpen,
                Capability.AppsAttach,
                Capability.AppsClose,
                Capability.Widgets,
                Capability.SessionSignOut,
                Capability.Theme,
                Capability.AppThemes,
                Capability.Language,
                Capability.Licenses,
                Capability.ClipboardWrite,
                Capability.Consents,
                Capability.Instances,
                Capability.InstancesChoose,
                Capability.Links,
                Capability.Window,
                Capability.Downloads,
                Capability.Pages,
                Capability.Servers,
            )

        /** The optional capabilities, with `push` when a provider is plugged in, `announcements` when the build has a central server and `actions` when the launcher takes shortcuts. */
        fun implemented(push: Boolean, announcements: Boolean = false, actions: Boolean = false): Set<Capability> =
            IMPLEMENTED +
                listOfNotNull(Capability.Push.takeIf { push }, Capability.Announcements.takeIf { announcements }, Capability.Actions.takeIf { actions })

        /** Calls this host does not serve yet: no engine gets them, whatever its role, and `hello` lists no capability for them. */
        val NOT_SERVED: Set<HostCall> =
            setOf(
                HostCall.CameraCapture,
                HostCall.NotificationsDeleted,
                HostCall.StandaloneGet,
                HostCall.StandaloneCreate,
                HostCall.StandaloneOpen,
                HostCall.StandaloneRemove,
                HostCall.MenuBarGet,
                HostCall.MenuBarSet,
                HostCall.MenuBarOpenAtLogin,
            )

        /** The longest text `clipboard.write` takes, in bytes. */
        internal const val MAX_COPIED = 262_144

        private val OPENABLE = setOf("https", "http", "mailto", "tel")

        /** The calls an engine of [role] may make, given what its host [implemented]; [standalone]: in the app made for one App. */
        fun handled(role: Role, implemented: Set<Capability> = IMPLEMENTED, standalone: Boolean = false): List<HostCall> =
            HostCall.entries.filter {
                it !in NOT_SERVED && !(standalone && it in StandaloneApp.REFUSED) && HostContract.allows(it, role, implemented)
            }
    }
}
