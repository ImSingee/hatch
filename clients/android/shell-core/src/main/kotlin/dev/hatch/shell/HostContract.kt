package dev.hatch.shell

/**
 * The `hatch.host.*` contract the platform UI speaks to its host
 * (`packages/hatch-platform-ui/app/host/contract.ts`,
 * `docs/platform-ui-host.md`). This host serves major 1.
 */
object HostContract {
    const val MAJOR = 1

    /** The first minor whose UI knows that an App may cover it (`hatch.host.covered`). */
    const val COVERED_MINOR = 20

    /** The first minor whose UI shows which Apps have a server, and can end one (`hatch.host.servers.*`). */
    const val SERVERS_MINOR = 23

    /** The longest route `apps.navigate` carries: the platform UI drops the event with a longer one. */
    const val APPS_NAVIGATE_MAX_ROUTE = 2048

    /** Whether an App opened with [route] reaches the platform UI (`hatch.nav.open` answers ok only then). */
    fun navigable(route: String): Boolean = route.length <= APPS_NAVIGATE_MAX_ROUTE

    /**
     * The capabilities this host lists to an engine of [role], out of those it
     * implements. The picker gets `instances`, and only the picker; a
     * signed-in engine may only leave for it.
     */
    fun capabilities(role: Role, implemented: Set<Capability>): List<String> =
        Capability.entries
            .filter { capability ->
                capability in implemented &&
                    when (role) {
                        Role.Picker -> capability !in SIGNED_IN_ONLY
                        is Role.SignedIn -> capability != Capability.Instances
                    }
            }
            .map { it.wire }

    /**
     * Whether an engine of [role] may make [call], given what the host listed
     * to it. The required calls and the library's always pass; the rest only
     * under a capability the engine was given.
     */
    fun allows(call: HostCall, role: Role, implemented: Set<Capability>): Boolean {
        val capability = call.capability ?: return true
        return capability.wire in capabilities(role, implemented)
    }

    /** The `hello` answer. */
    fun hello(role: Role, implemented: Set<Capability>, hostName: String, hostVersion: String, language: String? = null): Map<String, Any?> =
        mapOf(
            "contract" to mapOf("min" to MAJOR, "max" to MAJOR),
            "host" to mapOf("name" to hostName, "version" to hostVersion, "platform" to "android"),
            "capabilities" to capabilities(role, implemented),
            "language" to language,
        )

    /** An engine without a session has nothing to sign out of, run, receive or switch from. */
    private val SIGNED_IN_ONLY =
        setOf(
            Capability.InstancesChoose,
            Capability.SessionSignOut,
            Capability.Consents,
            Capability.Actions,
            Capability.AppsOpen,
            Capability.AppsAttach,
            Capability.AppsClose,
            Capability.Widgets,
            Capability.WidgetsWeb,
            Capability.AppsRoute,
            Capability.Push,
            Capability.NotificationsDeleted,
            Capability.Theme,
            Capability.AppThemes,
            Capability.CameraCapture,
            Capability.Links,
            Capability.Downloads,
            Capability.Pages,
            Capability.Servers,
            Capability.Standalone,
            Capability.MenuBar,
            Capability.ChatText,
            Capability.ClipboardWrite,
        )
}

/** What started an engine. Only the host's own record of it decides which calls the engine gets. */
sealed class Role {
    /** The built-in copy with no session: the instance picker. */
    data object Picker : Role()

    /** The platform UI for one instance, for the engine's whole life. */
    data class SignedIn(val origin: String) : Role()
}

