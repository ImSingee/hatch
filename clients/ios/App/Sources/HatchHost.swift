import HatchAppCore
import HatchGlanceStore
import HatchGlanceUI
import HatchShellCore
import NativeShell
import OSLog
import UIKit

/// What the app holds for as long as it runs, with or without a screen: the
/// saved instances, each one's trust store and App packages, push, and the
/// widgets and Live Activities. A glance tap or a push that starts an
/// activity runs the app with no scene, so none of it belongs to one; the
/// screen (`ShellController`) is told what concerns it.
@MainActor
final class HatchHost: InstanceHostDelegate, GlanceSessions, BackgroundTaskApps, MediaApps, GlanceTapApps {
    nonisolated private static let log = Logger(subsystem: "app.hatch.mobile", category: "host")
    #if DEBUG
        static let loopbackHTTP = true
    #else
        static let loopbackHTTP = false
    #endif

    /// The one host, made on first use. Before the device's first unlock
    /// the instance list cannot be read, and a host made then would take it
    /// for empty and could save that: a launch without a screen asks
    /// `ready()` first.
    static let shared = HatchHost()

    private static var support: URL {
        FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
    }
    private static var instancesDirectory: URL { support.appendingPathComponent("Instances", isDirectory: true) }

    /// The host, once the instance list can be read; nil until then.
    static func ready() -> HatchHost? {
        KeychainStorage(directory: instancesDirectory).isReadable ? shared : nil
    }

