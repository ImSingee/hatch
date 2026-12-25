import Foundation
import Security

/// `GlanceStore` in the Keychain group the app shares with its extensions.
/// The group carries the team's prefix, so it works under any team that
/// signs the app without registering anything, unlike an App Group; and what
/// it holds includes a session. Items are readable from the first unlock
/// (Lock Screen widgets draw while the device is locked), on this device
/// only. They outlive an uninstall: the app removes at launch those of
/// instances it does not know (`GlanceCenter.launch`).
public struct KeychainGlanceStore: GlanceStore {
    static let instanceService = "app.hatch.mobile.glance-instances"
    static let widgetService = "app.hatch.mobile.glance-widgets"
    static let defaultService = "app.hatch.mobile.glance-default"
    static let probeService = "app.hatch.mobile.glance-probe"

    public struct Failure: Error, CustomStringConvertible {
        let status: OSStatus
        public var description: String { "The Keychain refused a widget's data (OSStatus \(status))." }
    }

    let group: String?

    /// `group` is the shared group as signed into the app and the extension;
    /// nil keeps the store unusable.
    public init(group: String?) {
        self.group = group
    }

    /// The group a target of this app names in its Info.plist.
    public static func sharedGroup(_ bundle: Bundle = .main) -> String? {
        guard let group = bundle.object(forInfoDictionaryKey: "HatchSharedKeychainGroup") as? String, !group.isEmpty,
            !group.contains("$(")
        else { return nil }
        return group
    }

    /// Writes and reads an item: a build signed without the group is
    /// refused (`errSecMissingEntitlement`).
    public func isUsable() -> Bool {
        guard group != nil else { return false }
        let mark = Data("1".utf8)
        return (try? set(mark, Self.probeService, "probe")) != nil && data(Self.probeService, "probe") == mark
    }

    private func query(_ service: String, _ account: String?) -> [String: Any] {
        var query: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service]
        if let account { query[kSecAttrAccount as String] = account }
        if let group { query[kSecAttrAccessGroup as String] = group }
        return query
    }

    private func data(_ service: String, _ account: String) -> Data? {
        guard group != nil else { return nil }
        var query = query(service, account)
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        query[kSecReturnData as String] = true
        var item: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess else { return nil }
        return item as? Data
    }

    private func set(_ data: Data, _ service: String, _ account: String) throws {
        guard group != nil else { throw Failure(status: errSecMissingEntitlement) }
        let query = query(service, account)
        let updated = SecItemUpdate(query as CFDictionary, [kSecValueData as String: data] as CFDictionary)
        if updated == errSecSuccess { return }
        guard updated == errSecItemNotFound else { throw Failure(status: updated) }
        var item = query
        item[kSecValueData as String] = data
        item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let status = SecItemAdd(item as CFDictionary, nil)
        guard status == errSecSuccess else { throw Failure(status: status) }
    }

    private func accounts(_ service: String) -> [String] {
        guard group != nil else { return [] }
        var query = query(service, nil)
        query[kSecMatchLimit as String] = kSecMatchLimitAll
        query[kSecReturnAttributes as String] = true
        var result: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess,
            let items = result as? [[String: Any]]
        else { return [] }
        return items.compactMap { $0[kSecAttrAccount as String] as? String }
    }

    private func remove(_ service: String, _ account: String) {
        guard group != nil else { return }
        SecItemDelete(query(service, account) as CFDictionary)
    }

    public func instances() -> [GlanceInstance] { accounts(Self.instanceService).sorted().compactMap(instance) }

    public func instance(_ origin: String) -> GlanceInstance? {
        data(Self.instanceService, origin).flatMap { try? JSONDecoder().decode(GlanceInstance.self, from: $0) }
    }

    public func setInstance(_ instance: GlanceInstance) throws {
        try set(try JSONEncoder().encode(instance), Self.instanceService, instance.origin)
    }

    public func removeInstance(_ origin: String) {
        remove(Self.instanceService, origin)
        for id in widgetIDs() where id.origin == origin { removeWidget(id) }
        if defaultWidget()?.origin == origin { remove(Self.defaultService, "widget") }
    }

    public func widget(_ id: GlanceWidgetID) -> GlanceStoredWidget? {
        data(Self.widgetService, id.string).flatMap { try? JSONDecoder().decode(GlanceStoredWidget.self, from: $0) }
    }

    public func setWidget(_ widget: GlanceStoredWidget, for id: GlanceWidgetID) throws {
        try set(try JSONEncoder().encode(widget), Self.widgetService, id.string)
    }

    public func removeWidget(_ id: GlanceWidgetID) { remove(Self.widgetService, id.string) }

    public func widgetIDs() -> [GlanceWidgetID] {
        accounts(Self.widgetService).compactMap(GlanceWidgetID.init(string:))
    }

    public func defaultWidget() -> GlanceWidgetID? {
        data(Self.defaultService, "widget").flatMap { GlanceWidgetID(string: String(decoding: $0, as: UTF8.self)) }
    }

    public func setDefaultWidget(_ id: GlanceWidgetID) throws {
        try set(Data(id.string.utf8), Self.defaultService, "widget")
    }

    /// Every instance an item is kept for, one that does not decode too.
    public func instanceOrigins() -> [String] { accounts(Self.instanceService) }
}
