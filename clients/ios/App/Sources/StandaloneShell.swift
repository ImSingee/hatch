import HatchShellCore
import UIKit

/// What this app does when it is made for one App (`hatch-app.json` in the
/// bundle, `docs/standalone-ios.md`): it hands what is not that App's to
/// Hatch, and its icon has quick actions, as a phone has no menu.
@MainActor
final class StandaloneShell {
    /// The Hatch of this configuration: a development build's has a scheme of
    /// its own.
    #if DEBUG
        private static let hatchScheme = "hatch-next-dev"
    #else
        private static let hatchScheme = "hatch"
    #endif

    /// The quick actions, by the command the platform UI gets.
    private enum Command: String, CaseIterable {
        case reload, settings
    }

    let links: StandaloneLinks
    var app: StandaloneApp { links.app }
    /// The name under the icon, which the build may give another one than
    /// the App has.
    let iconName = Bundle.main.object(forInfoDictionaryKey: "CFBundleDisplayName") as? String ?? ""
    /// The engine that listens now.
    private weak var engine: PlatformEngine?
    /// Settings, asked for before an engine listened.
    private var waiting: Command?

    /// Nil in Hatch itself.
    init?() {
        guard let app = StandaloneApp.bundled(in: .main) else { return nil }
        links = StandaloneLinks(app: app, defaults: .standard)
        links.leave = { link in Task { await Self.openInHatch(link) } }
    }

    /// In Hatch, or on the web when this device has no Hatch.
    private static func openInHatch(_ link: HatchLink) async {
        if let url = URL(string: HatchLinks.write(link, scheme: hatchScheme)), await UIApplication.shared.open(url) {
            return
        }
        guard let web = URL(string: (link.instance ?? "") + link.path) else { return }
        _ = await UIApplication.shared.open(web)
    }

    /// Whether the engine shows `open`. This app has no page for a
    /// notification, so one the user opened brings the App to the front.
    func takes(_ open: HostOpen, instance: String?) -> Bool {
        guard case .link(let path) = open else { return false }
        return links.takes(HatchLink(instance: instance, path: path))
    }

    // MARK: - The icon

    /// The quick actions, in the language the app shows now.
    func offerQuickActions() {
        UIApplication.shared.shortcutItems = Command.allCases.map { command in
            let (title, icon): (HostText, String) =
                switch command {
                case .reload: (.reload, "arrow.clockwise")
                case .settings: (.settings, "gearshape")
                }
            return UIApplicationShortcutItem(
                type: command.rawValue, localizedTitle: title.text(), localizedSubtitle: nil,
                icon: UIApplicationShortcutIcon(systemImageName: icon))
        }
    }

    /// Runs the quick action the user chose. One that started the app waits
    /// for the engine; a reload does not, as the App starts then anyway.
    @discardableResult
    func perform(_ item: UIApplicationShortcutItem) -> Bool {
        guard let command = Command(rawValue: item.type) else { return false }
        if let engine, engine.listening {
            send(command, to: engine)
        } else if command == .settings {
            waiting = command
        }
        return true
    }

    /// `engine` listens from now on.
    func listening(_ engine: PlatformEngine) {
        self.engine = engine
        if let waiting { send(waiting, to: engine) }
        waiting = nil
    }

    private func send(_ command: Command, to engine: PlatformEngine) {
        engine.send(HostContract.Event.command.rawValue, ["command": command.rawValue])
    }
}
