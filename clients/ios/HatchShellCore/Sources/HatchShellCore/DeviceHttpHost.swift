import Foundation
import HatchAppCore

extension DeviceHttp {
    /// How long something around a server is waited for, in seconds.
    struct Patience {
        /// An App that starts its server as it opens, until the UI shows it.
        var shown = 15.0
        /// From one look at the grant of an App with a server to the next:
        /// nothing tells this app that it changed. A revoke is promised to end
        /// a server within a minute, `answer` included.
        var again = 50.0
        /// For the instance to say what the grant is.
        var answer = 10.0
        /// Until a grant that could not be read is asked for again; then
        /// twice as long each time, at most `again`.
        var first = 5.0
        /// Until a server waits because nobody knows whether its grant
        /// stands: since the instance last said so, of the time in which it
        /// was asked.
        var unconfirmed = 120.0
        /// That time is counted in steps, each by a sleep that ends: iOS may
        /// have the app stand still for hours.
        var step: Double { unconfirmed / 60 }
    }

    static let requestEvent = "hatch.native.device-http.request"
    static let leftEvent = "hatch.native.device-http.left"
    static let changedEvent = "hatch.native.device-http.changed"

    /// What an App's grants let its server be; nil without one, and for an
    /// App that runs no more: the instance goes on naming its grants.
    static func access(_ app: AppDescription) -> Access? {
        guard !app.archived, app.runtime == "native" else { return nil }
        return app.nativeGrants.params(capability).map { $0["access"]?.contains(Access.open.rawValue) == true ? .open : .link }
    }
}

/// The servers the open Apps have on this device: who may have one, by the
/// platform's grant and the user's consent, and what ends it
/// (`docs/device-http.md`). What the user allows is in the account's
/// `NativeConsentStore`, and `NativeStanding` says when it is over.
@MainActor
public final class DeviceHttpHost {
    /// What the app does for it.
    public struct Shell {
        /// The account's consents.
        let store: (DeviceAccount) -> NativeConsentStore
        /// The directory of what the account's Apps saved.
        let directory: (DeviceAccount) -> URL
        /// Asks the instance what the App may do now (`NativeStanding.ask`);
        /// whether it said so.
        let ask: (DeviceAccount, _ appId: String) async -> Bool
        /// Others can reach other Apps of the account now (`sessions`).
        let changed: (DeviceAccount) -> Void
        /// Some server listens now, or none does any more.
        let listens: (Bool) -> Void

        public init(
            store: @escaping (DeviceAccount) -> NativeConsentStore, directory: @escaping (DeviceAccount) -> URL,
            ask: @escaping (DeviceAccount, _ appId: String) async -> Bool,
            changed: @escaping (DeviceAccount) -> Void, listens: @escaping (Bool) -> Void
        ) {
            self.store = store
            self.directory = directory
            self.ask = ask
            self.changed = changed
            self.listens = listens
        }
    }

    let shell: Shell
    let patience: DeviceHttp.Patience
    private let times: DeviceHttp.Times
    /// The time, which goes on while the app stands still.
    let now: () -> ContinuousClock.Instant
    private let connections = DeviceHttpConnections()
    private lazy var networks: DeviceHttpNetworks = SystemNetworks { [weak self] in self?.networkChanged() }
    private var accounts: [DeviceAccount: DeviceHttpAccount] = [:]
    /// Longer than `accounts`: their files are the next session's too.
    private var owed: [DeviceAccount: DeviceHttpOwed] = [:]
    private var listening = false

    public convenience init(shell: Shell) { self.init(shell: shell, networks: nil) }

    init(
        shell: Shell, networks: DeviceHttpNetworks?, patience: DeviceHttp.Patience = .init(),
        times: DeviceHttp.Times = .init(), now: @escaping () -> ContinuousClock.Instant = { .now }
    ) {
        self.shell = shell
        self.patience = patience
        self.times = times
        self.now = now
        if let networks { self.networks = networks }
    }

