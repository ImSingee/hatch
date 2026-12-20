import Foundation
import HatchAppCore

/// What this device keeps about push for one instance: the key that
/// instance encrypts its pushes with. `kid` names the key in the Keychain
/// group the Notification Service Extension reads, and every push echoes it.
public struct PushRecord: Codable, Equatable, Sendable {
    public let kid: String
    /// 32 bytes of AES-256-GCM key.
    public let key: Data

    public init(kid: String, key: Data) {
        self.kid = kid
        self.key = key
    }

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
    func setRecord(_ record: PushRecord, for origin: String) throws
    func removeRecord(for origin: String)
}

/// The instance's side: `NotificationService.RegisterDevice` and
/// `UnregisterDevice`, under the device's own session.
public protocol PushAccount: Sendable {
    func register(_ fields: [String: Any]) async throws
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

    public func register(_ fields: [String: Any]) async throws {
        let token = token
        let client = PlatformClient(origin: origin, credential: { token }, transport: transport)
        _ = try await client.unary("hatch.platform.v1.NotificationService", "RegisterDevice", fields)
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
/// device keeps its record. Operations on one instance run one at a time.
@MainActor
public final class PushRegistrar {
    private let platform: PushPlatform
    private var pending: [String: Task<Void, Never>] = [:]

    public init(platform: PushPlatform) {
        self.platform = platform
    }

    /// Runs `operation` after the ones under way for `origin`.
    private func exclusive<T: Sendable>(_ origin: String, _ operation: @escaping @MainActor () async -> T) async -> T {
        let previous = pending[origin]
        let result = Task { @MainActor in
            await previous?.value
            return await operation()
        }
        let done = Task { @MainActor in _ = await result.value }
        pending[origin] = done
        let value = await result.value
        if pending[origin] == done { pending[origin] = nil }
        return value
    }

    /// `push.get`.
    public func state(_ origin: String) async -> (enabled: Bool, permission: PushPermission) {
        (platform.record(for: origin) != nil, await platform.permission())
    }

    /// `push.set` `{ enabled: true }`: asks the system's permission, then
    /// registers this device with the instance. A failed registration
    /// leaves push off.
    public func enable(_ origin: String, account: PushAccount) async -> PushSetResult {
        await exclusive(origin) { [self] in
            guard await platform.requestPermission() else {
                return .failed(code: "permission_denied", message: "Notifications are turned off for this app.")
            }
            let existing = platform.record(for: origin)
            let record =
                existing
                ?? PushRecord(kid: Self.base64url(platform.randomBytes(16)), key: platform.randomBytes(32))
            do {
                try platform.setRecord(record, for: origin)
                try await register(record, account: account, token: nil)
            } catch let failure as PushFailure {
                if existing == nil { forget(origin, record) }
                return .failed(code: failure.code, message: failure.message)
            } catch {
                if existing == nil { forget(origin, record) }
                return .failed(code: "registration_failed", message: String(describing: error))
            }
            return .state(enabled: true, permission: await platform.permission())
        }
    }

    /// `push.set` `{ enabled: false }`, a sign-out and an ended session:
    /// the local key goes first, so no later push decrypts even when the
    /// instance cannot be told; then the instance turns the device off
    /// (`account` nil: the session is gone, and the device with it).
    public func disable(_ origin: String, account: PushAccount?) async {
        await exclusive(origin) { [self] in
            if let record = platform.record(for: origin) { forget(origin, record) }
            try? await account?.unregister()
        }
    }

    /// Sends the token again for an instance whose push is on (a new
    /// launch, or the system gave a new token). Never prompts.
    public func refresh(_ origin: String, account: PushAccount, token: String? = nil) async {
        await exclusive(origin) { [self] in
            guard let record = platform.record(for: origin), await platform.permission() == .granted else { return }
            try? await register(record, account: account, token: token)
        }
    }

    private func forget(_ origin: String, _ record: PushRecord) {
        platform.removeSharedKey(kid: record.kid)
        platform.removeRecord(for: origin)
    }

    private struct PushFailure: Error {
        let code: String
        let message: String
    }

    private func register(_ record: PushRecord, account: PushAccount, token: String?) async throws {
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
        do {
            try await account.register([
                "name": name.isEmpty ? "iPhone" : name, "platform": "ios", "apnsToken": hex,
                "apnsEnvironment": platform.environment, "e2eKeyId": record.kid,
                "e2eKey": Self.base64url(record.key),
            ])
        } catch {
            throw PushFailure(code: "registration_failed", message: String(describing: error))
        }
    }

    /// RFC 4648 base64url without padding.
    public static func base64url(_ data: Data) -> String {
        data.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }
}
