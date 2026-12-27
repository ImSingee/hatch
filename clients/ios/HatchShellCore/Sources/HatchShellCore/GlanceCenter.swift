import Foundation
import HatchAppCore
import HatchGlance
import HatchGlanceStore

/// A Live Activity this device shows.
public struct GlanceShownActivity: Equatable, Sendable {
    /// ActivityKit's own id: two may show the same platform activity.
    public var systemId: String
    public var appId: String
    public var activityId: String
    public var document: GlanceDocument
    public var staleAt: Date?
    public var relevance: Double

    public init(
        systemId: String, appId: String, activityId: String, document: GlanceDocument, staleAt: Date? = nil,
        relevance: Double = 0
    ) {
        self.systemId = systemId
        self.appId = appId
        self.activityId = activityId
        self.document = document
        self.staleAt = staleAt
        self.relevance = relevance
    }
}

/// The device's side of widgets and Live Activities, which the app
/// implements with WidgetKit and ActivityKit.
@MainActor
public protocol GlanceDevice: AnyObject {
    /// The capabilities this system can show now: neither before iOS 17, no
    /// `live-activity` while the user has them off for the app.
    var available: Set<String> { get }
    /// The activities on screen, oldest first; not those that ended.
    func activities() -> [GlanceShownActivity]
    /// Those that ended and iOS still shows on the Lock Screen: up to four
    /// hours, or until their dismissal date.
    func endedActivities() -> [GlanceShownActivity]
    /// Throws when iOS refuses: the app is not in front, too many are
    /// shown, or the user has them off.
    func start(_ activity: GlanceActivity) throws
    func update(_ systemId: String, to activity: GlanceActivity) async
    /// Ends it with its last state and leaves it until its dismissal date,
    /// or without one (nil) takes it off the screen at once.
    func end(_ systemId: String, with activity: GlanceActivity?) async
    /// The device's push-to-start token, if iOS has one now.
    var pushToStartToken: String? { get }
    /// The token an activity's pushes go to, if iOS has one now.
    func updateToken(_ systemId: String) -> String?
    /// Has iOS draw the widgets again.
    func reloadWidgets()
}

/// What the center asks of the host.
@MainActor
public protocol GlanceSessions: AnyObject {
    /// The saved instances that are signed in, by the saved list alone: one
    /// whose session cannot be read now (before the first unlock) counts.
    var glanceOrigins: [String] { get }
    /// The instance's session, if it can be read.
    func glanceToken(_ origin: String) -> String?
    func glanceAccount(_ origin: String, token: String) -> GlanceAccount?
    /// The instance refused the session.
    func glanceUnauthorized(_ origin: String, token: String)
}

/// Keeps this device's widgets and Live Activities as the instances it is
/// signed in to have them (`docs/glance.md`, "The iOS client"): what the
/// widget extension reads (`GlanceStore`), the activities on screen, and the
/// tokens their pushes go to.
///
/// Only an App that holds `widget` or `live-activity` has any of it. What an
/// App or an instance has goes on an explicit event: the session ended, the
/// instance was removed, or the instance said the App no longer holds the
/// grant or is archived. An answer that did not come clears nothing.
@MainActor
public final class GlanceCenter {
    public static let widget = "widget"
    public static let liveActivity = "live-activity"
    /// Apps asked at once in a sync.
    static let parallel = 4
    /// How soon the app in front again reads its Apps again.
    static let interval: TimeInterval = 30

    private let store: GlanceStore
    private let device: GlanceDevice
    private weak var sessions: GlanceSessions?
    /// The one App an app of its own is made for; nil in Hatch, which has all.
    private let onlyApp: String?
    /// Told the slug of that App as the instance listed it, before a widget
    /// or a Live Activity links to it.
    private let slugListed: ((String) -> Void)?
    /// How long a change by an App's own call may wait for the next one
    /// before the App is read again.
    private let settle: TimeInterval
    /// Whether the store works, asked once: a build signed without the
    /// shared group shows nothing and offers nothing.
    private lazy var usable = store.isUsable()