    /// For one run of an App on the screen, which `session` names to the
    /// platform UI; nil when it may have no server. `send` gives the App an
    /// event.
    public func run(
        _ account: DeviceAccount, _ app: AppDescription, session: String, onScreen: @escaping @MainActor () -> Bool,
        send: @escaping @MainActor (_ event: String, _ data: [String: Any]) -> Void
    ) -> DeviceHttpRun? {
        guard let access = DeviceHttp.access(app) else { return nil }
        let its = self.account(account)
        let run = DeviceHttpRun(
            host: self, account: its, app: app, access: access, session: session, onScreen: onScreen, send: send)
        its.opened.append(.init(run: run))
        return run
    }

    private func account(_ account: DeviceAccount) -> DeviceHttpAccount {
        if let known = accounts[account] { return known }
        let owed = self.owed[account] ?? DeviceHttpOwed()
        self.owed[account] = owed
        let new = DeviceHttpAccount(
            account, store: shell.store(account), owed: owed,
            servers: DeviceHttpServers(
                keys: DeviceHttpKeys(directory: shell.directory(account), owed: owed), networks: networks,
                connections: connections, times: times))
        accounts[account] = new
        return new
    }

    // MARK: - What the platform UI shows and asks for

    /// The sessions whose App others can reach now.
    public func sessions(_ account: DeviceAccount) -> [String] {
        accounts[account]?.runs.filter(\.isOpen).map(\.session).sorted() ?? []
    }

    /// The user ends the server of the App in `session`.
    public func stop(_ account: DeviceAccount, session: String) {
        accounts[account]?.runs.filter { $0.session == session }.forEach { $0.stop() }
    }

    func listens(_ account: DeviceHttpAccount) {
        shell.changed(account.account)
        let now = accounts.values.contains { $0.runs.contains(where: \.isOpen) }
        guard now != listening else { return }
        listening = now
        shell.listens(now)
    }

    func networkChanged() {
        for run in accounts.values.flatMap(\.runs) { run.networkChanged() }
    }

    // MARK: - What ends

    /// The open Apps that may have a server: the instance is asked about
    /// them too.
    public func apps(_ account: DeviceAccount) -> Set<String> { Set(accounts[account]?.runs.map(\.app) ?? []) }

    /// The consent of `appId` is about to end: with its grant, or the user
    /// takes it back (`granted`). A question on the screen asks for nothing
    /// any more.
    public func ends(_ account: DeviceAccount, _ appId: String, granted: Bool) {
        for run in accounts[account]?.runs ?? [] where run.app == appId {
            if granted { run.takenBack() } else { run.granted(nil) }
        }
    }

    /// It ended, and with it the servers and the key that let others in.
    public func withdrawn(_ account: DeviceAccount, _ appId: String) {
        let its = self.account(account)
        for run in its.runs where run.app == appId { run.stop() }
        its.narrow(appId, to: nil)
        // No key outlives a consent: where this fails, the next question
        // comes after it.
        try? its.servers.keys.forget(appId)
    }

    /// The App as the instance describes it now.
    public func described(_ account: DeviceAccount, _ app: AppDescription) {
        guard let access = DeviceHttp.access(app) else { return }
        let its = self.account(account)
        for run in its.runs where run.app == app.appId { run.granted(access) }
        its.narrow(app.appId, to: access)
    }

    /// The session on `origin` ends: what a sign-out moves away is not
    /// written again.
    public func end(_ origin: String) {
        for (account, its) in accounts where account.origin == origin {
            its.servers.keys.end()
            for run in its.runs { run.end() }
            accounts[account] = nil
        }
    }

    /// What the accounts of `origin` saved is gone, and with it what the disk
    /// refused to end.
    public func deleted(_ origin: String) {
        for (account, its) in owed where account.origin == origin {
            its.consents = [:]
            its.keys = []
        }
    }
}

/// What of an account's is over though the disk refused to end it: until this
/// app stops, or a write works.
@MainActor
final class DeviceHttpOwed {
    /// What the consents on disk count for at most; nil: for nothing.
    var consents: [String: DeviceHttp.Access?] = [:]
    /// The Apps whose key on disk is none.
    var keys: Set<String> = []
}

/// What the servers of one account share.
@MainActor
final class DeviceHttpAccount {
    let account: DeviceAccount
    let servers: DeviceHttpServers
    let store: NativeConsentStore
    /// A run belongs to its App's engine.
    struct Opened { weak var run: DeviceHttpRun? }
    fileprivate var opened: [Opened] = []
    var runs: [DeviceHttpRun] { opened.compactMap(\.run).filter { !$0.ended } }
    private let owed: DeviceHttpOwed

