import Foundation
import HatchAppCore

/// What the host asks an instance itself, outside the platform UI: whether an
/// address is a Hatch instance, the native sign-in (Better Auth's device
/// login, RFC 8628), who a session is, which host contract the instance's
/// platform UI needs, and revoking a session (`docs/platform-ui-host.md`,
/// "The instance picker"). The transport follows no redirect, so a 3xx is an
/// answer it cannot use.
public struct InstanceClient: Sendable {
    /// The device client the phone signs in as (`src/auth/device-clients.ts`).
    public static let deviceClient = "hatch-mobile"
    /// Each request's own limit.
    public static let requestTimeout: TimeInterval = 15

    let transport: HTTPTransport

    public init(transport: HTTPTransport) {
        self.transport = transport
    }

    public enum Probe: String, Equatable, Sendable {
        case ok
        case unreachable
        case notHatch = "not_hatch"
    }

    public struct DeviceCode: Equatable, Sendable {
        public var deviceCode: String
        public var userCode: String
        public var verificationUrl: String
        /// Seconds, at most 30 minutes.
        public var expiresIn: Int
        /// Seconds between polls, 1 to 60.
        public var interval: Int
    }

    public enum DeviceCodeAnswer: Equatable, Sendable {
        case code(DeviceCode)
        case unreachable
        /// It answered that it cannot serve now (a 5xx, too many requests):
        /// no word on whether it knows this app.
        case unavailable
        case refused
    }

    public enum Poll: Equatable, Sendable {
        case pending
        case slowDown
        /// No usable answer (the network, a 5xx, an unreadable body): ask
        /// again at the next interval.
        case unavailable
        case approved(token: String)
        case denied
        case expired
        case failed
    }

    /// Who a session token is, as the instance says now.
    public enum SessionCheck: Equatable, Sendable {
        case user(HostUser)
        /// HTTP 401 with Connect's `unauthenticated`: the session ended. A
        /// 401 without it is not the instance's (a reverse proxy's).
        case refused
        /// No answer, or one that says nothing about the session.
        case unknown
    }

    private static let connectJSON = ["content-type": "application/json", "connect-protocol-version": "1"]

    private func rpc(_ origin: String, _ method: String) -> URL {
        URL(string: "\(origin)/api/rpc/hatch.platform.v1.\(method)")!
    }