    /// Raised when an instance's session ends: work begun before it writes
    /// nothing after.
    private var epochs: [String: Int] = [:]
    private var queues: [String: Task<Void, Never>] = [:]
    private var waitingSyncs: [String: Task<Bool, Never>] = [:]
    private var settling: [String: Task<Void, Never>] = [:]
    /// By instance and App: whether the version it last listed declares a
    /// glance capability, for as long as the app runs.
    private var declares: [String: [String: (version: Int, any: Bool)]] = [:]
    private var lastRead = Date.distantPast
    /// iOS refused to start an activity: only an app in front may.
    private var startRefused = false
    private var pushToStart: String?
    /// By ActivityKit's id: two that show the same activity have their own.
    private var activityTokens: [String: String] = [:]
    /// What each instance was last given, by activity id (`""` is the
    /// push-to-start token): sent again only when it changes or the device
    /// registered anew.
    private var sent: [String: [String: String]] = [:]

    public init(
        store: GlanceStore, device: GlanceDevice, sessions: GlanceSessions, onlyApp: String? = nil,
        slugListed: ((String) -> Void)? = nil, settle: TimeInterval = 1
    ) {
        self.store = store
        self.device = device
        self.sessions = sessions
        self.onlyApp = onlyApp
        self.slugListed = slugListed
        self.settle = settle
    }

    /// The capabilities an App may use here (`hatch.native.supports`).
    public var offered: Set<String> { usable ? device.available : [] }

    // MARK: - Sessions

    /// The app started: what is kept for an instance that is not signed in
    /// goes (the app was deleted and installed again, which keeps Keychain
    /// items, or stopped in a sign-out), then everything is read again.
    public func launch(now: Date = Date()) async {
        lastRead = now
        guard usable, let sessions else { return }
        let known = Set(sessions.glanceOrigins)
        let kept = Set(store.instanceOrigins()).union(store.widgetIDs().map(\.origin))
            .union([store.defaultWidget()?.origin].compactMap { $0 })
        for origin in kept where !known.contains(origin) { await clear(origin) }
        await syncAll()
    }

    /// The app is in front again: its Apps are read again, unless they just
    /// were and no activity waits for the app to be in front (a sign-in
    /// approved in Safari reads the instance behind it).
    public func foreground(now: Date = Date()) async {
        guard startRefused || now.timeIntervalSince(lastRead) >= Self.interval else { return }
        lastRead = now
        startRefused = false
        await syncAll()
    }

    /// The instance's session ended or is being replaced, or the instance
    /// was removed: its widgets, activities and shared data go at once,
    /// before anything is asked of the instance.
    public func clear(_ origin: String) async {
        epochs[origin, default: 0] += 1
        for key in settling.keys where key.hasPrefix("\(origin)|") { settling.removeValue(forKey: key)?.cancel() }
        sent[origin] = nil
        declares[origin] = nil
        guard usable else { return }
        // Whose an activity is, before the record of it goes.
        let apps = Set(store.instance(origin)?.apps.map(\.id) ?? [])
        let owned = device.activities().filter { owns(origin, $0) } + ended(of: apps)
        store.removeInstance(origin)
        device.reloadWidgets()
        for activity in owned {
            activityTokens[activity.systemId] = nil
            await device.end(activity.systemId, with: nil)
        }
    }

    /// Finished ones are recorded nowhere: those of an instance's Apps are
    /// its own, or a copy's, which loses little by it.
    private func ended(of apps: Set<String>) -> [GlanceShownActivity] {
        device.endedActivities().filter { apps.contains($0.appId) }
    }

    private func owns(_ origin: String, _ activity: GlanceShownActivity) -> Bool {
        store.owner(appId: activity.appId, activityId: activity.activityId)?.origin == origin
    }

    /// Runs `work` after the work under way for the instance.
    private func exclusive(_ origin: String, _ work: @escaping @MainActor () async -> Void) async {
        let previous = queues[origin]
        let task = Task { @MainActor in
            await previous?.value
            await work()
        }
        queues[origin] = task
        await task.value
        if queues[origin] == task { queues[origin] = nil }
    }

    private struct Session {
        let origin: String
        let account: GlanceAccount
        let token: String
        let epoch: Int
    }

    private func session(_ origin: String) -> Session? {
        guard usable, let sessions, let token = sessions.glanceToken(origin),
            let account = sessions.glanceAccount(origin, token: token)
        else { return nil }
        return Session(origin: origin, account: account, token: token, epoch: epochs[origin, default: 0])
    }

    /// Whether what was read with `session` may still be kept.
    private func current(_ session: Session) -> Bool {
        epochs[session.origin, default: 0] == session.epoch
            && sessions?.glanceToken(session.origin) == session.token
    }