    /// What is different in the app made for one App; nil in Hatch itself.
    let standalone = StandaloneShell()
    let transport: HTTPTransport = URLSessionTransport()
    let client: InstanceClient
    let instances: InstanceHost
    /// Where each instance's files are kept.
    let directories: InstanceDirectories
    private(set) var packages: PlatformUiPackages?
    private var trusts: [String: InstanceTrust] = [:]
    /// Each instance's native App packages, opened in its one trust store.
    private var appPackages: [String: AppPackages] = [:]
    private let pushDevice = PushDevice()
    private(set) lazy var push = PushRegistrar(platform: pushDevice, onlyApp: standalone?.app.id)
    private let glanceDevice = GlanceDeviceKit()
    private(set) lazy var glance = GlanceCenter(
        store: KeychainGlanceStore(group: KeychainGlanceStore.sharedGroup()), device: glanceDevice, sessions: self,
        onlyApp: standalone?.app.id, slugListed: { [standalone] in standalone?.links.learned(slug: $0) })
    /// The Apps' actions for the Shortcuts app and Siri; nil where the system
    /// cannot offer them.
    private(set) lazy var actions: AppActionCenter? = {
        guard #available(iOS 17.2, *) else { return nil }
        return AppActionCenter(
            onlyApp: standalone?.app.id,
            shell: .init(
                origins: { [instances] in instances.signedInOrigins },
                session: { [instances] in instances.session(for: $0) },
                account: { [instances] in instances.account(for: $0) },
                directory: { [directories] in directories.account($0) }, transport: transport,
                run: { [unowned self] in await run($0, on: $1, limit: $2) },
                refused: { [unowned self] origin, token in
                    if await instances.confirmsRefusal(origin: origin, token: token) { expire(origin, token: token) }
                },
                changed: { [unowned self] in shortcutsChanged() },
                failed: { Self.log.error("the Apps' actions: \(String(describing: $0), privacy: .public)") }))
    }()
    private var shortcutsUpdate: Task<Void, Never>?
    /// The native capabilities an App may use on this device now.
    var offered: Set<String> { actions == nil ? glance.offered : glance.offered.union([AppAction.capability]) }
    private lazy var headless = HeadlessApps(host: self)
    /// The engines with no window, for taps and background tasks alike.
    private lazy var runs = HeadlessRuns(launcher: headless)
    private(set) lazy var taps = GlanceTaps(dispatcher: GlanceActionDispatcher(runs: runs), apps: self)
    private let refresh = BackgroundRefresh()
    /// The capabilities this app offers Apps that need the consent of the
    /// device's user (`docs/app-native-runtime.md`, "Device consent"). With
    /// none there is nothing to show in Me, "App permissions", nor to ask
    /// the instances about.
    static var sensitive: Set<String> {
        var out: Set<String> = [DeviceHttp.capability]
        if SystemHealth.isAvailable { out.insert(Health.capability) }
        if #available(iOS 26.0, *) { out.insert(Alarm.capability) }
        return out
    }
    /// The device's health data; nil where there is none.
    private(set) lazy var health: SystemHealth? = SystemHealth.isAvailable ? SystemHealth() : nil
    /// The Apps' alarms; nil where the system has none for other apps.
    private(set) lazy var alarms: AlarmHost? = {
        guard #available(iOS 26.0, *) else { return nil }
        let system = SystemAlarms()
        let host = AlarmHost(
            directories: directories, system: system,
            shell: .init(
                session: { [instances] in instances.session(for: $0) },
                consented: { [unowned self] account, appId in
                    // A build for another App may have left its alarms.
                    guard standalone == nil || standalone?.app.id == appId else { return false }
                    return consents(account).stands(appId: appId, capability: Alarm.capability, scope: [:])
                },
                signedOut: { [instances] in instances.signedOutOrigins.contains($0) },
                failed: { Self.log.error("alarms: \(String(describing: $0), privacy: .public)") }))
        system.watch { [weak host] in await host?.settle() }
        return host
    }()
    /// The Apps' HTTP servers on this device (`docs/device-http.md`).
    private(set) lazy var servers: DeviceHttpHost = .init(
        shell: .init(
            store: { [unowned self] in consents($0) }, directory: { [directories] in directories.account($0) },
            ask: { [unowned self] in await standing.ask($0, $1) },
            changed: { [unowned self] in shell?.serversChanged($0) },
            // A device that locks itself answers nobody.
            listens: { UIApplication.shared.isIdleTimerDisabled = $0 }))
    private static let checkedKey = "hatch.standing.checked"
    /// An App an alarm opens before the screen is there.
    private var waitingOpen: (app: ShortcutAppID, slug: String)?
    private var consentStores: [DeviceAccount: NativeConsentStore] = [:]
    private(set) lazy var standing: NativeStanding = .init(
        capabilities: Self.sensitive, onlyApp: standalone?.app.id,
        shell: .init(
            store: { [unowned self] in consents($0) }, session: { [instances] in instances.session(for: $0) },
            describe: { [transport] origin, token, appId in
                guard let url = URL(string: origin) else { throw URLError(.badURL) }
                return try await PlatformClient(origin: url, credential: { token }, transport: transport)
                    .describeApp(appId)
            },
            holders: { [unowned self] in (await alarms?.apps($0) ?? []).union(servers.apps($0)) },
            ending: { [unowned self] account, appId, capability, granted in
                if capability == DeviceHttp.capability { servers.ends(account, appId, granted: granted) }
            },
            withdrawn: { [unowned self] account, appId, capability in
                if capability == Alarm.capability { await alarms?.withdrawn(account, appId) }
                if capability == DeviceHttp.capability { servers.withdrawn(account, appId) }
            },
            described: { [unowned self] in
                servers.described($0, $1)
                await alarms?.renamed($0, $1.appId, name: $1.name, slug: $1.slug)
            },
            refused: { [unowned self] in expire($0, token: $1) },
            failed: {
                Self.log.error("what Apps may use on this device: \(String(describing: $0), privacy: .public)")
            }))
    private(set) lazy var tasks = BackgroundTaskCenter(
        apps: self, system: refresh, onlyApp: standalone?.app.id)
    private(set) lazy var media = AppMedia(apps: self, transport: transport)
    /// Keeps the app awake while the player loads with no sound yet.
    private var mediaLoad = UIBackgroundTaskIdentifier.invalid
    /// The App whose background task runs in an engine of its own.
    private var taskEngine: (id: UUID, origin: String, appId: String)?
    private var launched = false
    weak var shell: ShellController?

