import Foundation
import HatchAppCore

/// Why an action did not do what the user asked for, with what its words
/// name.
public struct AppActionError: Error, Equatable, Sendable {
    public let failure: AppActionFailure
    /// The App's name, where this device knows it.
    public let app: String?
    public let host: String

    public init(failure: AppActionFailure, app: String?, host: String) {
        self.failure = failure
        self.app = app
        self.host = host
    }
}

/// The actions the signed-in instances' Apps offer the Shortcuts app and Siri
/// (`docs/app-actions.md`), and the Apps they open: one list per account,
/// read again when the app starts, comes to the front or gets a session.
@MainActor
public final class AppActionCenter {
    /// What the app does for it.
    public struct Shell {
        /// The signed-in instances, in the order the app shows them.
        let origins: () -> [String]
        let session: (_ origin: String) -> (token: String, user: HostUser)?
        /// `InstanceHost.account(for:)`.
        let account: (_ origin: String) -> (user: HostUser, expired: Bool)?
        /// Where the account's Apps keep what they save.
        let directory: (DeviceAccount) -> URL
        let transport: HTTPTransport
        /// Runs an App; `limit` is the time it has left.
        let run: (AppRequest, _ origin: String, _ limit: TimeInterval) async -> AppRequestOutcome
        /// The instance refused `token`: ends the session, if that is so.
        let refused: (_ origin: String, _ token: String) async -> Void
        /// What the user picks from is another than before.
        let changed: () -> Void
        let failed: (Error) -> Void

        public init(
            origins: @escaping () -> [String], session: @escaping (_ origin: String) -> (token: String, user: HostUser)?,
            account: @escaping (_ origin: String) -> (user: HostUser, expired: Bool)?,
            directory: @escaping (DeviceAccount) -> URL, transport: HTTPTransport,
            run: @escaping (AppRequest, _ origin: String, _ limit: TimeInterval) async -> AppRequestOutcome,
            refused: @escaping (_ origin: String, _ token: String) async -> Void, changed: @escaping () -> Void,
            failed: @escaping (Error) -> Void = { _ in }
        ) {
            self.origins = origins
            self.session = session
            self.account = account
            self.directory = directory
            self.transport = transport
            self.run = run
            self.refused = refused
            self.changed = changed
            self.failed = failed
        }
    }

    /// The least time between two reads of all lists as the app comes to
    /// the front.
    static let interval: TimeInterval = 30
    /// The longest the user waits for the lists as they pick from them.
    public nonisolated static let patience: TimeInterval = 3
    static let file = "app-actions.json"
    static let icons = "app-icons"
    /// Icons are read for this many Apps, those opened last first.
    static let iconLimit = 60
    static let maxIcon = 512 * 1024

    private let shell: Shell
    /// The one App of an app made for it.
    private let onlyApp: String?
    private var lists: [DeviceAccount: AppActionList] = [:]
    /// The reads under way, by instance: a second one under the same session
    /// is that one.
    private var reading: [String: (token: String, task: Task<Void, Never>)] = [:]
    /// The icons under way, by instance, for the session that reads them.
    private var readingIcons: [String: (token: String, task: Task<Void, Never>)] = [:]
    /// The instances whose list was read since their icons were.
    private var iconsDue: Set<String> = []
    private var lastRead = Date.distantPast
    /// The last read of all lists.
    private var refreshing: Task<Void, Never>?

    public init(onlyApp: String? = nil, shell: Shell) {
        self.onlyApp = onlyApp
        self.shell = shell
    }

    // MARK: - What the user picks from

    /// The Apps opened last, or those whose name has `text`.
    public func apps(matching text: String? = nil) -> [ShortcutItem<ShortcutAppID>] {
        let apps = choices(shell.origins()).apps(matching: text)
        return text == nil ? Array(apps.prefix(ShortcutChoices.suggested)) : apps
    }

    public func actions(matching text: String? = nil) -> [ShortcutItem<ShortcutActionID>] {
        choices(shell.origins()).actions(matching: text)
    }

    /// One for each id, whatever became of it: a saved shortcut then runs,
    /// and says what is wrong.
    public func apps(_ ids: [ShortcutAppID]) -> [ShortcutItem<ShortcutAppID>] {
        let choices = choices(origins(ids))
        return ids.map(choices.app)
    }

