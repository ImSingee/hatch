import Foundation

/// Everything a runtime sets on an NSH view before it runs an App's package.
/// Built in one place, so every engine gets the same grant and limits.
public struct EngineSetup: Equatable {
    /// The JS heap of one engine, as on the web Desk.
    public static let heapMegabytes: UInt32 = 96
    /// The JS heap of one widget's engine: a Desk runs up to 12 of them.
    public static let widgetHeapMegabytes: UInt32 = 32

    public let heapMegabytes: UInt32
    /// The capabilities document for `grantCapabilities`: never nil.
    public let grant: String
    /// `host.params`: the platform (`@hatch/ui` takes its look), the route
    /// the App opens at, the package's build number and the theme its first
    /// frame draws in.
    public let params: [String: AnyHashable]
    /// Where the App keeps `Storage` (per instance, account and App: a glance
    /// tap's engine shares it with the App on screen) and NSH its caches.
    public let storageDirectory: URL
    public let cacheDirectory: URL

    /// `device` is for the App's own session (`HostCalls.deviceNames`).
    public init(
        platform: String, route: String, packageBuild: Int, appId: String, accountDirectory: URL,
        cacheRoot: URL, grants: NativeGrants = .none, widget: WidgetSurface? = nil, themeJSON: String? = nil,
        device: Bool = false
    ) {
        heapMegabytes = widget == nil ? Self.heapMegabytes : Self.widgetHeapMegabytes
        grant = HostCalls.grant(grants, widget: widget != nil, device: device)
        var params: [String: AnyHashable] = ["platform": platform, "route": route, "packageBuild": packageBuild]
        // An App that asks for it (`hatch.theme.get`) has drawn before it hears.
        if let theme = HostBridge.theme(themeJSON) { params["theme"] = theme }
        if let widget {
            params["surface"] = "widget:\(widget.widgetId)"
            params["units"] = ["w": widget.width, "h": widget.height] as [String: Int]
            // Engines that name one directory share its entries (NSH 0.11.0,
            // `SharedStorageTests` of clients/ios). Placements are apart by
            // the host contract: each keeps its own.
            storageDirectory = accountDirectory.appendingPathComponent(
                "widget-storage/\(appId)/\(widget.placementId)", isDirectory: true)
        } else {
            storageDirectory = accountDirectory.appendingPathComponent("storage/\(appId)", isDirectory: true)
        }
        self.params = params
        cacheDirectory = cacheRoot.appendingPathComponent("nsh", isDirectory: true)
    }
}

/// One of an App's Desk widgets, run by an engine of its own
/// (`host.params.surface` `widget:<id>`, `host.params.units`).
public struct WidgetSurface: Equatable {
    /// The widget's id in the App's manifest.
    public let widgetId: String
    /// The Desk placement: letters, digits, `_` and `-` only, as it names
    /// a directory.
    public let placementId: String
    /// Grid units: 1 to 12 columns, 1 to 100 rows.
    public let width: Int
    public let height: Int

    /// Nil for an id or placement that is not a plain name, or units off
    /// the grid.
    public init?(widgetId: String, placementId: String, width: Int, height: Int) {
        guard Self.isName(widgetId), Self.isName(placementId), (1...12).contains(width), (1...100).contains(height)
        else { return nil }
        self.widgetId = widgetId
        self.placementId = placementId
        self.width = width
        self.height = height
    }

    /// As long as the Desk sends (`desk.ts` keeps ids to 191), well within
    /// a file name.
    static func isName(_ value: String) -> Bool {
        (1...191).contains(value.utf8.count)
            && value.unicodeScalars.allSatisfy {
                ("A"..."Z").contains($0) || ("a"..."z").contains($0) || ("0"..."9").contains($0) || $0 == "_"
                    || $0 == "-"
            }
    }
}

/// A stable directory name for an instance origin (its URL may hold
/// characters a path cannot).
public enum InstanceKey {
    public static func of(_ origin: URL) -> String {
        // FNV-1a 64: stable across launches and platforms, unlike `hashValue`.
        var hash: UInt64 = 0xcbf2_9ce4_8422_2325
        for byte in origin.absoluteString.lowercased().utf8 {
            hash ^= UInt64(byte)
            hash = hash &* 0x100_0000_01b3
        }
        return String(hash, radix: 16)
    }
}