    init(_ account: DeviceAccount, store: NativeConsentStore, owed: DeviceHttpOwed, servers: DeviceHttpServers) {
        self.account = account
        self.store = store
        self.owed = owed
        self.servers = servers
    }

    /// Whether the user allows the App a server for those `access` lets in.
    func allows(_ app: String, _ access: DeviceHttp.Access) -> Bool {
        if let most = owed.consents[app] {
            guard let most, access <= most else { return false }
        }
        return store.isConsented(appId: app, capability: DeviceHttp.capability, scope: access.consent)
    }

    /// Ends what the user allowed beyond `most`, or all of it. Where the
    /// disk refuses it is over all the same, until this app stops: what is
    /// owed is less than `most` then, and is what gets written.
    func narrow(_ app: String, to most: DeviceHttp.Access?) {
        var most = most
        if let owed = owed.consents[app] {
            if let less = owed, let wished = most { most = min(less, wished) } else { most = nil }
        }
        do {
            if let most {
                try store.narrow(appId: app, capability: DeviceHttp.capability, to: most.consent)
            } else {
                try store.revoke(appId: app, capability: DeviceHttp.capability)
            }
            owed.consents[app] = nil
        } catch is NativeConsentStore.Damaged {
            // It allows nothing, and the next yes starts it anew.
            owed.consents[app] = nil
        } catch {
            DeviceHttpServer.log.error("could not end a consent on the disk: \(error)")
            owed.consents[app] = .some(most)
        }
    }

    /// Before the user is asked: nothing of an earlier yes is left.
    func clear(_ app: String) throws {
        if let most = owed.consents[app] { narrow(app, to: most) }
        if owed.consents[app] != nil { throw DeviceHttpRun.notConsented }
        guard !allows(app, .link) else { return }
        do { try servers.keys.forget(app) } catch {
            throw PlatformError(code: "failed", message: "The key of before could not be deleted.")
        }
    }
}

/// One run of an App that may have a server: what the App asks of it
/// (`hatch.native.device-http.*`) and what it hears.
@MainActor
public final class DeviceHttpRun: NativeCapabilityHandler {
    /// A question to the user, and why a yes to it counts no more, if so.
    private final class Asked: @unchecked Sendable {
        let access: DeviceHttp.Access
        private let lock = NSLock()
        private var over: PlatformError?

        init(_ access: DeviceHttp.Access) { self.access = access }

        var why: PlatformError? { lock.withLock { over } }
        func end(_ why: PlatformError) { lock.withLock { over = over ?? why } }
    }

    /// Asks as `base` does. A yes that comes after the grant or the consent
    /// it adds to ended is none, though the grant returned.
    private struct Prompt: NativeConsentPrompt {
        weak var run: DeviceHttpRun?
        let base: NativeConsentPrompt

        func ask(
            appName: String, capability: String, scope: [String: [String]], keep: @escaping @Sendable () -> Void
        ) async -> NativeConsentAnswer {
            guard capability == DeviceHttp.capability else {
                return await base.ask(appName: appName, capability: capability, scope: scope, keep: keep)
            }
            let access: DeviceHttp.Access =
                scope["access"]?.contains(DeviceHttp.Access.open.rawValue) == true ? .open : .link
            guard let asked = await run?.asks(access) else { return .unanswered }
            let answer = await base.ask(appName: appName, capability: capability, scope: scope) {
                if asked.why == nil { keep() }
            }
            await run?.answered()
            return asked.why == nil ? answer : .unanswered
        }
    }

    static let notGranted = PlatformError(
        code: "permission_denied", message: "The App is no longer granted this server.")
    static let notConsented = PlatformError(
        code: "not_consented", message: "The user of this device did not allow the App a server.")
    private static let unseen = PlatformError(
        code: "not_in_front", message: "An App starts its server while the user looks at it.")
    private static let over = PlatformError(code: "unavailable", message: "The App's session ended.")

