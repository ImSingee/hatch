import CryptoKit
import Foundation

/// The Keychain as the Expo app's items need it: every item of a service,
/// and removing them.
public protocol LegacyKeychain {
    /// The items of `service`: each one's account and value. Throws when
    /// the Keychain cannot be read (it is locked, say), so nothing is taken
    /// for gone that was only out of reach.
    func items(service: String) throws -> [(account: String, value: Data)]
    func delete(service: String, account: String)
    func deleteAll(service: String)
}

/// The sessions the Expo app (`mobile/`) left in the Keychain when this app
/// replaced it under the same identifier. The addresses of its instances are
/// carried over (`origins`), each signed out; the sessions are never adopted:
/// each is revoked on its instance and its item deleted, with the rest of
/// that app's items, so no live session stays behind on a server with
/// nothing on the device to end it.
///
/// The Expo app kept, with `expo-secure-store` in the app's own access group
/// (service `<name>:no-auth`, or `<name>` from older versions; the account
/// is the key):
/// - each instance's token in `app.hatch.mobile.credentials`, under
///   `hatch.mobile.token.v1.<sha256 of the origin>`;
/// - the origins it used last in `app` (`hatch.mobile.instances.v1`, a JSON
///   list) and the active one (`hatch.mobile.active.v1`, the origin as is);
/// - its navigation in `app.hatch.mobile.preferences` and its push records
///   in `app.hatch.mobile.push`.
/// Its push keys (`app.hatch.mobile.push-keys`) are in the group it shared
/// with its notification extension, which this app and its own extension
/// join too; they hold no session, and the app deletes those no record of
/// its own names once the sessions are retired.
public enum ExpoSessions {
    static let credentials = "app.hatch.mobile.credentials"
    static let tokenPrefix = "hatch.mobile.token.v1."
    static let lists = "app"
    static let recentKey = "hatch.mobile.instances.v1"
    static let activeKey = "hatch.mobile.active.v1"
    static let others = ["app.hatch.mobile.preferences", "app.hatch.mobile.push"]

    static func variants(_ service: String) -> [String] { ["\(service):no-auth", service, "\(service):auth"] }

    /// The instances the Expo app knew, the one it showed first, for this
    /// app's list. Throws when the Keychain cannot be read.
    public static func origins(keychain: LegacyKeychain) throws -> [String] {
        var origins: [String] = []
        for origin in try written(keychain).compactMap(InstanceOrigin.normalize) where !origins.contains(origin) {
            origins.append(origin)
        }
        return origins
    }

    /// The origins as the Expo app wrote them: the active one, then those it
    /// used last.
    private static func written(_ keychain: LegacyKeychain) throws -> [String] {
        var active: [String] = [], recent: [String] = []
        for service in variants(lists) {
            for item in try keychain.items(service: service) {
                if item.account == recentKey {
                    let value = try? JSONSerialization.jsonObject(with: item.value)
                    recent += (value as? [Any])?.compactMap { $0 as? String } ?? []
                } else if item.account == activeKey, let origin = String(data: item.value, encoding: .utf8) {
                    active.append(origin)
                }
            }
        }
        return active + recent
    }

    /// Revokes and deletes what the Expo app left. A token whose instance
    /// did not answer stays for a later launch, unless this is the `last`
    /// attempt; a token whose instance is unknown cannot be revoked and is
    /// deleted. Returns true once nothing is left to retry.
    public static func retire(keychain: LegacyKeychain, client: InstanceClient, last: Bool = false) async throws
        -> Bool
    {
        var byKey: [String: String] = [:]
        for origin in try written(keychain) {
            for written in [origin, InstanceOrigin.normalize(origin)].compactMap({ $0 }) {
                byKey[tokenPrefix + sha256(written)] = written
            }
        }
        var left = false
        for service in variants(credentials) {
            for item in try keychain.items(service: service) where item.account.hasPrefix(tokenPrefix) {
                if let origin = byKey[item.account], let token = String(data: item.value, encoding: .utf8),
                    SessionToken.isValid(token), URL(string: origin) != nil
                {
                    guard await client.revoke(origin, token: token) || last else {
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