enum class Capability(val wire: String) {
    UrlOpen("url.open"),
    AppsOpen("apps.open"),
    AppsAttach("apps.attach"),
    AppsClose("apps.close"),
    Widgets("widgets"),
    /** 1.21: `widgets` includes those of the `web` runtime. The UI shows them in web views here. */
    WidgetsWeb("widgets.web"),
    /** 1.21: the host says where in an App a session is. This one does not. */
    AppsRoute("apps.route"),
    CameraCapture("camera.capture"),
    Push("push"),
    /** 1.14: the host takes the pushes of deleted notifications off the screen. This one shows none yet. */
    NotificationsDeleted("notifications.deleted"),
    SessionSignOut("session.signOut"),
    Theme("theme"),
    /** Every App has the theme its user gave it, and the platform UI says which App has the whole screen (`theme.shown`). */
    AppThemes("appThemes"),
    Language("language"),
    Licenses("licenses"),
    /** 1.29: the host puts text on the clipboard. */
    ClipboardWrite("clipboard.write"),
    /** 1.17: what the device's user allowed the Apps ([NativeStanding]). */
    Consents("consents"),
    /** 1.27: the launcher takes the Apps' actions ([AppActionCenter]). */
    Actions("actions"),
    /** The Apps' HTTP servers on the device (`docs/device-http.md`), for a UI that shows them ([HostContract.SERVERS_MINOR]). */
    Servers("servers"),
    Instances("instances"),
    InstancesChoose("instances.choose"),
    /** The host sends `hatch.host.link.open` for a `hatch:` link. */
    Links("links"),
    /** The host sends `hatch.host.window.changed` with the display's folds. */
    Window("window"),
    /** 1.8: `url.open` takes the mode `download`. */
    Downloads("downloads"),
    /** The host sends `hatch.host.announcements.changed` with the central server's announcements. */
    Announcements("announcements"),
    /** 1.10: `apps.open` takes a page of the instance ([InstancePages]). */
    Pages("pages"),
    /** The host sends `hatch.host.command`: here for the shortcuts of the icon of an app made for one App, signed out too. */
    Commands("commands"),
    /** The host makes an application of one App. A phone does not. */
    Standalone("standalone"),
    /** The host shows Apps' items in the menu bar. A phone has none. */
    MenuBar("menuBar"),
    /** 1.22: a browser's host takes what an open chat says. An app's screen needs none. */
    ChatText("chat.text"),
}

/**
 * Every call the built-in copy's grant names (`capabilities.host` in its
 * `nsh.json`); `HostContractTest` keeps this list equal to that grant and to
 * the UI's own.
 */
enum class HostCall(val wire: String, val capability: Capability?) {
    Hello("hatch.host.hello", null),
    SessionGet("hatch.host.session.get", null),
    SessionExpired("hatch.host.session.expired", null),
    UrlOpen("hatch.host.url.open", Capability.UrlOpen),
    AppsOpen("hatch.host.apps.open", Capability.AppsOpen),
    AppsAttach("hatch.host.apps.attach", Capability.AppsAttach),
    AppsClose("hatch.host.apps.close", Capability.AppsClose),
    WidgetsUnits("hatch.host.widgets.units", Capability.Widgets),
    WidgetsRefresh("hatch.host.widgets.refresh", Capability.Widgets),
    CameraCapture("hatch.host.camera.capture", Capability.CameraCapture),
    PushGet("hatch.host.push.get", Capability.Push),
    PushSet("hatch.host.push.set", Capability.Push),
    PushOpenSettings("hatch.host.push.openSettings", Capability.Push),
    NotificationsDeleted("hatch.host.notifications.deleted", Capability.NotificationsDeleted),
    SessionSignOut("hatch.host.session.signOut", Capability.SessionSignOut),
    ThemeChanged("hatch.host.theme.changed", Capability.Theme),
    ThemeShown("hatch.host.theme.shown", Capability.AppThemes),
    LanguageChanged("hatch.host.language.changed", Capability.Language),
    LicensesShow("hatch.host.licenses.show", Capability.Licenses),
    ClipboardWrite("hatch.host.clipboard.write", Capability.ClipboardWrite),
    ConsentsList("hatch.host.consents.list", Capability.Consents),
    ConsentsWithdraw("hatch.host.consents.withdraw", Capability.Consents),
    ActionsList("hatch.host.actions.list", Capability.Actions),
    ActionsPin("hatch.host.actions.pin", Capability.Actions),
    // An App's HTTP server on the device.
    ServersStop("hatch.host.servers.stop", Capability.Servers),
    InstancesChoose("hatch.host.instances.choose", Capability.InstancesChoose),
    InstancesList("hatch.host.instances.list", Capability.Instances),
    InstancesAdd("hatch.host.instances.add", Capability.Instances),
    InstancesRemove("hatch.host.instances.remove", Capability.Instances),
    InstancesSelect("hatch.host.instances.select", Capability.Instances),
    SignInBegin("hatch.host.signIn.begin", Capability.Instances),
    SignInCancel("hatch.host.signIn.cancel", Capability.Instances),
    // The application of one App: the macOS app's alone.
    StandaloneGet("hatch.host.standalone.get", Capability.Standalone),
    StandaloneCreate("hatch.host.standalone.create", Capability.Standalone),
    StandaloneOpen("hatch.host.standalone.open", Capability.Standalone),
    StandaloneRemove("hatch.host.standalone.remove", Capability.Standalone),
    // The Apps' items in the menu bar: the macOS app's alone.
    MenuBarGet("hatch.host.menuBar.get", Capability.MenuBar),
    MenuBarSet("hatch.host.menuBar.set", Capability.MenuBar),
    MenuBarOpenAtLogin("hatch.host.menuBar.openAtLogin", Capability.MenuBar),
    // `@hatch/ui`'s own calls, granted to the UI as to every App.
    ThemeGet("hatch.theme.get", null),
    NavSetTitle("hatch.nav.setTitle", null),
    NavSetRoute("hatch.nav.setRoute", null),
    NavOpen("hatch.nav.open", null);

