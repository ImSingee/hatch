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
        /// A consent is about to end: with the App's grant, or the user
        /// takes it back (`granted`).
        let ending: (DeviceAccount, _ appId: String, _ capability: String, _ granted: Bool) -> Void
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
            ending: @escaping (DeviceAccount, _ appId: String, _ capability: String, _ granted: Bool) -> Void = {
                _, _, _, _ in
            },
            withdrawn: @escaping (DeviceAccount, _ appId: String, _ capability: String) async -> Void,
            described: @escaping (DeviceAccount, AppDescription) async -> Void,
            refused: @escaping (_ origin: String, _ token: String) -> Void,
            failed: @escaping (Error) -> Void = { _ in }
        ) {
            self.store = store
            self.session = session
            self.describe = describe
            self.holders = holders
            self.ending = ending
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
        await end(account, appId, capability, granted: true)
    }

    @discardableResult
    private func end(_ account: DeviceAccount, _ appId: String, _ capability: String, granted: Bool) async -> Bool {
        // First: a yes to a question that is open now adds nothing back.
        shell.ending(account, appId, capability, granted)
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
            await end(account, app.appId, capability, granted: false)
        }
        await shell.described(account, app)
    }

    private enum Told {
        /// What became of the App was dealt with.
        case known
        /// Not of this App.
        case unknown
        /// Nor would the instance say of another: it does not answer, or the
        /// session is over.
        case nothing
    }

    /// Asks the instance about one App; whether it said what the App may do
    /// now.
    public func ask(_ account: DeviceAccount, _ appId: String) async -> Bool {
        guard let (token, user) = shell.session(account.origin), user.id == account.user else { return false }
        return await ask(account, appId, token) == .known
    }

    private func ask(_ account: DeviceAccount, _ appId: String, _ token: String) async -> Told {
        let origin = account.origin
        let app: AppDescription?
        do {
            app = try await shell.describe(origin, token, appId)
        } catch let error as PlatformError {
            // Not a proxy's word.
            if error.fromPlatform, error.code == "unauthenticated" {
                shell.refused(origin, token)
                return .nothing
            }
            guard error.fromPlatform, error.code == "not_found" else {
                shell.failed(error)
                return .unknown
            }
            app = nil
        } catch {
            shell.failed(error)
            return .nothing
        }
        // Signed out, or in as another, meanwhile.
        guard shell.session(origin)?.token == token else { return .nothing }
        guard let app else {
            for capability in capabilities.sorted() { await end(account, appId, capability, granted: false) }
            return .known
        }
        // A description of another App says nothing of this one.
        guard app.appId == appId else { return .unknown }
        await learned(account, app)
        return .known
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
            for capability in capabilities.sorted() { await end(account, appId, capability, granted: false) }
        }
        for appId in apps.sorted() where isHere(appId) {
            guard shell.session(origin)?.token == token, await ask(account, appId, token) != .nothing else { return }
        }
    }
}
