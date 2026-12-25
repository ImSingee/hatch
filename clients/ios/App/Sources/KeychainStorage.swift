import Foundation
import HatchShellCore
import OSLog
import Security

/// The saved instances: their list in Application Support, each session's
/// token in the Keychain, on this device only.
final class KeychainStorage: InstanceStorage {
    private static let log = Logger(subsystem: "app.hatch.mobile", category: "keychain")
    /// `app.hatch.mobile.instance-session` in Release; a development build
    /// (`app.hatch.mobile.next.dev`) keeps its sessions apart.
    private static let service =
        "\(Bundle.main.bundleIdentifier ?? "app.hatch.mobile").instance-session"
    private let records: URL

    init(directory: URL) {
        records = directory.appendingPathComponent("instances.json")
    }

    /// Whether the list can be read: false when there is one and the device
    /// was not unlocked since it started.
    var isReadable: Bool {
        loadRecords() != nil || !FileManager.default.fileExists(atPath: records.path)
    }

    func loadRecords() -> Data? {
        try? Data(contentsOf: records)
    }

    @discardableResult
    func saveRecords(_ data: Data) -> Bool {
        try? FileManager.default.createDirectory(
            at: records.deletingLastPathComponent(), withIntermediateDirectories: true)
        return (try? data.write(to: records, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication]))
            != nil
    }

    private func query(_ origin: String) -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: Self.service,
            kSecAttrAccount as String: origin,
        ]
    }

    func token(for origin: String) -> String? {
        var query = query(origin)
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess, let data = item as? Data else {
            return nil
        }
        return String(data: data, encoding: .utf8)
    }

    func setToken(_ token: String?, for origin: String) {
        SecItemDelete(query(origin) as CFDictionary)
        guard let token else { return }
        var item = query(origin)
        item[kSecValueData as String] = Data(token.utf8)
        item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let status = SecItemAdd(item as CFDictionary, nil)
        // An app without a signature has no Keychain (-34018): the session is
        // then lost, and the user signs in again.
        if status != errSecSuccess { Self.log.error("cannot keep a session: OSStatus \(status, privacy: .public)") }
    }
}

/// The Keychain items another app under this identifier left: the Expo
/// app's (`ExpoSessions`).
struct SecurityKeychain: LegacyKeychain {
    struct Unreadable: Error, CustomStringConvertible {
        let status: OSStatus
        var description: String { "the Keychain answered \(status)" }
    }

    func items(service: String) throws -> [(account: String, value: Data)] {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecMatchLimit as String: kSecMatchLimitAll,
            kSecReturnAttributes as String: true,
            kSecReturnData as String: true,
        ]
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        if status == errSecItemNotFound { return [] }
        guard status == errSecSuccess, let found = result as? [[String: Any]] else { throw Unreadable(status: status) }
        return found.compactMap { item in
            // `expo-secure-store` writes the account as data.
            let account =
                (item[kSecAttrAccount as String] as? Data).map { String(decoding: $0, as: UTF8.self) }
                ?? item[kSecAttrAccount as String] as? String
            guard let account, let value = item[kSecValueData as String] as? Data else { return nil }
            return (account, value)
        }
    }

    func delete(service: String, account: String) {
        for written in [Data(account.utf8) as Any, account as Any] {
            SecItemDelete(
                [
                    kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
                    kSecAttrAccount as String: written,
                ] as CFDictionary)
        }
    }

    func deleteAll(service: String) {
        SecItemDelete([kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service] as CFDictionary)
    }
}
