import CryptoKit
import Foundation

/// The Keychain as the Expo app's items need it: every item of a service,
/// and removing them.
public protocol LegacyKeychain {
    /// The items of `service`: each one's account and value.
    func items(service: String) -> [(account: String, value: Data)]
    func delete(service: String, account: String)
    func deleteAll(service: String)
}

/// The sessions the Expo app (`mobile/`) left in the Keychain when this app
/// replaced it under the same identifier. They are never adopted: each
/// session is revoked on its instance and its item deleted, with the rest of
/// that app's items, so no live session stays behind on a server with
/// nothing on the device to end it.
///
/// The Expo app kept, with `expo-secure-store` (service `<name>:no-auth`,
/// or `<name>` from older versions; the account is the key):
/// - each instance's token in `app.hatch.mobile.credentials`, under
///   `hatch.mobile.token.v1.<sha256 of the origin>`;
/// - the origins it used last in `app` (`hatch.mobile.instances.v1`, a JSON
///   list) and the active one (`hatch.mobile.active.v1`);
/// - its navigation in `app.hatch.mobile.preferences` and its push records
///   in `app.hatch.mobile.push`.
public enum ExpoSessions {
    static let credentials = "app.hatch.mobile.credentials"
    static let tokenPrefix = "hatch.mobile.token.v1."
    static let lists = "app"
    static let recentKey = "hatch.mobile.instances.v1"
    static let activeKey = "hatch.mobile.active.v1"
    static let others = ["app.hatch.mobile.preferences", "app.hatch.mobile.push"]

    static func variants(_ service: String) -> [String] { ["\(service):no-auth", service, "\(service):auth"] }

    /// Revokes and deletes what the Expo app left. A token whose instance
    /// did not answer stays for the next launch; a token whose instance is
    /// unknown cannot be revoked and is deleted. Returns true once nothing is
    /// left to retry.
    public static func retire(keychain: LegacyKeychain, client: InstanceClient) async -> Bool {
        var origins: [String] = []
        for service in variants(lists) {
            for item in keychain.items(service: service) where item.account == recentKey || item.account == activeKey {
                let value = try? JSONSerialization.jsonObject(with: item.value, options: [.fragmentsAllowed])
                origins += (value as? [String]) ?? (value as? String).map { [$0] } ?? []
            }
        }
        var byKey: [String: String] = [:]
        for origin in origins {
            for written in [origin, InstanceOrigin.normalize(origin)].compactMap({ $0 }) {
                byKey[tokenPrefix + sha256(written)] = written
            }
        }
        var left = false
        for service in variants(credentials) {
            for item in keychain.items(service: service) where item.account.hasPrefix(tokenPrefix) {
                if let origin = byKey[item.account], let token = String(data: item.value, encoding: .utf8),
                    SessionToken.isValid(token), URL(string: origin) != nil
                {
                    guard await client.revoke(origin, token: token) else {
                        left = true
                        continue
                    }
                }
                keychain.delete(service: service, account: item.account)
            }
        }
        if left { return false }
        for service in variants(credentials) + others.flatMap(variants) { keychain.deleteAll(service: service) }
        for service in variants(lists) {
            keychain.delete(service: service, account: recentKey)
            keychain.delete(service: service, account: activeKey)
        }
        return true
    }

    static func sha256(_ text: String) -> String {
        SHA256.hash(data: Data(text.utf8)).map { String(format: "%02x", $0) }.joined()
    }
}