    /** The picker's calls: only the engine the host started as the picker gets them. */
    val pickerOnly: Boolean
        get() = capability == Capability.Instances
}

enum class HostEvent(val wire: String) {
    SessionChanged("hatch.host.session.changed"),
    AppsClosed("hatch.host.apps.closed"),
    AppsNavigate("hatch.host.apps.navigate"),
    WidgetsStarted("hatch.host.widgets.started"),
    WidgetsRefreshable("hatch.host.widgets.refreshable"),
    WidgetsRefreshed("hatch.host.widgets.refreshed"),
    PushChanged("hatch.host.push.changed"),
    PushOpened("hatch.host.push.opened"),
    LinkOpen("hatch.host.link.open"),
    SignInEnded("hatch.host.signIn.ended"),
    /** Where the display folds across the engine ([WindowFolds]). */
    WindowChanged("hatch.host.window.changed"),
    /** The announcements to show now ([AnnouncementFeed]). */
    AnnouncementsChanged("hatch.host.announcements.changed"),
    /** What the user chose outside the engine ([Capability.Commands]). */
    Command("hatch.host.command"),
    /** An App fills the screen over the UI, or no longer does. */
    Covered("hatch.host.covered"),
    /** The App sessions that other devices can reach ([Capability.Servers]). */
    ServersChanged("hatch.host.servers.changed"),
    /** `@hatch/ui`'s theme event, as every App gets it. */
    Theme("hatch.theme"),
}

/** A user as the host keeps one with a session. */
data class HostUser(val id: String, val name: String, val email: String?) {
    val json: Map<String, Any?>
        get() = mapOf("id" to id, "name" to name, "email" to email)
}

/** A session token as a host may hold one: printable ASCII, at most 8 KiB. */
object SessionToken {
    fun isValid(value: String): Boolean {
        val bytes = value.toByteArray()
        return bytes.isNotEmpty() && bytes.size <= 8192 && bytes.all { it in 0x21..0x7e }
    }
}

/**
 * The page where the user approves a sign-in to `origin`:
 * `<origin>/cli/authorize?user_code=<userCode>` and nothing else, as the UI's
 * own `signInPage` checks it. An instance that names another page is
 * refused, never rewritten to the saved origin.
 */
object SignInPage {
    private const val PATH = "/cli/authorize"

    fun check(origin: String, page: String, userCode: String): String? {
        if (page.isEmpty() || page.toByteArray().size > 2048) return null
        if (page.any { it.code <= 0x20 || it.code == 0x7f || it == '\\' || it.code > 0x7e }) return null
        if (!isUserCode(userCode)) return null
        val schemeEnd = page.indexOf("://")
        if (schemeEnd < 0) return null
        val pathStart = page.indexOf('/', schemeEnd + 3)
        if (pathStart < 0) return null
        if (page.substring(pathStart) != "$PATH?user_code=$userCode") return null
        return page.takeIf { InstanceOrigin.normalize(page.substring(0, pathStart)) == origin }
    }

    /**
     * The instance's sign-in page, but on another origin than the one
     * saved: the instance knows itself by another address (`localhost`
     * for `127.0.0.1`, say), which the UI asks to add on its own.
     */
    fun elsewhere(origin: String, page: String): Boolean {
        val schemeEnd = page.indexOf("://")
        if (schemeEnd < 0) return false
        val pathStart = page.indexOf('/', schemeEnd + 3)
        if (pathStart < 0) return false
        if (page.substring(pathStart).substringBefore('?').substringBefore('#') != PATH) return false
        // Null for an authority with a user or anything else but a host and a port.
        val other = InstanceOrigin.normalize(page.substring(0, pathStart)) ?: return false
        return other != origin
    }

    /** A user code as Better Auth's device flow writes one. */
    fun isUserCode(value: String): Boolean =
        value.length in 1..64 && value.all { it in 'a'..'z' || it in 'A'..'Z' || it in '0'..'9' || it == '-' }
}
