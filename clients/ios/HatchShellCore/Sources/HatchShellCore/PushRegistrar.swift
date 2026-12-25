import Foundation
import HatchAppCore

/// What this device keeps about push for one instance: the key that
/// instance encrypts its pushes with. `kid` names the key in the Keychain
/// group the Notification Service Extension reads, and every push echoes it.
public struct PushRecord: Codable, Equatable, Sendable {
    public let kid: String
    /// 32 bytes of AES-256-GCM key.
    public let key: Data
    /// The user turned push off and the instance has not yet confirmed it
    /// turned the device off: the key is gone, and the next refresh asks
    /// the instance again instead of registering.
    public var disabling: Bool?

    public init(kid: String, key: Data, disabling: Bool? = nil) {
        self.kid = kid
        self.key = key
        self.disabling = disabling
    }

    var isDisabling: Bool { disabling == true }

    /// A record as read back: nil unless it has a valid id and key.
    public init?(reading data: Data) {
        guard let record = try? JSONDecoder().decode(PushRecord.self, from: data), record.key.count == 32,
            record.kid.range(of: "^[A-Za-z0-9_-]{8,64}$", options: .regularExpression) != nil
        else { return nil }
        self = record
    }
}

/// The system's notification permission, as `push.get` reports it.
public enum PushPermission: String, Sendable {
    case granted, denied, prompt
}

/// The device side of push, which the app implements with
/// UserNotifications, APNs and the Keychain.
@MainActor
public protocol PushPlatform: AnyObject {
    /// `sandbox` or `production`: the APNs environment the token is for.
    var environment: String { get }
    /// The app's own bundle id, which is the topic of its pushes.
    var bundleId: String { get }
    /// The name a new registration starts with.
    func deviceName() -> String
    func permission() async -> PushPermission
    /// Shows the system's prompt if it was never answered; whether alerts
    /// are allowed afterwards.
    func requestPermission() async -> Bool
    /// The APNs token in hex; throws when the system gives none in time.
    func apnsToken() async throws -> String
    func randomBytes(_ count: Int) -> Data
    /// The key the extension reads (the shared Keychain group).
    func setSharedKey(_ key: Data, kid: String) throws
    func hasSharedKey(kid: String) -> Bool
    func removeSharedKey(kid: String)
    /// This app's own record per instance.
    func record(for origin: String) -> PushRecord?
    /// Replaces the record; a write that fails leaves the one before it.
    func setRecord(_ record: PushRecord, for origin: String) throws
    func removeRecord(for origin: String)
}

/// The instance's side: `NotificationService.RegisterDevice` and
/// `UnregisterDevice`, under the device's own session.
public protocol PushAccount: Sendable {
    /// The id of the App the instance limited this device to; nil for a
    /// device that gets every App's notifications.
    func register(_ fields: [String: Any]) async throws -> String?
    func unregister() async throws
}

/// `PushAccount` over a signed-in instance's Connect API.
public struct PlatformPushAccount: PushAccount {
    /// How long a sign-out waits for the instance to turn the device off:
    /// the revoke and the UI's own wait come after it. The device goes
    /// with the session anyway.
    public static let unregisterTimeout: TimeInterval = 5

    let origin: URL
    let token: String
    let transport: HTTPTransport

    public init(origin: URL, token: String, transport: HTTPTransport) {
        self.origin = origin
        self.token = token
        self.transport = transport
    }

    public func register(_ fields: [String: Any]) async throws -> String? {
        let token = token
        let client = PlatformClient(origin: origin, credential: { token }, transport: transport)
        let answer = try await client.unary("hatch.platform.v1.NotificationService", "RegisterDevice", fields)
        let device = (answer["destination"] as? [String: Any])?["device"] as? [String: Any]
        return (device?["onlyApp"] as? [String: Any])?["appId"] as? String
    }

    public func unregister() async throws {
        let request = HTTPRequest(
            method: "POST",
            url: origin.appendingPathComponent("api/rpc/hatch.platform.v1.NotificationService/UnregisterDevice"),
            headers: [
                "content-type": "application/json", "connect-protocol-version": "1", "authorization": "Bearer \(token)",
            ], body: Data("{}".utf8), timeout: Self.unregisterTimeout)
        let response = try await transport.send(request)
        guard (200..<300).contains(response.status) else { throw URLError(.badServerResponse) }
    }
}

/// What `push.set` answers.
public enum PushSetResult: Equatable, Sendable {
    case state(enabled: Bool, permission: PushPermission)
    case failed(code: String, message: String)

    public var answer: [String: Any] {
        switch self {
        case .state(let enabled, let permission): return ["enabled": enabled, "permission": permission.rawValue]
        case .failed(let code, let message): return ["error": ["code": code, "message": message]]
        }
    }
}

