import Foundation

/// The `hatch.host.*` contract the platform UI speaks to its host
/// (`packages/hatch-platform-ui/app/host/contract.ts`,
/// `docs/platform-ui-host.md`). This host serves major 1.
public enum HostContract {
    public static let major = 1

    /// Every call the built-in copy's grant names (`capabilities.host` in its
    /// `nsh.json`). `HostContractTests` keeps this list equal to that grant,
    /// and every name has a place in `HostCall`.
    public enum Call: String, CaseIterable, Sendable {
        case hello = "hatch.host.hello"
        case sessionGet = "hatch.host.session.get"
        case sessionExpired = "hatch.host.session.expired"
        case urlOpen = "hatch.host.url.open"
        case appsOpen = "hatch.host.apps.open"
        case appsAttach = "hatch.host.apps.attach"
        case appsClose = "hatch.host.apps.close"
        case widgetsUnits = "hatch.host.widgets.units"
        case widgetsRefresh = "hatch.host.widgets.refresh"
        case cameraCapture = "hatch.host.camera.capture"
        case pushGet = "hatch.host.push.get"
        case pushSet = "hatch.host.push.set"
        case pushOpenSettings = "hatch.host.push.openSettings"
        case notificationsDeleted = "hatch.host.notifications.deleted"
        case sessionSignOut = "hatch.host.session.signOut"
        case themeChanged = "hatch.host.theme.changed"
        case themeShown = "hatch.host.theme.shown"
        case languageChanged = "hatch.host.language.changed"
        case licensesShow = "hatch.host.licenses.show"
        case clipboardWrite = "hatch.host.clipboard.write"
        case consentsList = "hatch.host.consents.list"
        case consentsWithdraw = "hatch.host.consents.withdraw"
        // The Apps' actions on the home screen: the Android app's alone.
        case actionsList = "hatch.host.actions.list"
        case actionsPin = "hatch.host.actions.pin"
        // An App's HTTP server on the device.
        case serversStop = "hatch.host.servers.stop"
        case instancesChoose = "hatch.host.instances.choose"
        case instancesList = "hatch.host.instances.list"
        case instancesAdd = "hatch.host.instances.add"
        case instancesRemove = "hatch.host.instances.remove"
        case instancesSelect = "hatch.host.instances.select"
        case signInBegin = "hatch.host.signIn.begin"
        case signInCancel = "hatch.host.signIn.cancel"
        // The application of one App: the macOS app's alone.
        case standaloneGet = "hatch.host.standalone.get"
        case standaloneCreate = "hatch.host.standalone.create"
        case standaloneOpen = "hatch.host.standalone.open"
        case standaloneRemove = "hatch.host.standalone.remove"
        // The Apps' items in the menu bar: the macOS app's alone.
        case menuBarGet = "hatch.host.menuBar.get"
        case menuBarSet = "hatch.host.menuBar.set"
        case menuBarOpenAtLogin = "hatch.host.menuBar.openAtLogin"
        // `@hatch/ui`'s own calls, granted to the UI as to every App.
        case themeGet = "hatch.theme.get"
        case navSetTitle = "hatch.nav.setTitle"
        case navSetRoute = "hatch.nav.setRoute"
        case navOpen = "hatch.nav.open"

        /// The picker's calls: only the engine the host started as the
        /// picker gets them ("The instance picker").
        public var pickerOnly: Bool {
            switch self {
            case .instancesList, .instancesAdd, .instancesRemove, .instancesSelect, .signInBegin, .signInCancel:
                return true
            default:
                return false
            }
        }

        /// The capability a host lists in `hello` for this call; nil for the
        /// required calls and the library's.
        public var capability: Capability? {
            switch self {
            case .hello, .sessionGet, .sessionExpired, .themeGet, .navSetTitle, .navSetRoute, .navOpen: return nil
            case .urlOpen: return .urlOpen
            case .appsOpen: return .appsOpen
            case .appsAttach: return .appsAttach
            case .appsClose: return .appsClose
            case .widgetsUnits, .widgetsRefresh: return .widgets
            case .cameraCapture: return .cameraCapture
            case .pushGet, .pushSet, .pushOpenSettings: return .push
            case .notificationsDeleted: return .notificationsDeleted
            case .sessionSignOut: return .sessionSignOut
            case .themeChanged: return .theme
            case .themeShown: return .appThemes
            case .languageChanged: return .language
            case .licensesShow: return .licenses
            case .clipboardWrite: return .clipboardWrite
            case .consentsList, .consentsWithdraw: return .consents
            case .actionsList, .actionsPin: return .actions
            case .serversStop: return .servers
            case .instancesChoose: return .instancesChoose
            case .standaloneGet, .standaloneCreate, .standaloneOpen, .standaloneRemove: return .standalone
            case .menuBarGet, .menuBarSet, .menuBarOpenAtLogin: return .menuBar
            case .instancesList, .instancesAdd, .instancesRemove, .instancesSelect, .signInBegin, .signInCancel:
                return .instances
            }
        }
    }