    private func refused(_ error: Error, _ session: Session) {
        // A proxy that wants its own sign-in says nothing of the session.
        guard let refusal = error as? PlatformError, refusal.code == "unauthenticated", refusal.fromPlatform,
            current(session)
        else { return }
        sessions?.glanceUnauthorized(session.origin, token: session.token)
    }

    // MARK: - Reading the instances

    /// Reads every signed-in instance. An activity none of them claims ends,
    /// but only when all of them answered.
    public func syncAll() async {
        guard usable, let sessions else { return }
        let origins = sessions.glanceOrigins
        // One a push starts from here on may be newer than the answers.
        let before = Set(device.activities().map(\.systemId))
        let answered = await withTaskGroup(of: Bool.self) { group in
            for origin in origins { group.addTask { await self.sync(origin) } }
            var all = true
            for await one in group where !one { all = false }
            return all
        }
        guard answered, sessions.glanceOrigins == origins else { return }
        for shown in device.activities()
        where before.contains(shown.systemId)
            && !store.instances().contains(where: { $0.activities[shown.activityId] == shown.appId })
        {
            activityTokens[shown.systemId] = nil
            await device.end(shown.systemId, with: nil)
        }
    }

    /// Reads the instance's Apps again; whether it answered for all. A sync
    /// asked for while one waits is that one.
    @discardableResult
    public func sync(_ origin: String) async -> Bool {
        if let waiting = waitingSyncs[origin] { return await waiting.value }
        let task = Task { @MainActor () -> Bool in
            var answered = false
            await self.exclusive(origin) {
                self.waitingSyncs[origin] = nil
                answered = await self.read(origin)
            }
            return answered
        }
        waitingSyncs[origin] = task
        return await task.value
    }

    /// What one App has, as the instance answered.
    private struct Reading: Sendable {
        var app: GlanceApp
        var widgets: [String: GlanceStoredWidget]
        /// The documents kept when it was asked.
        var kept: [GlanceWidgetID: GlanceStoredWidget]
        var activities: [GlanceActivity]
        /// The activities on screen when it was asked: one that changed
        /// since got a push newer than the answer.
        var before: [GlanceShownActivity]
    }

    private enum Outcome: Sendable {
        case holds(Reading)
        /// No grant, archived, or deleted.
        case none
        case noAnswer(Error)
    }

    private func read(_ origin: String) async -> Bool {
        guard let session = session(origin) else { return false }
        let listed: [GlanceListedApp]
        do {
            listed = try await session.account.listed().filter { onlyApp == nil || $0.id == onlyApp }
        } catch {
            refused(error, session)
            return false
        }
        let theme = try? await session.account.theme()
        // Without an answer, each App keeps the theme it had.
        let themed = try? await session.account.themedApps()
        guard current(session) else { return false }
        if onlyApp != nil, let slug = listed.first?.slug { slugListed?(slug) }
        var outcomes: [String: Outcome] = [:]
        await withTaskGroup(of: (String, Outcome).self) { group in
            var waiting = listed[...]
            func next() {
                guard let app = waiting.popFirst() else { return }
                group.addTask {
                    (app.id, await self.declaresAny(app, session) ? await self.ask(app.id, session, themed: themed) : .none)
                }
            }
            for _ in 0..<Self.parallel { next() }
            for await (id, outcome) in group {
                outcomes[id] = outcome
                next()
            }
        }
        var answered = true
        for case .noAnswer(let error) in outcomes.values {
            answered = false
            refused(error, session)
        }
        guard current(session) else { return false }
        let old = store.instance(origin)
        // An App the instance no longer lists (archived, deleted) has none.
        for app in old?.apps ?? [] where outcomes[app.id] == nil { outcomes[app.id] = Outcome.none }
        await apply(outcomes, theme: theme ?? old?.theme, session)
        return answered && current(session)
    }

    /// Whether the App declares a glance capability, asked once per version.
    /// Its grants change without a new version, so one that does is asked
    /// for them each time. True when the instance does not say.
    private func declaresAny(_ app: GlanceListedApp, _ session: Session) async -> Bool {
        guard let version = app.version else { return true }
        if let known = declares[session.origin]?[app.id], known.version == version { return known.any }
        guard let declared = try? await session.account.declared(app.id) else { return true }
        if current(session) { declares[session.origin, default: [:]][app.id] = (version, !declared.isEmpty) }
        return !declared.isEmpty
    }