    public func actions(_ ids: [ShortcutActionID]) -> [ShortcutItem<ShortcutActionID>] {
        let choices = choices(origins(ids.map(\.app)))
        return ids.map(choices.action)
    }

    /// What the action's `choice` may be.
    public func options(_ id: ShortcutActionID) -> [String] {
        choices(origins([id.app])).declared(id)?.inputs.first { $0.kind == .choice }?.options ?? []
    }

    /// The App's slug, for opening it on its instance. The instance says it,
    /// as another App may have the one it had; where it does not answer
    /// within `limit`, the kept one has to do, or the one the caller has
    /// `known`. Throws `AppActionError` when the App does not open.
    public func address(
        _ id: ShortcutAppID, known: String? = nil, within limit: TimeInterval = AppActionCenter.patience
    ) async throws -> String {
        guard let session = shell.session(id.origin), let client = client(id.origin, session.token) else {
            throw signedOut(id)
        }
        let account = DeviceAccount(origin: id.origin, user: session.user.id)
        let kept = list(account).apps.first { $0.id == id.appId }
        let apps: [AppActionList.App]
        do {
            // No address: a shortcut from another device.
            apps = try await within((kept?.slug ?? known) == nil ? Self.answerLimit : limit) { try await client.openableApps() }
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            guard let slug = kept?.slug ?? known, !Self.isRefused(error), isCurrent(session.token, on: id.origin) else {
                throw await refused(error, id, session.token)
            }
            return slug
        }
        guard isCurrent(session.token, on: id.origin) else { throw signedOut(id) }
        // The app of one App offers no others to open.
        if onlyApp == nil {
            var list = list(account)
            list.apps = apps
            keep(list, for: account)
        }
        guard let app = apps.first(where: { $0.id == id.appId }) else {
            throw error(.noApp, id, named: kept?.name)
        }
        return app.slug
    }

    /// Where Open on an alarm of the App goes, which had `slug` when it was
    /// set. Nil: the App opens no more. Where nobody is signed in, the shell
    /// says so and opens nothing, whatever the slug.
    public func address(ofAlarmOf id: ShortcutAppID, at slug: String) async -> String? {
        do {
            return try await address(id, known: slug)
        } catch {
            return (error as? AppActionError)?.failure == .noApp ? nil : slug
        }
    }

    private func isCurrent(_ token: String, on origin: String) -> Bool { shell.session(origin)?.token == token }

    /// The signed-in instances, and those `ids` name whose session ended:
    /// their lists are still here.
    private func origins(_ ids: [ShortcutAppID]) -> [String] {
        let signedIn = shell.origins()
        return signedIn + Set(ids.map(\.origin)).subtracting(signedIn).sorted()
    }

    private func choices(_ origins: [String]) -> ShortcutChoices {
        ShortcutChoices(
            accounts: origins.compactMap { origin in
                guard let account = account(origin) else { return nil }
                let list = list(account)
                let icons = iconDirectory(account)
                return .init(origin: origin, list: list) { appId in
                    list.icons[appId].map { _ in icons.appendingPathComponent("\(appId).png") }
                }
            }, onlyApp: onlyApp != nil)
    }

    // MARK: - The lists

    /// The user opened the App.
    public func opened(_ appId: String, on origin: String, now: Date = Date()) {
        guard onlyApp == nil, let account = account(origin) else { return }
        var list = list(account)
        list.opened[appId] = now
        keep(list, for: account)
    }

    /// Reads the lists the user is about to pick from, with their icons:
    /// what an App offers since a moment ago is among them. They pick from
    /// what is there when that takes longer than `limit`.
    public func renew(within limit: TimeInterval = AppActionCenter.patience) async {
        let (ended, end) = AsyncStream.makeStream(of: Void.self)
        Task {
            await refresh()
            for icons in readingIcons.values { await icons.task.value }
            end.finish()
        }
        let timer = Task {
            try? await Task.sleep(nanoseconds: UInt64(limit * 1_000_000_000))
            end.finish()
        }
        for await _ in ended {}
        timer.cancel()
    }