/// Push registration per instance, as the Mobile app does it
/// (`PushRegistrar` in `mobile/src/core/push.ts`): one random key per
/// device and instance, shared only with that instance over its session and
/// with the extension through the Keychain, so a push that does not decrypt
/// with it shows as unverified. Push is on for an instance while this
/// device keeps its record, from the moment the instance registered it
/// until the instance turned it off. Operations on one instance run one at
/// a time; a session that ends cancels the ones under way or waiting, so
/// its sign-out waits for no slow instance.
@MainActor
public final class PushRegistrar {
    private let platform: PushPlatform
    /// The one App this app is made for, whose notifications alone it asks
    /// for; nil in Hatch itself.
    private let onlyApp: String?
    private var pending: [String: Task<Void, Never>] = [:]
    /// Cancels each operation under way or waiting, per instance.
    private var cancels: [String: [UUID: () -> Void]] = [:]
    /// Instances a first registration is under way for: their record is
    /// written before it, so a crash leaves push on as the user asked, but
    /// it is not on until the instance agreed.
    private var enabling: Set<String> = []
    /// The key id and token each instance last registered in this run: a
    /// token the system hands on that a registration already sent (the
    /// launch's own refresh waited for it) is not sent again.
    private var sent: [String: String] = [:]

    /// The instance registered this device: what it keeps under the
    /// registration (the glance tokens) may be new to it.
    public var registered: ((_ origin: String) -> Void)?

    public init(platform: PushPlatform, onlyApp: String? = nil) {
        self.platform = platform
        self.onlyApp = onlyApp
    }

    /// Runs `operation` after the ones under way for `origin`, which it
    /// cancels first when `cancelling`.
    private func exclusive<T: Sendable>(
        _ origin: String, cancelling: Bool = false, _ operation: @escaping @MainActor () async -> T
    ) async -> T {
        if cancelling { for cancel in (cancels[origin] ?? [:]).values { cancel() } }
        let previous = pending[origin]
        let result = Task { @MainActor in
            await previous?.value
            return await operation()
        }
        let id = UUID()
        if !cancelling { cancels[origin, default: [:]][id] = { result.cancel() } }
        let done = Task { @MainActor in _ = await result.value }
        pending[origin] = done
        let value = await result.value
        cancels[origin]?[id] = nil
        if cancels[origin]?.isEmpty == true { cancels[origin] = nil }
        if pending[origin] == done { pending[origin] = nil }
        return value
    }

    private static let ending = PushSetResult.failed(code: "registration_failed", message: "This session is signing out.")

    /// `push.get`. A turn-off the instance has not confirmed is still on:
    /// turning it off again asks the instance again.
    public func state(_ origin: String) async -> (enabled: Bool, permission: PushPermission) {
        let enabled = platform.record(for: origin) != nil && !enabling.contains(origin)
        return (enabled, await platform.permission())
    }

    /// `push.set` `{ enabled: true }`: asks the system's permission, then
    /// registers this device with the instance. A failed registration
    /// leaves push off.
    public func enable(_ origin: String, account: PushAccount) async -> PushSetResult {
        await exclusive(origin) { [self] in
            guard !Task.isCancelled else { return Self.ending }
            guard await platform.requestPermission() else {
                return .failed(code: "permission_denied", message: "Notifications are turned off for this app.")
            }
            guard !Task.isCancelled else { return Self.ending }
            let existing = platform.record(for: origin)
            var record =
                existing
                ?? PushRecord(kid: Self.base64url(platform.randomBytes(16)), key: platform.randomBytes(32))
            record.disabling = nil
            // Off until the instance agrees, unless it was on already.
            let fresh = existing == nil || existing?.isDisabling == true
            if fresh { enabling.insert(origin) }
            defer { enabling.remove(origin) }
            do {
                try platform.setRecord(record, for: origin)
                try await register(origin, record, account: account, token: nil)
            } catch let failure as PushFailure {
                if !failure.settled { undo(origin, record, existing: existing) }
                return .failed(code: failure.code, message: failure.message)
            } catch {
                undo(origin, record, existing: existing)
                return .failed(code: "registration_failed", message: String(describing: error))
            }
            // The session ended while the instance answered: the sign-out
            // that cancelled this removes what it wrote.
            guard !Task.isCancelled else { return Self.ending }
            return .state(enabled: true, permission: await platform.permission())
        }
    }

    /// `push.set` `{ enabled: false }`: the record is marked first, then the
    /// local key goes, so no later push decrypts; then the instance turns the
    /// device off. Until it has, the marked record stays and push reads as
    /// on: the answer is `registration_failed`, and a refresh or another
    /// turn-off asks again. A mark this device cannot write changes nothing.
    public func turnOff(_ origin: String, account: PushAccount) async -> PushSetResult {
        await exclusive(origin) { [self] in
            guard !Task.isCancelled else { return Self.ending }
            sent[origin] = nil
            if var record = platform.record(for: origin) {
                record.disabling = true
                do {
                    try platform.setRecord(record, for: origin)
                } catch {
                    return .failed(
                        code: "registration_failed", message: "This device could not save the change. Try again.")
                }
                platform.removeSharedKey(kid: record.kid)
            }
            do {
                try await account.unregister()
            } catch {
                return .failed(
                    code: "registration_failed",
                    message: "The instance could not be told to stop sending this device pushes. Try again.")
            }
            platform.removeRecord(for: origin)
            return .state(enabled: false, permission: await platform.permission())
        }
    }