    /// Asks for one App: its grants, then what each one held has.
    /// `themed` are the Apps with a theme of their own, nil when the
    /// instance did not say.
    private func ask(_ appId: String, _ session: Session, themed: Set<String>?) async -> Outcome {
        let before = device.activities()
        var kept: [GlanceWidgetID: GlanceStoredWidget] = [:]
        for id in store.widgetIDs() where id.origin == session.origin && id.appId == appId {
            kept[id] = store.widget(id)
        }
        do {
            let app = try await session.account.describe(appId)
            guard app.appId == appId else { return .none }
            let holds = { (capability: String) in
                !app.archived && app.runtime == "native" && app.nativeGrants.holds(capability)
            }
            guard holds(Self.widget) || holds(Self.liveActivity) else { return .none }
            var reading = Reading(
                app: GlanceApp(id: appId, slug: app.slug, name: app.name), widgets: [:], kept: kept, activities: [],
                before: before)
            reading.app.theme = await theme(of: appId, session, themed: themed)
            if holds(Self.widget) {
                reading.widgets = try await session.account.widgets(appId)
                reading.app.widgets = reading.widgets.keys.sorted()
            }
            if holds(Self.liveActivity) {
                reading.app.liveActivities = true
                reading.activities = try await session.account.activities(appId)
            }
            return .holds(reading)
        } catch {
            // A proxy's 404 while the instance restarts says nothing.
            guard let refusal = error as? PlatformError, refusal.code == "not_found", refusal.fromPlatform
            else { return .noAnswer(error) }
            return .none
        }
    }

    /// The theme the user gave the App; the one kept for it when the
    /// instance does not say.
    private func theme(of appId: String, _ session: Session, themed: Set<String>?) async -> GlanceUserTheme? {
        let kept = store.instance(session.origin)?.apps.first { $0.id == appId }?.theme
        guard let themed else { return kept }
        guard themed.contains(appId) else { return nil }
        do { return try await session.account.theme(of: appId) } catch { return kept }
    }

    /// Keeps what was read, shows it, and clears what an App no longer has.
    private func apply(_ outcomes: [String: Outcome], theme: GlanceUserTheme?, _ session: Session) async {
        let origin = session.origin
        let old = store.instance(origin)
        var next = GlanceInstance(
            origin: origin, token: session.token, apps: old?.apps ?? [], theme: theme,
            activities: old?.activities ?? [:], holdsPushToStart: old?.holdsPushToStart ?? false)
        // Whose the activities on screen are, by what was known before.
        let owned = Dictionary(
            grouping: device.activities().filter { owns(origin, $0) } + ended(of: Set(old?.apps.map(\.id) ?? [])),
            by: \.appId)
        var changed = false
        var ending: [GlanceShownActivity] = []
        for (appId, outcome) in outcomes {
            switch outcome {
            case .noAnswer: continue
            case .none:
                next.apps.removeAll { $0.id == appId }
                next.activities = next.activities.filter { $0.value != appId }
                ending += owned[appId] ?? []
            case .holds(let reading):
                if let at = next.apps.firstIndex(where: { $0.id == appId }) {
                    next.apps[at] = reading.app
                } else {
                    next.apps.append(reading.app)
                }
                if !reading.app.liveActivities {
                    next.activities = next.activities.filter { $0.value != appId }
                    ending += owned[appId] ?? []
                }
                for (widgetId, widget) in reading.widgets {
                    let id = GlanceWidgetID(origin: origin, appId: appId, widgetId: widgetId)
                    let shown = store.widget(id)
                    if store.keep(widget, for: id, since: reading.kept[id]) != shown { changed = true }
                }
            }
        }
        next.apps.sort { $0.id < $1.id }
        if next != old {
            try? store.setInstance(next)
            changed = changed || next.apps != old?.apps || next.theme != old?.theme || next.token != old?.token
        }
        // After the list, by which the extension drops an older answer.
        for id in store.widgetIDs() where id.origin == origin && !next.lists(id) {
            changed = true
            store.removeWidget(id)
        }
        if changed { device.reloadWidgets() }

        for activity in ending {
            activityTokens[activity.systemId] = nil
            await device.end(activity.systemId, with: nil)
            await send(activity.activityId, "", session)
        }
        for case .holds(let reading) in outcomes.values where reading.app.liveActivities {
            guard current(session) else { return }
            await show(reading, session)
        }
        await sendTokens(session)
    }

    // MARK: - Live Activities

