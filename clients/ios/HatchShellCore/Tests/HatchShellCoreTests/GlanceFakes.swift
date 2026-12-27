import Foundation
@testable import HatchAppCore
import HatchGlance

@testable import HatchGlanceStore
@testable import HatchShellCore

func glanceDocument(_ text: String, route: String? = nil) -> GlanceDocument {
    var object: [String: Any] = ["v": 1, "layouts": ["small": ["type": "text", "text": text] as [String: Any]]]
    object["route"] = route
    return try! JSONDecoder().decode(GlanceDocument.self, from: JSONSerialization.data(withJSONObject: object))
}

/// The shared Keychain group, in memory.
final class MemoryGlanceStore: GlanceStore, @unchecked Sendable {
    private let lock = NSLock()
    private var kept: [String: GlanceInstance] = [:]
    private var documents: [GlanceWidgetID: GlanceStoredWidget] = [:]
    private var unchosen: GlanceWidgetID?
    /// Plays a build signed without the group.
    var usable = true

    func isUsable() -> Bool { usable }
    func instances() -> [GlanceInstance] { lock.withLock { kept.values.sorted { $0.origin < $1.origin } } }
    func instanceOrigins() -> [String] { lock.withLock { kept.keys.sorted() } }
    func instance(_ origin: String) -> GlanceInstance? { lock.withLock { kept[origin] } }
    func setInstance(_ instance: GlanceInstance) throws { lock.withLock { kept[instance.origin] = instance } }
    func removeInstance(_ origin: String) {
        lock.withLock {
            kept[origin] = nil
            documents = documents.filter { $0.key.origin != origin }
            if unchosen?.origin == origin { unchosen = nil }
        }
    }
    func widget(_ id: GlanceWidgetID) -> GlanceStoredWidget? { lock.withLock { documents[id] } }
    func setWidget(_ widget: GlanceStoredWidget, for id: GlanceWidgetID) throws { lock.withLock { documents[id] = widget } }
    func removeWidget(_ id: GlanceWidgetID) { lock.withLock { documents[id] = nil } }
    func widgetIDs() -> [GlanceWidgetID] { lock.withLock { Array(documents.keys) } }
    func defaultWidget() -> GlanceWidgetID? { lock.withLock { unchosen } }
    func setDefaultWidget(_ id: GlanceWidgetID) throws { lock.withLock { unchosen = id } }
}

/// WidgetKit and ActivityKit, as far as the center sees them.
@MainActor
final class FakeGlanceDevice: GlanceDevice {
    var available: Set<String> = ["widget", "live-activity"]
    var shown: [GlanceShownActivity] = []
    var refusesStarts = false
    /// Holds an update until it is opened.
    var updating: Gate?
    var reloads = 0
    private(set) var ended: [(systemId: String, last: GlanceActivity?)] = []
    private(set) var updated: [String] = []
    private var made = 0

    func activities() -> [GlanceShownActivity] { shown }
    /// On the Lock Screen after their end, until ended at once.
    private(set) var lingering: [GlanceShownActivity] = []
    func endedActivities() -> [GlanceShownActivity] { lingering }
    func start(_ activity: GlanceActivity) throws {
        if refusesStarts { throw URLError(.cancelled) }
        made += 1
        show(activity, systemId: "local-\(made)")
    }
    /// As a push starts one: the app did not ask for it.
    func show(_ activity: GlanceActivity, systemId: String, listedFirst: Bool = false) {
        shown.insert(
            GlanceShownActivity(
                systemId: systemId, appId: activity.appId, activityId: activity.activityId,
                document: activity.document, staleAt: activity.staleAt, relevance: activity.relevance ?? 0),
            at: listedFirst ? 0 : shown.count)
    }
    func update(_ systemId: String, to activity: GlanceActivity) async {
        updated.append(systemId)
        try? await updating?.wait()
        guard let at = shown.firstIndex(where: { $0.systemId == systemId }) else { return }
        shown[at].document = activity.document
    }
    func end(_ systemId: String, with activity: GlanceActivity?) async {
        ended.append((systemId, activity))
        lingering.removeAll { $0.systemId == systemId }
        if activity != nil { lingering += shown.filter { $0.systemId == systemId } }
        shown.removeAll { $0.systemId == systemId }
    }
    func reloadWidgets() { reloads += 1 }
    /// Tokens iOS holds and told nobody of.
    var pushToStartToken: String?
    var updateTokens: [String: String] = [:]
    func updateToken(_ systemId: String) -> String? { updateTokens[systemId] }
}

/// One instance's Apps, with what a test changes on it.
final class FakeGlanceInstance: GlanceAccount, @unchecked Sendable {
    struct App {
        var grants: Set<String>
        var archived = false
        /// Its live version, and the glance capabilities that one declares.
        var version = 1
        var declares: Set<String> = ["widget", "live-activity"]
        var widgets: [String: GlanceStoredWidget] = [:]
        var activities: [GlanceActivity] = []
        var ended: [GlanceActivity] = []
        /// The theme its user gave it.
        var theme: GlanceUserTheme?
    }