    /// Reads every signed-in instance, unless that was just done or is
    /// under way: that one is waited for.
    public func refresh(now: Date = Date()) async {
        guard now.timeIntervalSince(lastRead) >= Self.interval else { return await refreshing?.value ?? () }
        lastRead = now
        let task = Task {
            await withTaskGroup(of: Void.self) { group in
                for origin in shell.origins() { group.addTask { await self.read(origin) } }
            }
        }
        refreshing = task
        await task.value
    }

    /// A session on the instance starts. What was offered under the one before
    /// is offered again, also where nothing in the list changed since.
    public func started(_ origin: String) async {
        shell.changed()
        await read(origin)
    }

    /// Reads what the instance's Apps offer now. An instance that does not
    /// answer for all of them changes nothing.
    public func read(_ origin: String) async {
        guard let session = shell.session(origin) else { return }
        if let one = reading[origin], one.token == session.token { return await one.task.value }
        let task = Task { await read(origin, session) }
        reading[origin] = (session.token, task)
        await task.value
        if reading[origin]?.task == task { reading[origin] = nil }
    }

    private func read(_ origin: String, _ session: (token: String, user: HostUser)) async {
        guard let client = client(origin, session.token) else { return }
        let account = DeviceAccount(origin: origin, user: session.user.id)
        let current = { [self] in isCurrent(session.token, on: origin) }
        do {
            async let offered = client.appActions(onlyApp)
            let apps = onlyApp == nil ? try await client.openableApps() : []
            let offers = try await offered
            guard current() else { return }
            var list = list(account)
            list.apps = apps
            list.offers = offers.filter { onlyApp == nil || $0.appId == onlyApp }
            let known = Set(apps.map(\.id) + offers.map(\.appId))
            list.opened = list.opened.filter { known.contains($0.key) }
            keep(list, for: account)
        } catch {
            if current(), Self.isRefused(error) { await shell.refused(origin, session.token) }
            return
        }
        readIcons(account, session.token)
    }

    /// Reads the icons the list names. That can take minutes, so nothing that
    /// reads a list waits for it; icons under way are finished first.
    private func readIcons(_ account: DeviceAccount, _ token: String) {
        let origin = account.origin
        iconsDue.insert(origin)
        guard readingIcons[origin]?.token != token else { return }
        let current = { [self] in isCurrent(token, on: origin) }
        let task = Task {
            while current(), iconsDue.remove(origin) != nil { await readIcons(account, token, current: current) }
            if readingIcons[origin]?.token == token { readingIcons[origin] = nil }
        }
        readingIcons[origin] = (token, task)
    }

    private func readIcons(_ account: DeviceAccount, _ token: String, current: () -> Bool) async {
        let list = list(account)
        var paths = Dictionary(list.apps.map { ($0.id, $0.iconPath) }) { $1 }
        for offer in list.offers where paths[offer.appId] == nil { paths.updateValue(offer.iconPath, forKey: offer.appId) }
        // Those with actions first, then those opened last: the ones shown.
        let offered = Set(list.offers.map(\.appId))
        let wanted = paths.keys.sorted {
            let a = (offered.contains($0), list.opened[$0] ?? .distantPast)
            let b = (offered.contains($1), list.opened[$1] ?? .distantPast)
            return a.0 != b.0 ? a.0 : a.1 != b.1 ? a.1 > b.1 : $0 < $1
        }.prefix(Self.iconLimit)
        let directory = iconDirectory(account)
        for appId in list.icons.keys where !wanted.contains(appId) || paths[appId] == .some(nil) {
            try? FileManager.default.removeItem(at: directory.appendingPathComponent("\(appId).png"))
            setIcon(nil, appId, account)
        }
        for appId in wanted {
            guard let path = paths[appId] ?? nil, list.icons[appId] != path,
                let png = await icon(account.origin, token, path)
            else { continue }
            guard current() else { return }
            do {
                try AppStorage.writeForThisDevice(png, to: directory.appendingPathComponent("\(appId).png"))
                setIcon(path, appId, account)
            } catch { shell.failed(error) }
        }
    }

    private func setIcon(_ path: String?, _ appId: String, _ account: DeviceAccount) {
        var list = list(account)
        list.icons[appId] = path
        keep(list, for: account)
    }