    /// A sign-out, an ended session and a removed instance: the local key
    /// goes first, so no later push decrypts, then the record; the instance
    /// is told if it can be (`account` nil: the session is gone, and the
    /// device with it on the instance). It cancels the operations under way
    /// or waiting for the instance and runs once they have stopped.
    public func disable(_ origin: String, account: PushAccount?) async {
        await exclusive(origin, cancelling: true) { [self] in
            if let record = platform.record(for: origin) { forget(origin, record) }
            try? await account?.unregister()
        }
    }

    /// Sends the token again for an instance whose push is on (a new
    /// launch, or the system gave a new token), or asks the instance again
    /// to turn the device off after a turn-off it did not confirm. Never
    /// prompts.
    public func refresh(_ origin: String, account: PushAccount, token: String? = nil) async {
        await exclusive(origin) { [self] in
            guard !Task.isCancelled, let record = platform.record(for: origin) else { return }
            if record.isDisabling {
                if (try? await account.unregister()) != nil { platform.removeRecord(for: origin) }
                return
            }
            if let token, sent[origin] == "\(record.kid) \(token.lowercased())" { return }
            guard await platform.permission() == .granted else { return }
            try? await register(origin, record, account: account, token: token)
        }
    }

    /// After a failed `enable`: push off as it was, or a turn-off still
    /// waiting for the instance as it was.
    private func undo(_ origin: String, _ record: PushRecord, existing: PushRecord?) {
        guard let existing else { return forget(origin, record) }
        if existing.isDisabling {
            platform.removeSharedKey(kid: existing.kid)
            try? platform.setRecord(existing, for: origin)
        }
    }

    private func forget(_ origin: String, _ record: PushRecord) {
        sent[origin] = nil
        platform.removeSharedKey(kid: record.kid)
        platform.removeRecord(for: origin)
    }

    private struct PushFailure: Error {
        let code: String
        let message: String
        /// What this device keeps is already as it has to be.
        var settled = false
    }

    /// An instance that predates apps made for one App registered an
    /// ordinary device, which gets every App's notifications: it is turned
    /// off again, now or, when that fails, at the next refresh.
    private func takeBack(_ origin: String, _ record: PushRecord, account: PushAccount) async -> PushFailure {
        var ending = record
        ending.disabling = true
        platform.removeSharedKey(kid: record.kid)
        sent[origin] = nil
        let kept = (try? platform.setRecord(ending, for: origin)) != nil
        if (try? await account.unregister()) != nil || !kept { platform.removeRecord(for: origin) }
        return PushFailure(
            code: "registration_failed",
            message: "This Hatch instance cannot send one App's notifications alone. Update the instance.",
            settled: true)
    }

    private func register(_ origin: String, _ record: PushRecord, account: PushAccount, token: String?) async throws {
        if !platform.hasSharedKey(kid: record.kid) { try platform.setSharedKey(record.key, kid: record.kid) }
        var hex = token ?? ""
        if token == nil {
            do {
                hex = try await platform.apnsToken()
            } catch {
                throw PushFailure(code: "registration_failed", message: "The system gave this device no push token.")
            }
        }
        hex = hex.lowercased()
        guard hex.range(of: "^[0-9a-f]{16,512}$", options: .regularExpression) != nil else {
            throw PushFailure(code: "registration_failed", message: "The system gave an invalid push token.")
        }
        let name = String(platform.deviceName().prefix(80))
        var fields: [String: Any] = [
            "name": name.isEmpty ? "iPhone" : name, "platform": "ios", "apnsToken": hex,
            "apnsEnvironment": platform.environment, "apnsTopic": platform.bundleId, "e2eKeyId": record.kid,
            "e2eKey": Self.base64url(record.key),
        ]
        fields["appId"] = onlyApp
        let limitedTo: String?
        do {
            limitedTo = try await account.register(fields)
        } catch let error as PlatformError where onlyApp != nil && error.fromPlatform && error.code == "not_found" {
            // The App is gone from the instance: nothing will ever be sent
            // here, and no later launch asks again.
            forget(origin, record)
            throw PushFailure(code: "registration_failed", message: error.message, settled: true)
        } catch {
            throw PushFailure(code: "registration_failed", message: String(describing: error))
        }
        guard limitedTo == onlyApp else { throw await takeBack(origin, record, account: account) }
        sent[origin] = "\(record.kid) \(hex)"
        registered?(origin)
    }

    /// RFC 4648 base64url without padding.
    public static func base64url(_ data: Data) -> String {
        data.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }
}
