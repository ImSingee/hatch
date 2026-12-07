#if canImport(SwiftUI)
    import Foundation
    import HatchGlance
    import SwiftUI
    #if canImport(WidgetKit)
        import WidgetKit
    #endif

    /// A Live Activity's state drawn for one presentation: `lock` on the lock
    /// screen and in the banner, `expanded` or else `lock` in the island held
    /// open, and the compact and minimal families or nothing. Buttons report
    /// the activity as their source.
    public struct GlanceLiveActivityView: View {
        let state: GlanceDocument
        let attributes: HatchGlanceAttributes
        let presentation: GlanceActivityPresentation
        let themes: GlanceThemes
        let routeURL: (String) -> URL?

        public init(
            state: GlanceDocument, attributes: HatchGlanceAttributes, presentation: GlanceActivityPresentation,
            themes: GlanceThemes = .builtIn, routeURL: @escaping (String) -> URL? = { _ in nil }
        ) {
            self.state = state
            self.attributes = attributes
            self.presentation = presentation
            self.themes = themes
            self.routeURL = routeURL
        }

        public var body: some View {
            if let drawn = state.activityLayout(for: presentation) {
                GlanceView(
                    document: state, family: drawn.family, appId: attributes.appId,
                    source: .activity(id: attributes.activityId), themes: themes, routeURL: routeURL)
            }
        }
    }

    #if os(iOS) && canImport(ActivityKit) && canImport(WidgetKit)
        import ActivityKit

        /// The pieces of a widget extension's
        /// `ActivityConfiguration(for: HatchGlanceAttributes.self)`:
        ///
        /// ```swift
        /// ActivityConfiguration(for: HatchGlanceAttributes.self) { context in
        ///     GlanceLiveActivity.lockScreen(context, themes: themes, routeURL: url)
        /// } dynamicIsland: { context in
        ///     GlanceLiveActivity.dynamicIsland(context, themes: themes, routeURL: url)
        /// }
        /// ```
        public enum GlanceLiveActivity {
            @MainActor
            public static func lockScreen(
                _ context: ActivityViewContext<HatchGlanceAttributes>, themes: GlanceThemes = .builtIn,
                routeURL: @escaping (String) -> URL? = { _ in nil }
            ) -> some View {
                GlanceLiveActivityView(
                    state: context.state, attributes: context.attributes, presentation: .lockScreen, themes: themes,
                    routeURL: routeURL)
            }

            /// The expanded layout spans the island's bottom region (the full
            /// width below the camera); the compact and minimal layouts fill
            /// their slots.
            @MainActor
            public static func dynamicIsland(
                _ context: ActivityViewContext<HatchGlanceAttributes>, themes: GlanceThemes = .builtIn,
                routeURL: @escaping (String) -> URL? = { _ in nil }
            ) -> DynamicIsland {
                func view(_ presentation: GlanceActivityPresentation) -> GlanceLiveActivityView {
                    GlanceLiveActivityView(
                        state: context.state, attributes: context.attributes, presentation: presentation,
                        themes: themes, routeURL: routeURL)
                }
                return DynamicIsland {
                    DynamicIslandExpandedRegion(.bottom) { view(.expanded) }
                } compactLeading: {
                    view(.compactLeading)
                } compactTrailing: {
                    view(.compactTrailing)
                } minimal: {
                    view(.minimal)
                }
                .widgetURL(context.state.route.flatMap(routeURL))
            }
        }
    #endif
#endif