    public enum Event: String, Sendable {
        case sessionChanged = "hatch.host.session.changed"
        case appsClosed = "hatch.host.apps.closed"
        case appsNavigate = "hatch.host.apps.navigate"
        case widgetsStarted = "hatch.host.widgets.started"
        case widgetsRefreshable = "hatch.host.widgets.refreshable"
        case widgetsRefreshed = "hatch.host.widgets.refreshed"
        case pushChanged = "hatch.host.push.changed"
        case pushOpened = "hatch.host.push.opened"
        case signInEnded = "hatch.host.signIn.ended"
        /// A link to a page of the instance (`links`).
        case linkOpen = "hatch.host.link.open"
        /// Where the display folds across the engine (`window`).
        case windowChanged = "hatch.host.window.changed"
        /// The central server's announcements (`announcements`).
        case announcementsChanged = "hatch.host.announcements.changed"
        /// The App sessions other devices can reach now (`servers`).
        case serversChanged = "hatch.host.servers.changed"
        /// A quick action of the app made for one App (`commands`).
        case command = "hatch.host.command"
        /// `@hatch/ui`'s theme event, as every App gets it.
        case theme = "hatch.theme"
    }

    public enum Capability: String, CaseIterable, Sendable {
        case urlOpen = "url.open"
        case appsOpen = "apps.open"
        case appsAttach = "apps.attach"
        case appsClose = "apps.close"
        case widgets
        /// `widgets` includes those of the `web` runtime. The UI shows them
        /// in web views here.
        case widgetsWeb = "widgets.web"
        /// The host says where in an App a session is. This one does not.
        case appsRoute = "apps.route"
        case cameraCapture = "camera.capture"
        case push
        /// The host takes the pushes of deleted notifications off the
        /// screen.
        case notificationsDeleted = "notifications.deleted"
        case sessionSignOut = "session.signOut"
        case theme
        /// Every App has the theme its user gave it, and the platform UI says
        /// which App has the whole screen (`theme.shown`).
        case appThemes
        case language
        case licenses
        /// The host puts text on the clipboard.
        case clipboardWrite = "clipboard.write"
        /// What the device's user allowed the Apps, where the host offers
        /// them a capability that needs it.
        case consents
        /// The launcher takes an App's actions. iOS has them in Shortcuts.
        case actions
        /// The Apps' HTTP servers on the device (`docs/device-http.md`),
        /// under a UI that knows them.
        case servers
        case instances
        case instancesChoose = "instances.choose"
        /// The host sends `hatch.host.link.open` for a `hatch:` link.
        case links
        /// The host sends `hatch.host.window.changed` with the display's
        /// folds, once after `hello` and on every change.
        case window
        /// `url.open` takes the mode `download`.
        case downloads
        /// The host sends `hatch.host.announcements.changed`, once after
        /// `hello` and on every change. Both roles get it.
        case announcements
        /// `apps.open` takes a page of the instance (`InstancePages`).
        case pages
        /// The host sends `hatch.host.command` for what the user chose in
        /// the app's menu: on a phone, the quick actions of the app made for
        /// one App, signed out too.
        case commands
        /// The host makes an application of one App. A phone does not.
        case standalone
        /// The host shows Apps' items in the menu bar. A phone has none.
        case menuBar
        /// A browser's host takes what an open chat says. An app's screen
        /// needs none.
        case chatText = "chat.text"
    }

    /// What started an engine. Only the host's own record of it decides
    /// which calls the engine gets, never the package it runs or its grant.
    public enum Role: Equatable, Sendable {
        /// The built-in copy with no session: the instance picker.
        case picker
        /// The platform UI for one instance, for the engine's whole life.
        case signedIn(origin: String)
    }