    let app: String
    let session: String
    private let name: String
    private weak var host: DeviceHttpHost?
    private let account: DeviceHttpAccount
    private let onScreen: () -> Bool
    private let send: (String, [String: Any]) -> Void
    private var gate: NativeConsentGate?
    private var server: DeviceHttpServer?
    /// What its grant allows now.
    private var access: DeviceHttp.Access?
    /// The question asked last, and whether it is open.
    private var asked: Asked?
    private var isAsking = false
    /// The user saw the App in this run.
    private var wasShown = false
    fileprivate private(set) var ended = false
    private var watching: Task<Void, Never>?
    private var isReading = false
    /// How long until the next try, after one that failed.
    private var wait = 0.0
    /// For how long the instance was asked for the grant since it last said
    /// what it is.
    private var unread = 0.0
    /// When the last step of that time was over; nil while nothing counts it.
    private var counted: ContinuousClock.Instant?
    /// How often the app was found to have stood still.
    private var stops = 0
    /// It stood still, and the instance has not said since what the grant is.
    private var isUnsure = false
    /// What waits until it has.
    private var waiting: [() -> Void] = []

    fileprivate init(
        host: DeviceHttpHost, account: DeviceHttpAccount, app: AppDescription, access: DeviceHttp.Access,
        session: String, onScreen: @escaping () -> Bool, send: @escaping (String, [String: Any]) -> Void
    ) {
        self.host = host
        self.account = account
        self.app = app.appId
        name = app.name
        self.access = access
        self.session = session
        self.onScreen = onScreen
        self.send = send
    }

    /// The gate of this run, for all its capabilities: a no counts until it
    /// ends, and one question comes after another.
    public func gate(asking prompt: NativeConsentPrompt) -> NativeConsentGate {
        let gate = NativeConsentGate(store: account.store, prompt: Prompt(run: self, base: prompt))
        self.gate = gate
        return gate
    }

    /// Whether the question on the screen, if it is this run's, still asks
    /// for something.
    public var questionStands: Bool { !isAsking || asked?.why == nil }

    /// The App may be on screen now, or have left it.
    public func look() {
        if isOnScreen { wasShown = true }
        notice()
        server?.look()
    }

    /// The App ended, or reloads.
    public func end() {
        guard !ended else { return }
        ended = true
        asked?.end(Self.over)
        watching?.cancel()
        server?.end()
        account.opened.removeAll { $0.run == nil || $0.run === self }
    }

    // MARK: - What the App asks for

    public nonisolated var methods: Set<String> { ["start", "stop", "status", "renewLink", "respond"] }
    /// Each asks for itself: the access it needs is not all that is granted.
    public nonisolated var withoutConsent: Set<String> { methods }

    public nonisolated func call(_ method: String, _ args: [String: Any], scope: AppScope) async -> [String: Any] {
        // JSON values, carried across the actor hop as such.
        nonisolated(unsafe) let args = args
        nonisolated(unsafe) let answer = await answer(method, args)
        return answer
    }

    private func answer(_ method: String, _ args: [String: Any]) async -> [String: Any] {
        server?.heard()
        do {
            switch method {
            case "start": return Self.said(try await start(try DeviceHttp.wish(args)))
            case "stop":
                stop()
                return ["ok": true]
            case "status": return Self.said(server?.said ?? .init())
            case "renewLink": return Self.said(try renewLink())
            default:
                try respond(args)
                return ["ok": true]
            }
        } catch let error as PlatformError {
            return HostBridge.refuse(error.code, error.message)
        } catch let error as DeviceHttp.Invalid {
            return HostBridge.refuse("invalid_argument", error.message)
        } catch {
            return HostBridge.refuse("internal", String(describing: error))
        }
    }

    private static func said(_ state: DeviceHttp.State) -> [String: Any] {
        state.json.merging(["ok": true]) { $1 }
    }