    /// The App's icon at `path` on the instance, a PNG.
    private func icon(_ origin: String, _ token: String, _ path: String) async -> Data? {
        // A path, not another host's address.
        guard path.hasPrefix("/"), !path.hasPrefix("//"), let url = URL(string: "\(origin)\(path)&size=128") else {
            return nil
        }
        let request = HTTPRequest(
            method: "GET", url: url, headers: ["authorization": "Bearer \(token)"], timeout: 15, maxBody: Self.maxIcon)
        guard let answer = try? await shell.transport.send(request), answer.status == 200,
            answer.body.starts(with: [0x89, 0x50, 0x4E, 0x47])
        else { return nil }
        return answer.body
    }

    /// The instance's session ended for good: its lists, on the device with
    /// what the account's Apps saved, go with that.
    public func signedOut(_ origin: String) {
        lists = lists.filter { $0.key.origin != origin }
        reading[origin] = nil
        shell.changed()
    }

    private func account(_ origin: String) -> DeviceAccount? {
        shell.account(origin).map { DeviceAccount(origin: origin, user: $0.user.id) }
    }

    private func list(_ account: DeviceAccount) -> AppActionList {
        if let list = lists[account] { return list }
        let file = shell.directory(account).appendingPathComponent(Self.file)
        var list =
            (try? Data(contentsOf: file)).flatMap { try? JSONDecoder().decode(AppActionList.self, from: $0) }
            ?? AppActionList()
        // The app of another App may have been here before this one.
        if let onlyApp { list.offers.removeAll { $0.appId != onlyApp } }
        lists[account] = list
        return list
    }

    private func keep(_ list: AppActionList, for account: DeviceAccount) {
        guard list != self.list(account) else { return }
        lists[account] = list
        do {
            try AppStorage.writeForThisDevice(
                JSONEncoder().encode(list), to: shell.directory(account).appendingPathComponent(Self.file))
        } catch { shell.failed(error) }
        shell.changed()
    }

    private func iconDirectory(_ account: DeviceAccount) -> URL {
        shell.directory(account).appendingPathComponent(Self.icons, isDirectory: true)
    }

    private func client(_ origin: String, _ token: String) -> PlatformClient? {
        URL(string: origin).map { PlatformClient(origin: $0, credential: { token }, transport: shell.transport) }
    }

    /// A proxy that wants its own sign-in says nothing of the session.
    private static func isRefused(_ error: Error) -> Bool {
        guard let error = error as? PlatformError else { return false }
        return error.code == "unauthenticated" && error.fromPlatform
    }

    // MARK: - A run

    /// Runs the action with `fields` and what `ask` adds to them: the user's
    /// answer to the question of an input. Every question comes before the
    /// App starts. Its time counts from the last one. Throws
    /// `AppActionError`, or what `ask` threw.
    public func run(
        _ id: ShortcutActionID, fields: AppAction.Fields,
        ask: @MainActor (AppAction.Input, inout AppAction.Fields) async throws -> Void
    ) async throws -> (say: String?, value: String, unused: [AppAction.Input.Kind], action: AppAction) {
        let origin = id.app.origin
        guard onlyApp == nil || onlyApp == id.app.appId else { throw error(.gone, id.app) }
        guard let user = shell.session(origin)?.user.id else { throw signedOut(id.app) }
        var fields = fields
        while true {
            let began = ContinuousClock.now
            let left = {
                let spent = began.duration(to: .now).components
                return HeadlessRuns.timeout - Double(spent.seconds) - Double(spent.attoseconds) / 1e18
            }
            // Read again after the questions, too: what they were asked for
            // may have changed meanwhile, as may who is signed in.
            guard let session = shell.session(origin), session.user.id == user else { throw signedOut(id.app) }
            let offer = try await offer(id.app, session)
            // Who is signed in may have changed while it was read, too.
            guard isCurrent(session.token, on: origin) else { continue }
            guard let action = offer?.actions.first(where: { $0.name == id.name }) else {
                throw error(.gone, id.app, named: offer?.name)
            }
            let filled = action.fill(fields, now: AppAction.stamp(Date()))
            guard filled.ask.isEmpty else {
                for input in filled.ask { try await ask(input, &fields) }
                continue
            }
            let outcome = await shell.run(
                action.request(id.app.appId, on: origin, values: filled.values), origin, left())
            switch outcome {
            case .answered(let answer, let open):
                switch AppActionResult(answer, open: open) {
                case .done(let say, let value): return (say, value, filled.unused, action)
                case .failed(let failure): throw error(failure, id.app)
                }
            case .timedOut: throw error(.tooLong, id.app)
            case .refused(let cause): throw await refused(cause, id.app, session.token)
            case .failed:
                // The end of the session ends its runs.
                throw isCurrent(session.token, on: origin) ? error(.couldNot, id.app) : signedOut(id.app)
            }
        }
    }