    private init() {
        client = InstanceClient(transport: transport)
        directories = InstanceDirectories(
            support: Self.support, caches: FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0])
        instances = InstanceHost(
            storage: KeychainStorage(directory: Self.instancesDirectory), client: client,
            allowLoopbackHTTP: Self.loopbackHTTP)
        instances.delegate = self
        if let standalone { instances.keepOnly(standalone.app.origin) }
        refresh.wanted = { [unowned self] in
            let keeps = alarms.map(\.any) ?? false
            return StandingSchedule.wake(tasks: $0, keeps: keeps, checked: standingChecked, now: Date())
        }
        push.registered = { [weak self] origin in Task { await self?.glance.deviceRegistered(origin) } }
        // What a sign-out moved aside and did not delete (the app stopped
        // first, or the deletion failed): only those, so it runs beside the
        // first screen.
        let directories = directories
        Task.detached(priority: .utility) {
            let files = FileManager.default
            let instances = (try? files.contentsOfDirectory(atPath: directories.instancesRoot.path)) ?? []
            for name in instances { AppStorage.deleteForgotten(directories.instancesRoot.appendingPathComponent(name)) }
            let apps = directories.caches.appendingPathComponent("Apps", isDirectory: true)
            for name in (try? files.contentsOfDirectory(atPath: apps.path)) ?? [] {
                Self.deleteForgottenCaches(apps.appendingPathComponent(name, isDirectory: true))
            }
        }
        // A sign-out the app stopped in: its instance has no session (the
        // picker shows it signed out), and it ends now.
        for origin in instances.interruptedSignOuts {
            Task { [weak self] in
                await self?.instances.signOut(origin: origin) { moveAside in
                    if moveAside { await self?.appsSignedOut(origin) }
                }
            }
        }
        // The app made for one App runs its built-in platform UI alone: an
        // instance's copy may be one that shows the Desk whatever `hello` says.
        if standalone != nil {
            packages = nil
        } else if let grant = BuiltInPlatformUI.grant.flatMap({ try? StrictJSON.read($0) }),
            let hostGrant = try? PlatformUiGrant(reading: grant)
        {
            packages = PlatformUiPackages(
                directory: { directories.platformUiPackages($0) },
                trust: { [unowned self] in self.trust(for: $0) }, hostGrant: hostGrant,
                hostMajors: HostContract.major...HostContract.major, hostBuild: BuiltInPlatformUI.digest)
        } else {
            Self.log.error("the built-in grant is unreadable: instances' packages are not used")
        }
        glanceDevice.watch(
            pushToStart: { [weak self] in await self?.glance.pushToStartChanged($0) },
            appeared: { [weak self] in await self?.glance.activityAppeared($0, appId: $1) },
            activity: { [weak self] in await self?.glance.activityToken($0, $1, appId: $2, $3) })
    }

    // MARK: - The screen

    /// The first screen of this run is there.
    func appeared() {
        refreshPush(token: nil)
        if let open = waitingOpen {
            waitingOpen = nil
            openApp(open.app, at: open.slug)
        }
        PushTokens.shared.changed = { [weak self] token in self?.refreshPush(token: token) }
        guard !launched else { return enteredForeground() }
        launched = true
        Task { await glance.launch() }
        Task { await actions?.refresh() }
        checkStanding()
    }

    func enteredForeground() {
        guard launched else { return }
        Task { await glance.foreground() }
        Task { await actions?.refresh() }
        checkStanding()
    }

    /// Asks the instances whether the Apps still may have what the user
    /// allowed them.
    private func checkStanding() {
        Task {
            await alarms?.settle()
            await askStanding()
        }
    }

    private func askStanding() async {
        for origin in instances.signedInOrigins { await standing.check(origin) }
        if !Task.isCancelled { UserDefaults.standard.set(Date(), forKey: Self.checkedKey) }
    }

    private var standingChecked: Date? { UserDefaults.standard.object(forKey: Self.checkedKey) as? Date }

    /// The same in the background refresh, while there are alarms: one may
    /// ring for an App that is gone until then.
    func checkStandingIfDue() async {
        guard let alarms else { return }
        await alarms.settle()
        guard StandingSchedule.isDue(keeps: alarms.any, checked: standingChecked, now: Date()) else { return }
        await askStanding()
        tasks.schedule()
    }

    /// Opens the App of an alarm of this device, which had `slug` when it was
    /// set. One that is gone opens nothing.
    func openAlarmApp(_ app: ShortcutAppID, at slug: String) async {
        guard let actions else { return openApp(app, at: slug) }
        if let slug = await actions.address(ofAlarmOf: app, at: slug) { openApp(app, at: slug) }
    }

    /// Opens an App on its instance, which has it at `slug`. The app made for
    /// this one may not have heard of that slug yet.
    func openApp(_ app: ShortcutAppID, at slug: String) {
        let path = HatchLinks.appPage(slug, id: standalone == nil ? nil : app.appId)
        guard HatchLinks.hasScreen(path) else { return }
        guard let shell else { return waitingOpen = (app, slug) }
        shell.open(.link(path: path), instance: app.origin, trusted: true)
    }

    func enteredBackground() {
        tasks.schedule()
        #if DEBUG && targetEnvironment(simulator)
            refresh.runOnSimulator { [weak self] in
                await self?.tasks.runDue(until: $0)
                await self?.checkStandingIfDue()
            }
        #endif
    }

    // MARK: - An instance's Apps

    /// What an App of a signed-in instance runs with.
    struct Apps {
        let origin: String
        let account: DeviceAccount
        let url: URL
        let token: String
        let packages: AppPackages
        /// Each account keeps its own App storage, and NSH its own caches
        /// (images an App loaded with the account's session).
        let accountDirectory: URL
        let cacheRoot: URL
    }

    func apps(_ origin: String) -> Apps? {
        guard let url = URL(string: origin), let session = instances.session(for: origin) else { return nil }
        let account = DeviceAccount(origin: origin, user: session.user.id)
        let directory = directories.account(account)
        return Apps(
            origin: origin, account: account, url: url, token: session.token, packages: appPackages(for: origin),
            accountDirectory: directory,
            cacheRoot: directories.apps(origin).appendingPathComponent(
                "engine/\(directory.lastPathComponent)", isDirectory: true))
    }

    /// The one store of the account: two would lose each other's changes.
    func consents(_ account: DeviceAccount) -> NativeConsentStore {
        if let store = consentStores[account] { return store }
        let store = NativeConsentStore(directory: directories.account(account))
        consentStores[account] = store
        return store
    }

    /// The instance's one trust store, shared by everything started for it.
    private func trust(for origin: String) -> InstanceTrust {
        if let trust = trusts[origin] { return trust }
        let trust = InstanceTrust(
            directory: directories.instance(origin), makeStore: { try NshStore(directory: $0) })
        trust.revoking = { [weak self] revocations in
            guard let self else { return }
            let packages = appPackages(for: origin)
            let revoked = { (running: RunningPackage) in await packages.revoked(running, revocations: revocations) }
            headless.endRevoked(origin, revoked)
            shell?.trustRevoked(origin, revocations: revocations, app: revoked)
        }
        trusts[origin] = trust
        return trust
    }

    private func appPackages(for origin: String) -> AppPackages {
        if let packages = appPackages[origin] { return packages }
        let packages = AppPackages(
            directory: directories.apps(origin).appendingPathComponent("packages", isDirectory: true),
            trust: trust(for: origin))
        appPackages[origin] = packages
        return packages
    }

    /// The instance refused `token`: the session ended, and the screen that
    /// shows the instance goes to the picker.
    func expire(_ origin: String, token: String) {
        let shown = shell?.shownInstance == origin
        guard instances.expire(origin: origin, token: token), shown else { return }
        shell?.startSoon(.picker)
    }

    /// An App's call or open, or a download, was refused `token` with HTTP
    /// 401. An App's backend or a reverse proxy may have said it, so the
    /// instance is asked whether the session ended: by the platform UI that
    /// shows it, or from here for an App a widget's tap runs without one.
    func refused(_ origin: String, token: String) {
        if shell?.askedAboutSession(origin, token: token) == true { return }
        Task {
            if await instances.confirmsRefusal(origin: origin, token: token) { expire(origin, token: token) }
        }
    }

    // MARK: - Background tasks

    var taskOrigins: [String] { instances.signedInOrigins }

    func taskAccount(_ origin: String) -> BackgroundTaskAccount? {
        apps(origin).map { BackgroundTaskAccount(token: $0.token, directory: $0.accountDirectory) }
    }

    /// The App runs in one engine at a time: one that is open runs its task
    /// itself.
    func runTask(_ request: BackgroundTaskRequest) async -> BackgroundTaskResult {
        guard apps(request.origin) != nil else { return .skipped }
        if let sessions = shell?.sessions(of: request.origin) {
            switch sessions.engine(for: request.appId) {
            case .starting, .ended: return .skipped
            case .open(let runner): return await runner.backgroundTask(request)
            case .none: break
            }
        }
        // The user goes first, also while the tap has no engine yet.
        guard !taps.atWork(request.origin, appId: request.appId) else { return .skipped }
        // One that still stops does not take the next one's place.
        let id = UUID()
        taskEngine = (id, request.origin, request.appId)
        defer { if taskEngine?.id == id { taskEngine = nil } }
        let accepted = Accepted()
        let run = HeadlessRun(
            instance: request.origin, appId: request.appId, capability: BackgroundTasks.capability,
            doneCall: BackgroundTasks.hostCall(BackgroundTasks.doneMethod),
            params: { id in
                [
                    "surface": BackgroundTasks.surface,
                    "backgroundTask": BackgroundTasks.request(id: id, name: request.name, deadline: request.deadline),
                ]
            },
            handlers: [
                BackgroundTasks.hostCall(BackgroundTasks.startedMethod): { _ in
                    await accepted.set()
                    return ["ok": true]
                }
            ])
        let outcome = await runs.run(run, timeout: request.limit, waits: false, untilStopped: true)
        return BackgroundTaskResult(outcome, accepted: accepted.value)
    }

    @MainActor
    private final class Accepted {
        private(set) var value = false
        func set() { value = true }
    }

    func behindFailure(_ origin: String, appId: String, within seconds: TimeInterval) async -> BackgroundTaskResult? {
        guard let apps = apps(origin) else { return .unreachable }
        let client = PlatformClient(origin: apps.url, credential: { apps.token }, transport: transport)
        return await BackgroundTaskResult.behindFailure(of: appId, within: seconds) {
            try await client.describeApp(appId, timeout: seconds)
        }
    }

    // MARK: - Sound and video

    func mediaAccount(_ origin: String) -> MediaAccount? {
        apps(origin).map { MediaAccount(token: $0.token, directory: $0.accountDirectory) }
    }

    func mediaGrant(_ origin: String, appId: String) async -> MediaGrant {
        guard let apps = apps(origin) else { return .unknown }
        let client = PlatformClient(origin: apps.url, credential: { apps.token }, transport: transport)
        // Short: the next item waits for it.
        return await MediaGrant.ask(within: 5, refused: { refused(origin, token: apps.token) }) {
            try await client.describeApp(appId, timeout: 5)
        }
    }

    func mediaRefused(_ origin: String, token: String) { refused(origin, token: token) }

    func mediaLoads(_ loads: Bool) {
        let app = UIApplication.shared
        if loads, mediaLoad == .invalid {
            mediaLoad = app.beginBackgroundTask(withName: "media") { [weak self] in self?.mediaLoads(false) }
        } else if !loads, mediaLoad != .invalid {
            app.endBackgroundTask(mediaLoad)
            mediaLoad = .invalid
        }
    }

    // MARK: - Glance

    /// Runs a tap's action in its App, on the instance it belongs to, then
    /// reads the App again: the action may have changed its widget.
    func run(_ tap: GlanceActionRequest) async {
        guard let origin = await glance.instance(for: tap) else {
            Self.log.notice("a glance tap is for no App this app may run")
            return
        }
        let outcome = await taps.run(tap, on: origin) { [self] in await userRuns(tap.appId, on: origin) }
        if outcome != .ok {
            Self.log.notice("a glance tap ended: \(String(describing: outcome), privacy: .public)")
        }
        await glance.syncApp(origin, tap.appId)
    }

    /// The user goes first: the engine of a tap or an action would wait for
    /// the background task's.
    private func userRuns(_ appId: String, on origin: String) async {
        if let taskEngine, taskEngine.origin == origin, taskEngine.appId == appId {
            await tasks.userOpens(origin, appId: appId)
        }
    }

    /// Runs an App's action; what it changed shows in the App's widget
    /// after its answer.
    private func run(_ action: AppRequest, on origin: String, limit: TimeInterval) async -> AppRequestOutcome {
        let outcome = await taps.run(action, on: origin, limit: limit) { [self] in
            await userRuns(action.appId, on: origin)
        }
        // iOS suspends the app once the shortcut has its answer.
        let app = UIApplication.shared
        var held = UIBackgroundTaskIdentifier.invalid
        let release = {
            app.endBackgroundTask(held)
            held = .invalid
        }
        held = app.beginBackgroundTask(expirationHandler: release)
        Task {
            await glance.syncApp(origin, action.appId)
            release()
        }
        return outcome
    }

    /// Siri takes the choices of the phrases again, once for the changes of
    /// a moment.
    private func shortcutsChanged() {
        guard #available(iOS 17.2, *), shortcutsUpdate == nil else { return }
        shortcutsUpdate = Task {
            try? await Task.sleep(nanoseconds: 1_000_000_000)
            shortcutsUpdate = nil
            HatchShortcuts.updateAppShortcutParameters()
        }
    }

    func appEngine(_ origin: String, appId: String) -> AppSessions.Engine {
        shell?.sessions(of: origin)?.engine(for: appId) ?? .none
    }

    func appStarted(_ origin: String, appId: String) async {
        await shell?.sessions(of: origin)?.started(appId)
    }

    func describeApp(_ origin: String, appId: String) async throws -> AppDescription {
        guard let apps = apps(origin) else {
            throw PlatformError(code: "unauthenticated", message: "Sign in to this instance again.")
        }
        return try await PlatformClient(origin: apps.url, credential: { apps.token }, transport: transport)
            .describeApp(appId)
    }

    var glanceOrigins: [String] { instances.signedInOrigins }

    func glanceToken(_ origin: String) -> String? { instances.session(for: origin)?.token }

    func glanceAccount(_ origin: String, token: String) -> GlanceAccount? {
        URL(string: origin).map { PlatformGlanceAccount(origin: $0, token: token, transport: transport) }
    }

    func glanceUnauthorized(_ origin: String, token: String) { expire(origin, token: token) }

    // MARK: - Push

    func pushAccount(_ origin: String, token: String) -> PushAccount? {
        guard let url = URL(string: origin) else { return nil }
        return PlatformPushAccount(origin: url, token: token, transport: transport)
    }

    /// Sends this device's token again to every instance it gets pushes
    /// from (a launch, or a new token).
    private func refreshPush(token: String?) {
        for origin in instances.origins {
            guard let session = instances.session(for: origin), pushDevice.record(for: origin) != nil,
                let account = pushAccount(origin, token: session.token)
            else { continue }
            Task { await push.refresh(origin, account: account, token: token) }
        }
    }

    // MARK: - InstanceHostDelegate

    func instanceHost(start role: HostContract.Role) {
        shell?.startSoon(role)
        // A new session: its widgets and activities.
        guard case .signedIn(let origin) = role else { return }
        Task { await glance.sync(origin) }
        Task { await actions?.started(origin) }
        // Another account's alarms on this instance end with this sign-in.
        if let user = instances.session(for: origin)?.user.id {
            Task { await alarms?.signedOut(origin, except: user) }
        }
    }

    /// The language the last user chose is kept while someone is signed in
    /// to a saved instance; the next user's screens follow the device.
    func forgetLanguage() {
        if !instances.anySignedIn { HostText.language = nil }
    }

    func instanceHost(signInEnded attemptId: String, outcome: String) {
        // One that failed may have dropped the session it was to replace.
        forgetLanguage()
        shell?.signInEnded(attemptId, outcome: outcome)
    }

    func instanceHost(willSignOut origin: String, token: String?) async {
        // Here too: `appsSignedOut` does not run for an instance removed.
        shell?.endQuestions(origin)
        servers.end(origin)
        shell?.sessionEnding(origin, token: token)
        await alarms?.signedOut(origin)
        await glanceEnded(origin)
        // While the session still works: the instance turns the device off,
        // and forgets its glance tokens with it.
        await push.disable(origin, account: token.flatMap { pushAccount(origin, token: $0) })
        shell?.forgetSession(origin)
        PushController.shared.removeDelivered(for: origin)
    }

    func instanceHost(signedOut origin: String) {
        forgetLanguage()
        actions?.signedOut(origin)
        let instance = directories.instance(origin)
        let apps = directories.apps(origin)
        Task.detached(priority: .utility) {
            if !AppStorage.deleteForgotten(instance) {
                Self.log.error("some of what Apps saved for a signed-out account is left until the next launch")
            }
            Self.deleteForgottenCaches(apps)
        }
    }

    func instanceHost(expired origin: String) {
        forgetLanguage()
        ended(origin)
    }

    func instanceHost(replaced origin: String) {
        // The new session may not have been kept: nobody is signed in then.
        forgetLanguage()
        ended(origin)
    }

    private func ended(_ origin: String) {
        servers.end(origin)
        shell?.sessionEnding(origin)
        shortcutsChanged()
        PushController.shared.removeDelivered(for: origin)
        Task {
            await glanceEnded(origin)
            await push.disable(origin, account: nil)
        }
    }

    /// Those that wait for their turn too, and their engines at once. What
    /// an App plays needs no engine, and ends as well.
    private func endHeadless(_ origin: String) {
        media.center.ended(origin, accounts: (try? AppStorage.accountDirectories(directories.instance(origin))) ?? [])
        tasks.endAll(origin)
        taps.endAll(origin)
        headless.endAll(origin)
    }

    /// Ends what runs and shows for the instance's Apps outside the screen.
    private func glanceEnded(_ origin: String) async {
        endHeadless(origin)
        await glance.clear(origin)
    }

    func instanceHost(removed origin: String) async {
        await glanceEnded(origin)
        await push.disable(origin, account: nil)
        // Its engine stopped already; a check it began stops at its next
        // step, and the store is removed once no caller uses it. Then
        // nothing writes there again, and the files go now.
        await packages?.remove(origin)
        if let apps = appPackages[origin] {
            await apps.remove()
            if appPackages[origin] === apps { appPackages[origin] = nil }
        }
        if let trust = trusts[origin] {
            await trust.remove()
            if trusts[origin] === trust { trusts[origin] = nil }
        }
        actions?.signedOut(origin)
        for directory in directories.all(origin) { try? FileManager.default.removeItem(at: directory) }
        if !FileManager.default.fileExists(atPath: directories.instance(origin).path) { servers.deleted(origin) }
    }

    // MARK: - What Apps saved

    /// Moves what every account's Apps saved for the instance, and NSH's
    /// caches for them, out of reach in a rename each: the UI waits for the
    /// sign-out, so the deletion comes after it (`instanceHost(signedOut:)`).
    func appsSignedOut(_ origin: String) async {
        // A yes from here on would be kept for an account that is gone.
        shell?.endQuestions(origin)
        servers.end(origin)
        // Before their record is moved aside.
        await alarms?.signedOut(origin)
        // An App a tap or a task runs would write there again.
        endHeadless(origin)
        // Each account has its own storage, so another account never finds
        // it even if this fails.
        if AppStorage.moveAside(directories.instance(origin)) {
            servers.deleted(origin)
        } else {
            Self.log.error("could not move aside what Apps saved for a signed-out account")
        }
        let engine = directories.apps(origin).appendingPathComponent("engine", isDirectory: true)
        if FileManager.default.fileExists(atPath: engine.path) {
            let aside = directories.apps(origin).appendingPathComponent(
                "\(Self.forgottenCaches)\(UUID().uuidString)", isDirectory: true)
            if (try? FileManager.default.moveItem(at: engine, to: aside)) == nil {
                try? FileManager.default.removeItem(at: engine)
            }
        }
    }

    nonisolated private static let forgottenCaches = "engine-forgotten-"

    /// Deletes the App caches sign-outs moved aside in `appsDirectory`.
    nonisolated private static func deleteForgottenCaches(_ appsDirectory: URL) {
        let files = FileManager.default
        for name in (try? files.contentsOfDirectory(atPath: appsDirectory.path)) ?? []
        where name.hasPrefix(forgottenCaches) {
            try? files.removeItem(at: appsDirectory.appendingPathComponent(name))
        }
    }
}