    private func start(_ wish: DeviceHttp.Wish) async throws -> DeviceHttp.State {
        // One that may not have it hears so at once.
        try mayStart(wish)
        guard await isShown() else { throw ended ? Self.over : Self.unseen }
        try mayStart(wish)
        if !account.allows(app, wish.access) { try await ask(wish.access) }
        // For the next look the App would wait: the failure may be long over.
        if !isConfirmed, await isGranted() { confirmed() }
        // From here to the server's start nothing else runs: none begins by
        // a grant or a consent that is over.
        try mayStart(wish)
        guard account.allows(app, wish.access) else { throw Self.notConsented }
        guard isOnScreen else { throw Self.unseen }
        let server = server ?? DeviceHttpServer(app: app, servers: account.servers, outside: self)
        self.server = server
        server.set(confirmed: isConfirmed)
        defer { watch() }
        do {
            return try await server.start(wish)
        } catch is CancellationError {
            throw Self.over
        } catch is DeviceHttpServer.NoPort {
            throw PlatformError(code: "failed", message: "No port of this device is free.")
        } catch {
            DeviceHttpServer.log.error("could not start an App's server: \(error)")
            throw PlatformError(code: "failed", message: "The key of the server could not be saved.")
        }
    }

    private func mayStart(_ wish: DeviceHttp.Wish) throws {
        guard !ended else { throw Self.over }
        guard let access else { throw Self.notGranted }
        guard wish.access <= access else {
            throw PlatformError(
                code: "permission_denied",
                message: "This App may not open its server to everyone: it declares device-http without "
                    + "access: ['open'], or was not granted it.")
        }
    }

    private func ask(_ access: DeviceHttp.Access) async throws {
        try account.clear(app)
        guard let gate else { throw Self.unseen }
        switch await gate.decide(
            appId: app, appName: name, capability: DeviceHttp.capability, params: access.consent)
        {
        case .allowed: return
        case .refused: throw Self.notConsented
        case .notInFront:
            throw asked?.why
                ?? PlatformError(
                    code: "not_in_front",
                    message: "The user has to be asked first, and the App is not in front of them.")
        }
    }

    /// Whether the user looks at the App: waits for one that was just
    /// opened, which starts its server before the UI shows it.
    private func isShown() async -> Bool {
        let until = ContinuousClock.now + .seconds(host?.patience.shown ?? 0)
        while true {
            if ended { return false }
            if isOnScreen {
                wasShown = true
                return true
            }
            if wasShown || ContinuousClock.now >= until { return false }
            try? await Task.sleep(nanoseconds: 50_000_000)
        }
    }

    private func renewLink() throws -> DeviceHttp.State {
        guard !ended else { throw Self.over }
        guard account.allows(app, .link) else { throw Self.notConsented }
        do {
            if let server { return try server.renew() }
            // The next one has it.
            try account.servers.keys.renew(app)
            return .init()
        } catch {
            DeviceHttpServer.log.error("could not make a new key for an App's server: \(error)")
            throw PlatformError(code: "failed", message: "The new key could not be saved.")
        }
    }

    private func respond(_ args: [String: Any]) throws {
        guard let id = args["requestId"] as? String else {
            throw DeviceHttp.Invalid(message: "respond needs the requestId.")
        }
        let answer: DeviceHttp.Answer
        do { answer = try DeviceHttp.answer(args) } catch {
            server?.refuse(id)
            throw error
        }
        guard server?.respond(id, answer) == true else {
            throw PlatformError(code: "not_found", message: "No request \(id) waits for an answer.")
        }
    }

    // MARK: - What the device tells it

    var isOpen: Bool { server?.isOpen == true }

    func stop() { server?.stop() }

    func networkChanged() {
        server?.networkChanged()
        // The instance may be in reach again.
        if wait > 0, needsGrant {
            wait = 0
            watch()
        }
    }

    /// The user took back what they allowed; the App may ask again.
    fileprivate func takenBack() { asked?.end(Self.notConsented) }

    /// Its grant allows `access` now.
    fileprivate func granted(_ access: DeviceHttp.Access?) {
        self.access = access
        if let asked, access.map({ asked.access > $0 }) ?? true { asked.end(Self.notGranted) }
        if let wish = server?.wish, access.map({ wish.access > $0 }) ?? true { stop() }
        // This may have been asked for before the app stood still.
        notice()
        if !isUnsure { confirmed() }
    }

    // MARK: - The question and the grant

    /// The instance said what its grant is.
    private func confirmed() {
        unread = 0
        wait = 0
        server?.set(confirmed: true)
        isUnsure = false
        let waiting = waiting
        self.waiting = []
        for go in waiting { go() }
    }