    /// Brings the App's activities on screen to what the instance listed.
    private func show(_ reading: Reading, _ session: Session) async {
        let appId = reading.app.id
        let origin = session.origin
        guard var instance = store.instance(origin) else { return }
        let listed = Dictionary(reading.activities.map { ($0.activityId, $0) }, uniquingKeysWith: { $1 })
        var missing: [GlanceShownActivity] = []
        var seen: Set<String> = []
        for shown in device.activities() where shown.appId == appId {
            guard let activity = listed[shown.activityId] else {
                // Another instance's, or not known yet, unless this one had it.
                if instance.activities[shown.activityId] == appId { missing.append(shown) }
                continue
            }
            guard stays(shown) else {
                // A push started what the app had started too, or the reverse.
                activityTokens[shown.systemId] = nil
                await device.end(shown.systemId, with: nil)
                guard current(session) else { return }
                continue
            }
            seen.insert(shown.activityId)
            instance.activities[shown.activityId] = appId
            let unchanged = reading.before.first { $0.systemId == shown.systemId } == shown
            if unchanged,
                shown.document != activity.document || shown.staleAt != activity.staleAt
                    || shown.relevance != activity.relevance ?? 0
            {
                await device.update(shown.systemId, to: activity)
                // A sign-out meanwhile ended what was shown: start no more.
                guard current(session) else { return }
            }
        }
        if offered.contains(Self.liveActivity) {
            // One listed before and not on screen was dismissed by the user.
            for activity in reading.activities
            where !seen.contains(activity.activityId) && instance.activities[activity.activityId] == nil {
                do {
                    try device.start(activity)
                    instance.activities[activity.activityId] = appId
                } catch {
                    // Asked again next time.
                    startRefused = true
                }
            }
        }
        var waiting: Set<String> = []
        if !missing.isEmpty {
            // They ended: with the last state and dismissal date the
            // instance has. No answer leaves them for the next read.
            let ids = Set(missing.map(\.activityId))
            if let ended = try? await session.account.endedActivities(appId, ids) {
                guard current(session) else { return }
                for shown in missing {
                    activityTokens[shown.systemId] = nil
                    await device.end(shown.systemId, with: ended.first { $0.activityId == shown.activityId })
                }
            } else {
                waiting = ids
            }
        }
        instance.activities = instance.activities.filter {
            $0.value != appId || listed[$0.key] != nil || waiting.contains($0.key)
        }
        // The record may have changed, or gone, while this waited.
        guard current(session), var now = store.instance(origin) else { return }
        now.activities = now.activities.filter { $0.value != appId }.merging(
            instance.activities.filter { $0.value == appId }) { $1 }
        if now != store.instance(origin) { try? store.setInstance(now) }
    }

    // MARK: - Tokens

    /// iOS gave the device a push-to-start token, or a new one.
    public func pushToStartChanged(_ token: String) async {
        pushToStart = token
        for origin in sessions?.glanceOrigins ?? [] {
            if let session = session(origin) { await sendTokens(session) }
        }
    }

    /// Whether this is the one that stays of those on screen for the same
    /// activity: the one whose token the instance has, else the first.
    private func stays(_ shown: GlanceShownActivity) -> Bool {
        let same = device.activities().filter { $0.activityId == shown.activityId && $0.appId == shown.appId }
        return (same.first { activityTokens[$0.systemId] != nil } ?? same.first)?.systemId == shown.systemId
    }

    /// iOS shows an activity it did not before, one a push started too. A
    /// start push may come up to an hour after the app started the activity
    /// itself: one of two that show the same ends.
    public func activityAppeared(_ activityId: String, appId: String) async {
        let same = device.activities().filter { $0.activityId == activityId && $0.appId == appId }
        for copy in same.filter({ !stays($0) }) {
            activityTokens[copy.systemId] = nil
            await device.end(copy.systemId, with: nil)
        }
    }

    /// An activity got its update token, or a new one. One started by a push
    /// is not known yet: the instances are read for whose it is.
    public func activityToken(_ systemId: String, _ activityId: String, appId: String, _ token: String) async {
        await activityAppeared(activityId, appId: appId)
        // Not of the copy that just ended.
        if device.activities().contains(where: { $0.systemId == systemId }) { activityTokens[systemId] = token }
        if !claimed(activityId, appId) { await syncAll() }
        for origin in sessions?.glanceOrigins ?? [] where store.instance(origin)?.activities[activityId] == appId {
            if let session = session(origin) { await sendTokens(session) }
        }
    }

    private func claimed(_ activityId: String, _ appId: String) -> Bool {
        store.instances().contains { $0.activities[activityId] == appId }
    }

