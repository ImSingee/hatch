import ActivityKit
import Foundation
import HatchGlance
import HatchShellCore
import WidgetKit

/// Widgets and Live Activities as iOS has them. Both need iOS 17, whose
/// widget extension runs taps in this app (`LiveActivityIntent`).
@MainActor
final class GlanceDeviceKit: GlanceDevice {
    private typealias Shown = Activity<HatchGlanceAttributes>

    /// The activities whose tokens are read already.
    private var watched: Set<String> = []

    var available: Set<String> {
        guard #available(iOS 17.0, *) else { return [] }
        return ActivityAuthorizationInfo().areActivitiesEnabled
            ? [GlanceCenter.widget, GlanceCenter.liveActivity] : [GlanceCenter.widget]
    }

    private var onScreen: [Shown] {
        Shown.activities.filter { $0.activityState != .ended && $0.activityState != .dismissed }
    }

    func activities() -> [GlanceShownActivity] { onScreen.map(Self.shown) }

    func endedActivities() -> [GlanceShownActivity] {
        Shown.activities.filter { $0.activityState == .ended }.map(Self.shown)
    }

    private static func shown(_ activity: Shown) -> GlanceShownActivity {
        GlanceShownActivity(
            systemId: activity.id, appId: activity.attributes.appId, activityId: activity.attributes.activityId,
            document: activity.content.state, staleAt: activity.content.staleDate,
            relevance: activity.content.relevanceScore)
    }

    private static func content(_ activity: GlanceActivity) -> ActivityContent<GlanceDocument> {
        ActivityContent(
            state: activity.document, staleDate: activity.staleAt, relevanceScore: activity.relevance ?? 0)
    }

    func start(_ activity: GlanceActivity) throws {
        let attributes = HatchGlanceAttributes(appId: activity.appId, activityId: activity.activityId)
        let content = Self.content(activity)
        do {
            _ = try Shown.request(attributes: attributes, content: content, pushType: .token)
        } catch ActivityAuthorizationError.missingProcessIdentifier, ActivityAuthorizationError.unentitled {
            // A build signed without push still shows it, and updates it
            // while it runs.
            _ = try Shown.request(attributes: attributes, content: content)
        }
    }

    func update(_ systemId: String, to activity: GlanceActivity) async {
        guard let shown = onScreen.first(where: { $0.id == systemId }) else { return }
        // Dated as its push is, so iOS neither drops this for an older push
        // nor puts it over a newer one that came meanwhile.
        if #available(iOS 17.2, *), let orderedAt = activity.orderedAt {
            await shown.update(Self.content(activity), timestamp: orderedAt)
        } else {
            await shown.update(Self.content(activity))
        }
    }

    func end(_ systemId: String, with activity: GlanceActivity?) async {
        // One that ended already too: at once takes it off the Lock Screen.
        guard let shown = Shown.activities.first(where: { $0.id == systemId }) else { return }
        guard let activity else { return await shown.end(nil, dismissalPolicy: .immediate) }
        let policy = activity.dismissAt.map { ActivityUIDismissalPolicy.after($0) } ?? .default
        if #available(iOS 17.2, *), let orderedAt = activity.orderedAt {
            await shown.end(Self.content(activity), dismissalPolicy: policy, timestamp: orderedAt)
        } else {
            await shown.end(Self.content(activity), dismissalPolicy: policy)
        }
    }

    var pushToStartToken: String? {
        guard #available(iOS 17.2, *) else { return nil }
        return Shown.pushToStartToken.map(Self.hex)
    }

    func updateToken(_ systemId: String) -> String? {
        onScreen.first { $0.id == systemId }?.pushToken.map(Self.hex)
    }

    func reloadWidgets() {
        WidgetCenter.shared.reloadAllTimelines()
    }

    /// Hears the device's push-to-start token, each activity on screen (its
    /// platform id, its App) and its update token (its own id, its platform
    /// id, its App, the token), now and when iOS changes one.
    func watch(
        pushToStart: @escaping @MainActor (String) async -> Void,
        appeared: @escaping @MainActor (String, String) async -> Void,
        activity: @escaping @MainActor (String, String, String, String) async -> Void
    ) {
        guard #available(iOS 17.0, *) else { return }
        if #available(iOS 17.2, *) {
            Task {
                for await token in Shown.pushToStartTokenUpdates { await pushToStart(Self.hex(token)) }
            }
        }
        for shown in onScreen { follow(shown, activity) }
        Task { [weak self] in
            for await shown in Shown.activityUpdates {
                self?.follow(shown, activity)
                await appeared(shown.attributes.activityId, shown.attributes.appId)
            }
        }
    }

    private func follow(_ shown: Shown, _ token: @escaping @MainActor (String, String, String, String) async -> Void) {
        guard watched.insert(shown.id).inserted else { return }
        Task { [weak self] in
            for await data in shown.pushTokenUpdates {
                await token(shown.id, shown.attributes.activityId, shown.attributes.appId, Self.hex(data))
            }
            self?.watched.remove(shown.id)
        }
    }

    private static func hex(_ data: Data) -> String { data.map { String(format: "%02x", $0) }.joined() }
}