    private func object(_ data: Data) -> [String: Any]? {
        (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
    }

    /// An anonymous `AuthService.GetStatus` must be refused with HTTP 401
    /// and Connect's `unauthenticated`.
    public func probe(_ origin: String) async -> Probe {
        let request = HTTPRequest(
            method: "POST", url: rpc(origin, "AuthService/GetStatus"), headers: Self.connectJSON,
            body: Data("{}".utf8), timeout: Self.requestTimeout)
        guard let response = try? await transport.send(request) else { return .unreachable }
        return response.status == 401 && object(response.body)?["code"] as? String == "unauthenticated"
            ? .ok : .notHatch
    }

    public func requestDeviceCode(_ origin: String) async -> DeviceCodeAnswer {
        let body = try! JSONSerialization.data(withJSONObject: ["client_id": Self.deviceClient])
        let request = HTTPRequest(
            method: "POST", url: URL(string: "\(origin)/api/auth/device/code")!,
            headers: ["content-type": "application/json"], body: body, timeout: Self.requestTimeout)
        guard let response = try? await transport.send(request) else { return .unreachable }
        if response.status >= 500 || response.status == 429 { return .unavailable }
        guard (200..<300).contains(response.status), let body = object(response.body),
            let deviceCode = body["device_code"] as? String, !deviceCode.isEmpty, deviceCode.utf8.count <= 8192,
            let userCode = body["user_code"] as? String,
            let page = body["verification_uri_complete"] as? String,
            let expiresIn = (body["expires_in"] as? NSNumber)?.doubleValue, expiresIn > 0
        else { return .refused }
        let interval = (body["interval"] as? NSNumber)?.doubleValue ?? 5
        return .code(
            DeviceCode(
                deviceCode: deviceCode, userCode: userCode, verificationUrl: page,
                expiresIn: Int(min(expiresIn, 1800)), interval: Int(min(max(interval > 0 ? interval : 5, 1), 60))))
    }

    /// Asks once whether the user approved the device login. Only the
    /// grant's own answers end a sign-in.
    public func poll(_ origin: String, deviceCode: String) async -> Poll {
        let body = try! JSONSerialization.data(withJSONObject: [
            "client_id": Self.deviceClient, "device_code": deviceCode,
            "grant_type": "urn:ietf:params:oauth:grant-type:device_code",
        ])
        let request = HTTPRequest(
            method: "POST", url: URL(string: "\(origin)/api/auth/device/token")!,
            headers: ["content-type": "application/json"], body: body, timeout: Self.requestTimeout)
        guard let response = try? await transport.send(request) else { return .unavailable }
        let value = object(response.body)
        // A token counts only in an answer that grants it.
        if (200..<300).contains(response.status), let token = value?["access_token"] as? String {
            return SessionToken.isValid(token) ? .approved(token: token) : .failed
        }
        switch value?["error"] as? String {
        case "authorization_pending": return .pending
        case "slow_down": return .slowDown
        case "access_denied": return .denied
        case "expired_token": return .expired
        default: break
        }
        if response.status == 429 { return .slowDown }
        if response.status >= 500 || value == nil { return .unavailable }
        return .failed
    }

    /// `AuthService.GetStatus` with the token: the sign-in session's user.
    public func checkSession(_ origin: String, token: String) async -> SessionCheck {
        var headers = Self.connectJSON
        headers["authorization"] = "Bearer \(token)"
        let request = HTTPRequest(
            method: "POST", url: rpc(origin, "AuthService/GetStatus"), headers: headers,
            body: Data("{}".utf8), timeout: Self.requestTimeout)
        guard let response = try? await transport.send(request) else { return .unknown }
        if response.status == 401 {
            return object(response.body)?["code"] as? String == "unauthenticated" ? .refused : .unknown
        }
        guard (200..<300).contains(response.status), let body = object(response.body),
            let session = body["session"] as? [String: Any], let user = session["user"] as? [String: Any],
            let id = user["id"] as? String, !id.isEmpty, id.count <= 200
        else { return .unknown }
        let name = user["name"] as? String ?? ""
        return .user(
            HostUser(id: id, name: String(name.prefix(200)), email: user["email"] as? String))
    }

    /// The host contract major of the instance's platform UI package, or nil
    /// when the instance serves none or does not say: the host then runs its
    /// built-in copy there.
    public func platformUiMajor(_ origin: String, token: String) async -> Int? {
        guard let url = URL(string: origin) else { return nil }
        let client = PlatformClient(origin: url, credential: { token }, transport: transport)
        return try? await client.describePlatformUi().hostApiMajor
    }

    /// The user's theme on an instance.
    public struct Theme {
        /// As NSH draws it (`cssVars`).
        public let nsh: [String: Any]
        /// Whether its background is dark: what the system draws over the
        /// app, its status bar, is light then.
        public let isDark: Bool
    }

    /// The user's theme, the instance's `/api/theme/native` read with the
    /// token. Nil without a usable answer.
    public func theme(_ origin: String, token: String) async -> Theme? {
        let request = HTTPRequest(
            method: "GET", url: URL(string: "\(origin)/api/theme/native")!,
            headers: ["authorization": "Bearer \(token)"], body: nil, timeout: Self.requestTimeout)
        guard let response = try? await transport.send(request), (200..<300).contains(response.status),
            let answer = object(response.body), let theme = answer["theme"] as? [String: Any],
            let vars = theme["cssVars"] as? [String: Any], vars["light"] is [String: Any]
        else { return nil }
        return Theme(nsh: theme, isDark: answer["appearance"] as? String == "dark")
    }

    /// Revokes a session on the instance; whether the instance took it.
    @discardableResult
    public func revoke(_ origin: String, token: String, timeout: TimeInterval = requestTimeout) async -> Bool {
        let request = HTTPRequest(
            method: "POST", url: URL(string: "\(origin)/api/auth/sign-out")!,
            headers: ["authorization": "Bearer \(token)", "content-type": "application/json", "origin": origin],
            body: Data("{}".utf8), timeout: timeout)
        guard let response = try? await transport.send(request) else { return false }
        return (200..<300).contains(response.status) || response.status == 401
    }
}
