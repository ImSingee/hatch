import Foundation

/// The host functions a Hatch native App may call, and the grant a shell
/// hands NSH for every App it runs.
///
/// The list is the platform's `NATIVE_HOST_CALLS`
/// (`src/server/apps/native/nsh-config.ts`); a repository test keeps them
/// equal. The grant is exactly these names, then the prefix
/// (`hatch.native.<id>.*`) of each native capability the App holds and what
/// NSH itself guards for it (`nshPermissions`), and nothing else: neither
/// network, nor NSH's own files, clipboard and URLs. An App's own session
/// also has the calls of `device` (`deviceNames`), which this app answers. It must always be set: without a grant NSH lets a package do whatever it declares.
public enum HostCalls {
    public static let names: [String] = [
        "hatch.rpc",
        "hatch.data.query",
        "hatch.data.mutate",
        "hatch.data.events",
        "hatch.theme.get",
        "hatch.nav.setTitle",
        "hatch.nav.setRoute",
        "hatch.nav.open",
        "hatch.native.supports",
    ]

    /// Files, links, the clipboard and sharing (`NATIVE_DEVICE_CALLS`): for an App's
    /// own session, and no widget and no engine without a window.
    public static let deviceNames: [String] = [
        "hatch.files.pick",
        "hatch.files.read",
        "hatch.files.upload",
        "hatch.files.save",
        "hatch.files.cancel",
        "hatch.files.release",
        "hatch.links.open",
        "hatch.clipboard.write",
        "hatch.share.open",
    ]

    /// What `hatch.native.supports` says of them.
    static let deviceFeatures = ["files", "links", "clipboard", "share"]

    /// What a widget engine posts to its host (`NATIVE_WIDGET_HOST_CALLS`
    /// in `src/app-native-config.ts`): granted to widget engines only.
    public static let widgetNames: [String] = [
        "hatch.widget.refreshable",
        "hatch.widget.refreshed",
    ]

    /// What NSH itself guards that a capability brings
    /// (`NATIVE_CAPABILITY_NSH_PERMISSIONS` in `src/app-native-config.ts`):
    /// the sound of the App's own clips.
    static let nshPermissions: [String: String] = [
        "media": "audio",
    ]

    /// The capabilities document NSH reads (`grantCapabilities`) for an App
    /// holding `grants`, with the widget calls when it runs a widget, and
    /// those of `device` for the App's own session.
    public static func grant(_ grants: NativeGrants = .none, widget: Bool = false, device: Bool = false) -> String {
        var document: [String: Any] = [
            "host": names + (widget ? widgetNames : []) + (device ? deviceNames : []) + grants.hostPatterns
        ]
        for (id, permission) in nshPermissions where grants.holds(id) { document[permission] = true }
        // Strings and `true` only: serializing them cannot fail.
        let data = try! JSONSerialization.data(
            withJSONObject: document, options: [.withoutEscapingSlashes, .sortedKeys])
        return String(decoding: data, as: UTF8.self)
    }
}

/// Events a shell sends to a running App (`host.on` in the App).
public enum HostEvents {
    public static let theme = "hatch.theme"
    public static let nav = "hatch.nav"
    public static let visibility = "hatch.visibility"
    /// How far an upload is (`{ transfer, sent, total }`).
    public static let filesProgress = "hatch.files.progress"
    public static let update = "hatch.update"
    /// A widget engine's card spans other grid units (`{ w, h }`).
    public static let widgetUnits = "hatch.widget.units"
    /// The user refreshed a widget (`{ requestId }`).
    public static let widgetRefresh = "hatch.widget.refresh"
}
