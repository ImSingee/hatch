#if canImport(SwiftUI) && canImport(AppIntents)
    import AppIntents
    import Foundation
    import HatchGlance
    #if canImport(os)
        import os
    #endif
    #if os(iOS) && canImport(ActivityKit)
        import ActivityKit
    #endif

    /// A glance button's tap: runs the App's `actionId` on the device without
    /// opening it. On iOS it is a `LiveActivityIntent`, so iOS runs it in the
    /// app's process (launching the app in the background when needed), from
    /// a widget as from a Live Activity; `perform()` hands the tap to
    /// `GlanceActionCenter.handler` and waits for it.
    ///
    /// Both the app and its widget extension compile this type in (by linking
    /// `HatchGlanceUI`) and list `HatchGlanceAppIntents` in their own
    /// `AppIntentsPackage`. The type name and parameters are what iOS stores
    /// for a button: keep them.
    public struct GlanceActionIntent: AppIntent {
        public static let title: LocalizedStringResource = "Run a glance action"
        public static let description = IntentDescription("Runs an App's action from its widget or Live Activity.")
        /// Only buttons run it; Shortcuts and Spotlight do not offer it.
        public static let isDiscoverable = false
        /// A tap runs App code with the signed-in user's credentials, so a
        /// button on the lock screen of a locked device asks to unlock first.
        public static let authenticationPolicy: IntentAuthenticationPolicy = .requiresAuthentication

        @Parameter(title: "App")
        public var appId: String
        @Parameter(title: "Action")
        public var actionId: String
        /// `widget` or `activity`.
        @Parameter(title: "Source kind")
        public var sourceKind: String
        /// The widget id or the platform's activity id.
        @Parameter(title: "Source id")
        public var sourceId: String
        /// The origin of the Hatch instance the App is on, where the button
        /// knows it: a widget does (the user chose it), a Live Activity
        /// started by a push does not.
        @Parameter(title: "Instance")
        public var instance: String?

        public init() {}

        public init(appId: String, actionId: String, source: GlanceTapSource, instance: String? = nil) {
            self.appId = appId
            self.actionId = actionId
            sourceKind = source.kind
            sourceId = source.id
            self.instance = instance
        }

        public func perform() async throws -> some IntentResult {
            guard let source = GlanceTapSource(kind: sourceKind, id: sourceId) else {
                GlanceActionCenter.log("Ignored a glance action with source kind \(sourceKind).")
                return .result()
            }
            await GlanceActionCenter.run(appId: appId, actionId: actionId, source: source, instance: instance)
            return .result()
        }
    }

    /// Where the host app receives glance taps. The app sets `handler` at
    /// launch, before any intent can run (a background launch for a tap
    /// included); the handler starts the App's headless engine and returns
    /// when the App has answered or timed out (`GlanceActionDispatcher` in
    /// `HatchAppCore`). Without a handler a tap is logged and dropped.
    public enum GlanceActionCenter {
        public typealias Handler = @Sendable (_ appId: String, _ actionId: String, _ source: GlanceTapSource, _ instance: String?)
            async -> Void

        private static let box = HandlerBox()

        public static var handler: Handler? {
            get { box.value }
            set { box.value = newValue }
        }

        static func run(appId: String, actionId: String, source: GlanceTapSource, instance: String?) async {
            guard let handler else {
                log("No handler for the glance action \(actionId) of App \(appId); set GlanceActionCenter.handler at launch.")
                return
            }
            await handler(appId, actionId, source, instance)
        }

        static func log(_ message: String) {
            #if canImport(os)
                Logger(subsystem: "dev.hatch.glance", category: "action").error("\(message, privacy: .public)")
            #else
                print(message)
            #endif
        }

        private final class HandlerBox: @unchecked Sendable {
            private let lock = NSLock()
            private var handler: Handler?
            var value: Handler? {
                get { lock.withLock { handler } }
                set { lock.withLock { handler = newValue } }
            }
        }
    }

    /// The App Intents this package declares, for the host app's and the
    /// widget extension's own `AppIntentsPackage`:
    ///
    /// ```swift
    /// struct HostAppIntents: AppIntentsPackage {
    ///     static var includedPackages: [any AppIntentsPackage.Type] { [HatchGlanceAppIntents.self] }
    /// }
    /// ```
    public struct HatchGlanceAppIntents: AppIntentsPackage {}

    #if os(iOS) && canImport(ActivityKit)
        @available(iOS 17.0, *)
        extension GlanceActionIntent: LiveActivityIntent {}

        /// One attributes type serves every App's Live Activities; its state
        /// is the glance document.
        extension HatchGlanceAttributes: ActivityAttributes {
            public typealias ContentState = GlanceDocument
        }
    #endif
#endif
