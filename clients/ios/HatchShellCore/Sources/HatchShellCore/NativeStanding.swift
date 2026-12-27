import Foundation
import HatchAppCore

/// Whose device data it is: a user of an instance.
public struct DeviceAccount: Hashable, Sendable {
    public let origin: String
    public let user: String

    public init(origin: String, user: String) {
        self.origin = origin
        self.user = user
    }
}

/// What the user of this device allows the Apps of the signed-in accounts
/// (`docs/app-native-runtime.md`, "Device consent"), and whether an App
/// still may have it: the end of its grant, or of the App, ends the consent
/// and what the App kept on the device by it. No push says so, so the
/// instance is asked (`check`).
@MainActor
public final class NativeStanding {
    /// What the app does for it.
    public struct Shell {
        /// The account's consents, in the directory of what its Apps save.
        let store: (DeviceAccount) -> NativeConsentStore
        let session: (_ origin: String) -> (token: String, user: HostUser)?
        let describe: (_ origin: String, _ token: String, _ appId: String) async throws -> AppDescription
        /// The Apps that keep something on the device by a consent.
        let holders: (DeviceAccount) async -> Set<String>
        /// The App may not use the capability any more: what it kept by it
        /// goes.
        let withdrawn: (DeviceAccount, _ appId: String, _ capability: String) async -> Void
        /// The App as the instance describes it now.
        let described: (DeviceAccount, AppDescription) async -> Void
        /// The instance refused the session's token.
        let refused: (_ origin: String, _ token: String) -> Void
        let failed: (Error) -> Void

        public init(
            store: @escaping (DeviceAccount) -> NativeConsentStore,
            session: @escaping (_ origin: String) -> (token: String, user: HostUser)?,
            describe: @escaping (_ origin: String, _ token: String, _ appId: String) async throws -> AppDescription,
            holders: @escaping (DeviceAccount) async -> Set<String>,
            withdrawn: @escaping (DeviceAccount, _ appId: String, _ capability: String) async -> Void,
            described: @escaping (DeviceAccount, AppDescription) async -> Void,
            refused: @escaping (_ origin: String, _ token: String) -> Void,
            failed: @escaping (Error) -> Void = { _ in }
        ) {
            self.store = store
            self.session = session
            self.describe = describe
            self.holders = holders
            self.withdrawn = withdrawn
            self.described = described
            self.refused = refused
            self.failed = failed
        }
    }

    private let shell: Shell
    /// Every sensitive capability this shell offers.
    private let capabilities: Set<String>
    /// The one App of an app made for it. What a build for another App left
    /// under the same bundle id is nobody's.
    private let onlyApp: String?

    public init(capabilities: Set<String>, onlyApp: String? = nil, shell: Shell) {
        self.capabilities = capabilities
        self.onlyApp = onlyApp
        self.shell = shell
    }

    /// What the account's user allows the Apps on this device now. Throws
    /// when that cannot be read: it is not nothing.
    public func consents(_ account: DeviceAccount) throws -> [NativeConsentEntry] {
        try shell.store(account).entries().filter { isHere($0.appId) }
    }

    private func isHere(_ appId: String) -> Bool { onlyApp == nil || appId == onlyApp }

    /// The user took the consent back, or it ended; false when that could
    /// not be written, so the App may still use it.
    @discardableResult
    public func withdraw(_ account: DeviceAccount, appId: String, capability: String) async -> Bool {
        var written = true
        do {
            try shell.store(account).revoke(appId: appId, capability: capability)
        } catch {
            // The App is asked for again only once this is written; what it
            // kept goes all the same.
            shell.failed(error)
            written = false
        }
        await shell.withdrawn(account, appId, capability)
        return written
    }

    /// Learned of the App, as it opened say.
    public func learned(_ account: DeviceAccount, _ app: AppDescription) async {
        let held: Set<String> =
            app.archived || app.runtime != "native" ? [] : Set(app.nativeGrants.grants.map(\.capability))
        for capability in capabilities.subtracting(held).sorted() {
            await withdraw(account, appId: app.appId, capability: capability)
        }
        await shell.described(account, app)
    }

    /// Asks the instance about every App with a consent or something kept by
    /// one. Only a definite answer takes anything away.
    public func check(_ origin: String) async {
        guard !capabilities.isEmpty, let (token, user) = shell.session(origin) else { return }
        let account = DeviceAccount(origin: origin, user: user.id)
        var apps = await shell.holders(account)
        do {
            apps.formUnion(try shell.store(account).entries().map(\.appId))
        } catch {
            shell.failed(error)
        }
        for appId in apps.sorted() where !isHere(appId) {
            for capability in capabilities.sorted() { await withdraw(account, appId: appId, capability: capability) }
        }
        for appId in apps.sorted() where isHere(appId) {
            // Signed out, or in as another, meanwhile.
            guard shell.session(origin)?.token == token else { return }
            let app: AppDescription?
            do {
                app = try await shell.describe(origin, token, appId)
            } catch let error as PlatformError {
                // Not a proxy's word.
                if error.fromPlatform, error.code == "unauthenticated" { return shell.refused(origin, token) }
                guard error.fromPlatform, error.code == "not_found" else {
                    shell.failed(error)
                    continue
                }
                app = nil
            } catch {
                // The instance does not answer: nor would it about the next.
                return shell.failed(error)
            }
            guard shell.session(origin)?.token == token else { return }
            guard let app else {
                for capability in capabilities.sorted() {
                    await withdraw(account, appId: appId, capability: capability)
                }
                continue
            }
            // A description of another App says nothing of this one.
            if app.appId == appId { await learned(account, app) }
        }
    }
}