    /// The capabilities this host lists to an engine of `role`, out of those
    /// it implements (`implemented`). The picker gets `instances`, and only
    /// the picker; a signed-in engine may only leave for it.
    public static func capabilities(for role: Role, implemented: Set<Capability>) -> [String] {
        Capability.allCases.filter { capability in
            guard implemented.contains(capability) else { return false }
            switch (capability, role) {
            case (.instances, .signedIn): return false
            case (.instancesChoose, .picker): return false
            // An engine without a session has nothing to sign out of, run
            // or receive.
            case (.sessionSignOut, .picker), (.appsOpen, .picker), (.appsAttach, .picker),
                (.appsClose, .picker), (.widgets, .picker), (.widgetsWeb, .picker), (.appsRoute, .picker), (.push, .picker), (.notificationsDeleted, .picker),
                (.theme, .picker), (.appThemes, .picker), (.clipboardWrite, .picker),
                (.cameraCapture, .picker), (.links, .picker), (.downloads, .picker), (.pages, .picker),
                (.consents, .picker), (.actions, .picker), (.servers, .picker), (.standalone, .picker), (.menuBar, .picker), (.chatText, .picker):
                return false
            default: return true
            }
        }.map(\.rawValue)
    }

    /// Whether an engine of `role` may make `call`, given what the host
    /// listed to it. The required calls and the library's always pass; the
    /// rest only under a capability the engine was given.
    public static func allows(_ call: Call, role: Role, implemented: Set<Capability>) -> Bool {
        guard let capability = call.capability else { return true }
        return capabilities(for: role, implemented: implemented).contains(capability.rawValue)
    }

    /// The `hello` answer.
    public static func hello(
        role: Role, implemented: Set<Capability>, hostName: String, hostVersion: String, language: String? = nil
    ) -> [String: Any] {
        [
            "contract": ["min": major, "max": major],
            "host": ["name": hostName, "version": hostVersion, "platform": "ios"],
            "capabilities": capabilities(for: role, implemented: implemented),
            "language": language as Any? ?? NSNull(),
        ]
    }
}

/// A user as the host keeps one with a session.
public struct HostUser: Codable, Equatable, Sendable {
    public var id: String
    public var name: String
    public var email: String?

    public init(id: String, name: String, email: String?) {
        self.id = id
        self.name = name
        self.email = email
    }

    var json: [String: Any] { ["id": id, "name": name, "email": email as Any? ?? NSNull()] }
}

/// A session token as a host may hold one: printable ASCII, at most 8 KiB.
public enum SessionToken {
    public static func isValid(_ value: String) -> Bool {
        !value.isEmpty && value.utf8.count <= 8192 && value.utf8.allSatisfy { (0x21...0x7e).contains($0) }
    }
}

/// The page where the user approves a sign-in to `origin`:
/// `<origin>/cli/authorize?user_code=<userCode>` and nothing else, as the
/// UI's own `signInPage` checks it. An instance that names another page is
/// refused, never rewritten to the saved origin.
public enum SignInPage {
    public static func check(origin: String, page: String, userCode: String) -> String? {
        guard page.utf8.count <= 2048, !page.isEmpty,
            !page.unicodeScalars.contains(where: { $0.value <= 0x20 || $0.value == 0x7f || $0 == "\\" }),
            isUserCode(userCode),
            let components = URLComponents(string: page), components.user == nil, components.password == nil,
            components.fragment == nil, components.percentEncodedPath == "/cli/authorize",
            let items = components.percentEncodedQueryItems, items.count == 1, items[0].name == "user_code",
            items[0].value == userCode,
            // The origin as the page writes it: Foundation's host accessors
            // decode an `xn--` host.
            let schemeEnd = page.range(of: "://"),
            let pathStart = page[schemeEnd.upperBound...].firstIndex(of: "/")
        else { return nil }
        guard InstanceOrigin.normalize(String(page[..<pathStart])) == origin else { return nil }
        return page
    }

    /// The instance's sign-in page, but on another origin than the one
    /// saved: the instance knows itself by another address (`localhost`
    /// for `127.0.0.1`, say), which the UI asks to add on its own.
    public static func elsewhere(origin: String, page: String) -> Bool {
        guard let components = URLComponents(string: page), components.user == nil, components.password == nil,
            components.percentEncodedPath == "/cli/authorize",
            let schemeEnd = page.range(of: "://"),
            let pathStart = page[schemeEnd.upperBound...].firstIndex(of: "/"),
            let other = InstanceOrigin.normalize(String(page[..<pathStart]))
        else { return false }
        return other != origin
    }

    /// A user code as Better Auth's device flow writes one.
    public static func isUserCode(_ value: String) -> Bool {
        (1...64).contains(value.count)
            && value.unicodeScalars.allSatisfy { $0.isASCII && (CharacterSet.alphanumerics.contains($0) || $0 == "-") }
    }
}