    /// What the App offers now; nil when that is nothing.
    private func offer(_ app: ShortcutAppID, _ session: (token: String, user: HostUser)) async throws -> AppActions? {
        guard let client = client(app.origin, session.token) else { throw error(.unreachable, app) }
        let offers: [AppActions]
        do {
            offers = try await within(Self.answerLimit) { try await client.appActions(app.appId, timeout: Self.answerLimit) }
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            throw await refused(error, app, session.token)
        }
        let offer = offers.first { $0.appId == app.appId }
        // The user's choices follow at once.
        let account = DeviceAccount(origin: app.origin, user: session.user.id)
        if isCurrent(session.token, on: app.origin) {
            var list = list(account)
            let at = list.offers.firstIndex { $0.appId == app.appId }
            if let offer, let at {
                list.offers[at] = offer
            } else if let offer {
                list.offers.append(offer)
            } else if let at {
                // Its name stays, for the words of this run.
                let gone = list.offers.remove(at: at)
                if !list.apps.contains(where: { $0.id == gone.appId }) { names[app] = gone.name }
            }
            keep(list, for: account)
        }
        return offer
    }

    /// How long the instance has to say what an App offers.
    nonisolated static let answerLimit: TimeInterval = 10
    private var names: [ShortcutAppID: String] = [:]

    private func refused(_ cause: Error, _ app: ShortcutAppID, _ token: String) async -> AppActionError {
        let isRefused = Self.isRefused(cause)
        if isRefused { await shell.refused(app.origin, token) }
        // Also one that ended meanwhile, by a sign-out or another refusal.
        guard isCurrent(token, on: app.origin) else { return signedOut(app) }
        return error(isRefused ? .unreachable : Self.failure(cause), app)
    }

    static func failure(_ cause: Error) -> AppActionFailure {
        switch cause {
        case let cause as PlatformError:
            // A proxy's answer is no word on the App.
            guard cause.fromPlatform else { return .unreachable }
            return ["not_found", "permission_denied"].contains(cause.code) || cause.publicCode == "APP_ARCHIVED"
                ? .gone : .couldNot
        case let cause as AppOpenFailure:
            switch cause.code {
            case AppOpenFailure.notFound, AppOpenFailure.notDeployed, AppOpenFailure.unsupportedRuntime: return .gone
            default: return .couldNot
            }
        default: return .unreachable
        }
    }

    private func signedOut(_ app: ShortcutAppID) -> AppActionError {
        error(shell.account(app.origin)?.expired == true ? .expired : .signedOut, app)
    }

    private func error(_ failure: AppActionFailure, _ app: ShortcutAppID, named: String? = nil) -> AppActionError {
        AppActionError(
            failure: failure, app: named ?? choices(origins([app])).name(app) ?? names[app], host: app.host)
    }
}

extension PlatformClient {
    /// The Apps that open: they have a page and are not archived.
    func openableApps() async throws -> [AppActionList.App] {
        let answer = try await unary("hatch.platform.v1.AppService", "ListApps")
        return (answer["resources"] as? [[String: Any]] ?? []).compactMap { resource in
            let view = resource["view"] as? [String: Any]
            guard let id = resource["id"] as? String, AppScope.isAppId(id), let slug = resource["slug"] as? String,
                let name = resource["name"] as? String, view?["status"] as? String != "archived",
                (view?["capabilities"] as? [String] ?? []).contains("frontend")
            else { return nil }
            return AppActionList.App(id: id, slug: slug, name: name, iconPath: resource["iconPath"] as? String)
        }
    }
}