    /// The device registered with the instance (`RegisterDevice`), which
    /// keeps glance tokens under that registration: they are sent again.
    public func deviceRegistered(_ origin: String) async {
        sent[origin] = nil
        if let session = session(origin) { await sendTokens(session) }
    }

    /// Gives the instance the tokens it needs and has not: the push-to-start
    /// token while an App there holds `live-activity`, and those of its
    /// activities. A device it does not know (notifications are off) is
    /// refused, and asked again once it registered.
    private func sendTokens(_ session: Session) async {
        guard current(session), let instance = store.instance(session.origin) else { return }
        let wanted = instance.apps.contains { $0.liveActivities } && offered.contains(Self.liveActivity)
        if wanted {
            // iOS may tell nothing of a token it has since before the app
            // was launched, so it is asked too.
            if let token = pushToStart ?? device.pushToStartToken, await send("", token, session) {
                remember(true, session)
            }
        } else if instance.holdsPushToStart {
            if await send("", "", session) { remember(false, session) }
        }
        for shown in device.activities() where instance.activities[shown.activityId] != nil {
            guard stays(shown),
                let token = activityTokens[shown.systemId] ?? device.updateToken(shown.systemId)
            else { continue }
            await send(shown.activityId, token, session)
        }
    }

    /// Kept across launches, so a token is taken back even when the App
    /// lost its grant while the app was not running.
    private func remember(_ holds: Bool, _ session: Session) {
        guard current(session), var instance = store.instance(session.origin), instance.holdsPushToStart != holds
        else { return }
        instance.holdsPushToStart = holds
        try? store.setInstance(instance)
    }

    /// `activityId` is empty for the push-to-start token; an empty token
    /// forgets the one kept. Whether the instance has it now.
    @discardableResult
    private func send(_ activityId: String, _ token: String, _ session: Session) async -> Bool {
        guard current(session) else { return false }
        if sent[session.origin]?[activityId] == token { return true }
        if (try? await activityId.isEmpty
            ? session.account.registerPushToStart(token)
            : session.account.registerActivity(activityId, token: token)) != nil,
            current(session)
        {
            sent[session.origin, default: [:]][activityId] = token
            return true
        }
        return false
    }

    // MARK: - An App at work

    /// The App called its backend, which may have written a widget or
    /// changed an activity: the App is read again once it is done for now.
    public func appActed(_ origin: String, _ appId: String) {
        guard usable else { return }
        let key = "\(origin)|\(appId)"
        settling[key]?.cancel()
        settling[key] = Task { [weak self, settle] in
            try? await Task.sleep(nanoseconds: UInt64(settle * 1_000_000_000))
            guard !Task.isCancelled else { return }
            self?.settling[key] = nil
            await self?.syncApp(origin, appId)
        }
    }

    /// Reads one App again, for a grant it lost too.
    public func syncApp(_ origin: String, _ appId: String) async {
        await exclusive(origin) { [self] in
            guard let session = session(origin) else { return }
            // Its theme, and the user's, may have changed since the last sync.
            let theme = try? await session.account.theme()
            let themed = try? await session.account.themedApps()
            let outcome = await ask(appId, session, themed: themed)
            if case .noAnswer(let error) = outcome { return refused(error, session) }
            guard current(session) else { return }
            await apply([appId: outcome], theme: theme ?? store.instance(origin)?.theme, session)
        }
    }

    /// The instance a tap is for: the one its widget is on, or for a Live
    /// Activity, which does not say, the one instance that lists it. Nil
    /// when none or more than one does, for an instance that is signed out,
    /// for another App than the one this app is made for, and when its
    /// session is no longer the one the tap was made under: the tap then
    /// runs nothing.
    public func instance(for request: GlanceActionRequest) async -> String? {
        guard usable, onlyApp == nil || request.appId == onlyApp, let origins = sessions?.glanceOrigins else {
            return nil
        }
        if let named = request.instance { return origins.contains(named) ? named : nil }
        guard case .activity(let activityId) = request.source else { return nil }
        func listing() -> [String] {
            origins.filter { store.instance($0)?.activities[activityId] == request.appId }
        }
        let tokens = origins.map { sessions?.glanceToken($0) }
        if listing().isEmpty { await syncAll() }
        let found = listing()
        guard found.count == 1, let at = origins.firstIndex(of: found[0]),
            tokens[at] == sessions?.glanceToken(found[0])
        else { return nil }
        return found[0]
    }
}
