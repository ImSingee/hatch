import ActivityKit
import HatchGlance
import HatchGlanceStore
import HatchGlanceUI
import SwiftUI
import WidgetKit

/// Every App's Live Activities, started by the app or by an APNs push.
struct AppGlanceActivity: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: HatchGlanceAttributes.self) { context in
            let instance = Self.instance(context)
            LockScreen(context: context, instance: instance)
        } dynamicIsland: { context in
            // The island is black whatever the App's theme: the built-in
            // dark colors, which read on it.
            GlanceLiveActivity.dynamicIsland(
                context, themes: GlanceThemes(light: .builtIn(dark: true), dark: .builtIn(dark: true)),
                routeURL: Glances.route(Self.instance(context), context.attributes.appId))
        }
    }

    private static func instance(_ context: ActivityViewContext<HatchGlanceAttributes>) -> GlanceInstance? {
        Glances.store.owner(appId: context.attributes.appId, activityId: context.attributes.activityId)
    }

    private struct LockScreen: View {
        let context: ActivityViewContext<HatchGlanceAttributes>
        let instance: GlanceInstance?
        @Environment(\.colorScheme) private var colorScheme

        private var theme: GlanceUserTheme? { instance?.theme(of: context.attributes.appId) }

        var body: some View {
            GlanceLiveActivity.lockScreen(
                context, themes: theme?.themes ?? .builtIn,
                routeURL: Glances.route(instance, context.attributes.appId)
            )
            .activityBackgroundTint(Glances.surface(theme, dark: colorScheme == .dark))
            .opacity(context.isStale ? 0.6 : 1)
        }
    }
}