    private let lock = NSLock()
    private var _apps: [String: App] = [:]
    private var _calls: [String] = []
    /// Refuses every call with this Connect code.
    var refusal: String?
    /// What answers every describe in the instance's place.
    var describeFailure: Error?
    /// Refuses to describe these Apps: no answer for them.
    var silent: Set<String> = []
    /// `RegisterDevice` was not called yet.
    var unknownDevice = false
    /// `ListNativeGrants` does not answer.
    var declaresFails = false
    /// Holds the answer of `apps`, or of `describe`, until the test
    /// opens it.
    var gate: Gate?
    var describing: Gate?
    /// The ended activities do not come.
    var endedFails = false
    /// Holds the answer of `widgets`.
    var listing: Gate?

    var apps: [String: App] {
        get { lock.withLock { _apps } }
        set { lock.withLock { _apps = newValue } }
    }
    var calls: [String] { lock.withLock { _calls } }
    var tokens: [String] { calls.filter { $0.hasPrefix("token") } }

    private func called(_ call: String) throws {
        lock.withLock { _calls.append(call) }
        if let refusal { throw PlatformError(code: refusal, message: "") }
    }
    func listed() async throws -> [GlanceListedApp] {
        try called("list")
        let listed = apps.filter { !$0.value.archived }
            .map { GlanceListedApp(id: $0.key, slug: "slug-\($0.key)", version: $0.value.version) }.sorted { $0.id < $1.id }
        try await gate?.wait()
        return listed
    }
    func declared(_ appId: String) async throws -> Set<String> {
        try called("declared \(appId)")
        if declaresFails { throw URLError(.timedOut) }
        return apps[appId]?.declares ?? []
    }
    func describe(_ appId: String) async throws -> AppDescription {
        try called("describe \(appId)")
        let app = apps[appId]
        try await describing?.wait()
        if let describeFailure { throw describeFailure }
        if silent.contains(appId) { throw URLError(.timedOut) }
        guard let app else { throw PlatformError(code: "not_found", message: "") }
        return AppDescription(
            appId: appId, slug: "slug-\(appId)", name: "Name \(appId)", runtime: "native", packageBuild: 1,
            deploymentId: "d1", rpcMethods: [:], hasData: false, archived: app.archived,
            nativeGrants: NativeGrants(grants: app.grants.sorted().map { NativeGrant(capability: $0) }))
    }
    func widgets(_ appId: String) async throws -> [String: GlanceStoredWidget] {
        try called("widgets \(appId)")
        let widgets = apps[appId]?.widgets ?? [:]
        try await listing?.wait()
        return widgets
    }
    func activities(_ appId: String) async throws -> [GlanceActivity] {
        try called("activities \(appId)")
        return apps[appId]?.activities ?? []
    }
    func endedActivities(_ appId: String, _ ids: Set<String>) async throws -> [GlanceActivity] {
        try called("ended \(appId)")
        if endedFails { throw URLError(.timedOut) }
        return apps[appId]?.ended.filter { ids.contains($0.activityId) } ?? []
    }
    /// No theme of an App reads.
    var themesFail = false
    var userTheme: GlanceUserTheme?
    func theme() async throws -> GlanceUserTheme? { userTheme }
    func themedApps() async throws -> Set<String> { Set(apps.filter { $0.value.theme != nil }.keys) }
    func theme(of appId: String) async throws -> GlanceUserTheme? {
        try called("theme \(appId)")
        if themesFail { throw URLError(.timedOut) }
        return apps[appId]?.theme
    }
    func registerPushToStart(_ token: String) async throws {
        try called("token start \(token)")
        if unknownDevice { throw PlatformError(code: "failed_precondition", message: "") }
    }
    func registerActivity(_ activityId: String, token: String) async throws {
        try called("token \(activityId) \(token)")
        if unknownDevice { throw PlatformError(code: "failed_precondition", message: "") }
    }
}

@MainActor
final class FakeGlanceSessions: GlanceSessions {
    /// Origin to token; an empty token plays one that cannot be read now.
    var signedIn: [String: String] = [:]
    var instances: [String: FakeGlanceInstance] = [:]
    var refused: [String] = []

    var glanceOrigins: [String] { signedIn.keys.sorted() }
    func glanceToken(_ origin: String) -> String? { signedIn[origin].flatMap { $0.isEmpty ? nil : $0 } }
    func glanceAccount(_ origin: String, token: String) -> GlanceAccount? { instances[origin] }
    func glanceUnauthorized(_ origin: String, token: String) { refused.append(origin) }
}