    /// Asks the instance for the grant once; whether it said what it is, in
    /// time and without the app standing still meanwhile.
    private func isGranted() async -> Bool {
        guard let host else { return false }
        notice()
        let before = stops
        let (account, app) = (account.account, app)
        let asking = Task { await host.shell.ask(account, app) }
        let limit = Task {
            try await Task.sleep(nanoseconds: UInt64(host.patience.answer * 1_000_000_000))
            asking.cancel()
        }
        defer { limit.cancel() }
        let said = await withTaskCancellationHandler { await asking.value } onCancel: { asking.cancel() }
        notice()
        return said && !ended && stops == before
    }

    /// The user is about to be asked; nil when that is over already.
    private func asks(_ access: DeviceHttp.Access) -> Asked? {
        guard !ended, let most = self.access, access <= most else { return nil }
        let asked = Asked(access)
        self.asked = asked
        isAsking = true
        watch()
        return asked
    }

    private func answered() { isAsking = false }

    /// Whether its grant is known to stand, or was not long ago.
    private var isConfirmed: Bool { unread < host?.patience.unconfirmed ?? 0 }

    /// Whether anything hangs on the grant.
    private var needsGrant: Bool { !ended && (isAsking || server?.wish != nil) }

    /// Asks the instance for the grant, now and again and again, while there
    /// is a server or a question. A request under way goes on: an App that
    /// starts its server over and over must not keep it from failing.
    private func watch() {
        count()
        if !isReading { watchAnew() }
    }

    private func watchAnew() {
        watching?.cancel()
        isReading = false
        watching = Task { [weak self] in
            while let next = await self?.readGrant() {
                try? await Task.sleep(nanoseconds: UInt64(next * 1_000_000_000))
            }
        }
    }

    /// Whether the app stood still for more than a moment: iOS suspends one
    /// that is not in front, and the device sleeps. Its steps came to a stop
    /// then, and the time did not. Nothing told it of a grant that ended
    /// meanwhile, so the instance is asked anew.
    private func notice() {
        guard let host, let counted else { return }
        let now = host.now()
        guard counted.duration(to: now) > .seconds(host.patience.step + host.patience.answer) else { return }
        self.counted = now
        stops += 1
        isUnsure = true
        wait = 0
        watchAnew()
    }

    /// Reads the grant once; how long until the next time, nil for never.
    private func readGrant() async -> Double? {
        guard !Task.isCancelled, needsGrant, let host else { return nil }
        isReading = true
        let began = ContinuousClock.now
        let known = await isGranted()
        // Another began since.
        guard !Task.isCancelled else { return nil }
        isReading = false
        guard !ended else { return nil }
        guard !known else {
            confirmed()
            let took = began.duration(to: .now) / .seconds(1)
            return max(host.patience.again - took, 0)
        }
        wait = min(wait == 0 ? host.patience.first : wait * 2, host.patience.again)
        return wait
    }

    /// Counts the time without an answer, whatever becomes of the requests,
    /// and has the server wait after too much of it. Every step counts in
    /// full, also one in which the server ended.
    private func count() {
        guard counted == nil, needsGrant, let host else { return }
        counted = host.now()
        Task { [weak self, step = host.patience.step] in
            repeat { try? await Task.sleep(nanoseconds: UInt64(step * 1_000_000_000)) } while self?.passed(step) == true
        }
    }

    private func passed(_ step: Double) -> Bool {
        notice()
        unread += step
        counted = needsGrant ? host?.now() : nil
        server?.set(confirmed: isConfirmed)
        return counted != nil
    }
}

extension DeviceHttpRun: DeviceHttpOutside {
    var isOnScreen: Bool { !ended && onScreen() }
    func whenSure(_ then: @escaping () -> Void) {
        notice()
        guard isUnsure else { return then() }
        waiting.append(then)
        watch()
    }
    func request(_ request: [String: Any]) { send(DeviceHttp.requestEvent, request) }
    func left(_ id: String) { send(DeviceHttp.leftEvent, ["requestId": id]) }
    func silent() {
        DeviceHttpServer.log.error("the App \(self.app, privacy: .public) does not run: its server ends")
        stop()
    }
    func changed(_ state: DeviceHttp.State) { send(DeviceHttp.changedEvent, state.json) }
    func listens(_ listens: Bool) {
        // Their connections are closed.
        if !listens { waiting = [] }
        host?.listens(account)
    }
}
