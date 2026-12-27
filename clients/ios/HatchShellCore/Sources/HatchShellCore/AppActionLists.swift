import Foundation
import HatchAppCore

/// An App on an instance, as the system keeps it in a saved shortcut:
/// `<instance origin>#<App id>`.
public struct ShortcutAppID: Hashable, Sendable {
    public let origin: String
    public let appId: String

    public init(origin: String, appId: String) {
        self.origin = origin
        self.appId = appId
    }

    public var string: String { "\(origin)#\(appId)" }

    public init?(string: String) {
        let parts = string.split(separator: "#", omittingEmptySubsequences: false).map(String.init)
        guard parts.count == 2, !parts[0].isEmpty, AppScope.isAppId(parts[1]) else { return nil }
        self.init(origin: parts[0], appId: parts[1])
    }

    /// The instance as the app names it: host and port.
    public var host: String { origin.components(separatedBy: "://").last ?? origin }
}

/// An action of an App: `<instance origin>#<App id>#<action name>`.
public struct ShortcutActionID: Hashable, Sendable {
    public let app: ShortcutAppID
    public let name: String

    public init(app: ShortcutAppID, name: String) {
        self.app = app
        self.name = name
    }

    public var string: String { "\(app.string)#\(name)" }

    public init?(string: String) {
        guard let end = string.lastIndex(of: "#"), let app = ShortcutAppID(string: String(string[..<end])) else {
            return nil
        }
        let name = String(string[string.index(after: end)...])
        guard !name.isEmpty else { return nil }
        self.init(app: app, name: name)
    }
}

/// An App or an action as the Shortcuts app shows it.
public struct ShortcutItem<ID: Hashable & Sendable>: Equatable, Sendable {
    public let id: ID
    public let title: String
    /// Nil where the title says all.
    public let subtitle: String?
    /// The App's icon, a PNG on this device.
    public let icon: URL?
}

/// What an account's Apps offer the Shortcuts app, as its instance said
/// last. Kept with what its Apps save, so it goes with the account.
struct AppActionList: Codable, Equatable {
    struct App: Codable, Equatable {
        var id: String
        var slug: String
        var name: String
        var iconPath: String?
    }

    /// The Apps that open.
    var apps: [App] = []
    /// Those that offer actions.
    var offers: [AppActions] = []
    /// When the user opened an App on this device last.
    var opened: [String: Date] = [:]
    /// The icons on the device: the path each was read from, by App.
    var icons: [String: String] = [:]
}

/// The lists of every account, put together: what the user picks from, on
/// all instances at once.
struct ShortcutChoices {
    /// How many Apps are offered before the user searches: the system keeps
    /// about 1000 phrases, one for each choice.
    static let suggested = 50

    struct Account {
        let origin: String
        let list: AppActionList
        let icon: (_ appId: String) -> URL?
    }

    let accounts: [Account]
    /// The app made for one App: its name says which.
    let onlyApp: Bool

    // MARK: - Apps

    /// The Apps opened last on this device, then the others by name.
    func apps(matching text: String? = nil) -> [ShortcutItem<ShortcutAppID>] {
        ranked { $0.list.apps.map { ($0.id, $0.name) } }.map(item)
            .filter { app in text.map { Self.matches($0, [app.title]) } ?? true }
    }

    /// The App of `id`; one that is on no list by its host.
    func app(_ id: ShortcutAppID) -> ShortcutItem<ShortcutAppID> { item(id) }

    private func item(_ id: ShortcutAppID) -> ShortcutItem<ShortcutAppID> {
        guard let name = name(id) else { return ShortcutItem(id: id, title: id.host, subtitle: nil, icon: nil) }
        return ShortcutItem(id: id, title: name, subtitle: detail(id, name).joined(separator: " · "), icon: icon(id))
    }

    // MARK: - Actions

    /// Those of the Apps opened last, then of the others; each App's in its
    /// own order.
    func actions(matching text: String? = nil) -> [ShortcutItem<ShortcutActionID>] {
        let apps = ranked { $0.list.offers.map { ($0.appId, $0.name) } }
        return (text == nil ? Array(apps.prefix(Self.suggested)) : apps).flatMap { app in
            (offer(app)?.actions ?? []).map { item(ShortcutActionID(app: app, name: $0.name)) }
                .filter { action in text.map { Self.matches($0, [action.title, action.subtitle ?? ""]) } ?? true }
        }
    }

    /// The action of `id`. One that is on no list is still what a saved
    /// shortcut holds: its run says what is wrong with it.
    func action(_ id: ShortcutActionID) -> ShortcutItem<ShortcutActionID> { item(id) }

    func declared(_ id: ShortcutActionID) -> AppAction? {
        offer(id.app)?.actions.first { $0.name == id.name }
    }

    private func item(_ id: ShortcutActionID) -> ShortcutItem<ShortcutActionID> {
        let subtitle: String?
        if onlyApp {
            subtitle = nil
        } else if let name = name(id.app) {
            // The instance is said only where the App's name does not do.
            subtitle = ([name] + detail(id.app, name)).joined(separator: " · ")
        } else {
            subtitle = id.app.host
        }
        return ShortcutItem(id: id, title: declared(id)?.title ?? id.name, subtitle: subtitle, icon: icon(id.app))
    }

    // MARK: -

    private func list(_ id: ShortcutAppID) -> AppActionList? { accounts.first { $0.origin == id.origin }?.list }
    private func offer(_ id: ShortcutAppID) -> AppActions? { list(id)?.offers.first { $0.appId == id.appId } }
    private func icon(_ id: ShortcutAppID) -> URL? { accounts.first { $0.origin == id.origin }?.icon(id.appId) }

    func name(_ id: ShortcutAppID) -> String? {
        offer(id)?.name ?? list(id)?.apps.first { $0.id == id.appId }?.name
    }

    /// What tells the App from others of its name: its slug on the same
    /// instance, its host among several.
    private func detail(_ id: ShortcutAppID, _ name: String) -> [String] {
        var parts: [String] = []
        let same = { (list: AppActionList) in Self.names(list).filter { $0.value.name == name } }
        if let own = list(id).map(same), own.count > 1, let slug = own[id.appId]?.slug { parts.append(slug) }
        if accounts.contains(where: { $0.origin != id.origin && !same($0.list).isEmpty }) { parts.append(id.host) }
        return parts
    }

    private static func names(_ list: AppActionList) -> [String: (name: String, slug: String)] {
        var all = Dictionary(list.apps.map { ($0.id, ($0.name, $0.slug)) }) { $1 }
        for offer in list.offers { all[offer.appId] = (offer.name, offer.slug) }
        return all
    }

    private func ranked(_ apps: (Account) -> [(id: String, name: String)]) -> [ShortcutAppID] {
        accounts.flatMap { account in
            apps(account).map {
                (
                    id: ShortcutAppID(origin: account.origin, appId: $0.id), name: $0.name,
                    opened: account.list.opened[$0.id] ?? .distantPast
                )
            }
        }.sorted {
            if $0.opened != $1.opened { return $0.opened > $1.opened }
            let names = $0.name.localizedStandardCompare($1.name)
            return names == .orderedSame ? $0.id.string < $1.id.string : names == .orderedAscending
        }.map(\.id)
    }

    /// Every word of `text` is in one of `texts`: "garden water" finds
    /// Garden's "Log water".
    private static func matches(_ text: String, _ texts: [String]) -> Bool {
        text.split(whereSeparator: \.isWhitespace).allSatisfy { word in
            texts.contains { $0.localizedStandardContains(word) }
        }
    }
}
