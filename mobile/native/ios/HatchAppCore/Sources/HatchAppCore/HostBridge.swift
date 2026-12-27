import Foundation

/// What one running App may reach: its own id, its live deployment, the
/// unary methods its backend serves and whether it has Data Tables. Every
/// request the bridge makes is built from this scope alone, never from the
/// App's arguments, so an App reaches only `/api/app/<its id>/...`.
public struct AppScope: Sendable, Equatable {
    public let appId: String
    public var deploymentId: String
    /// Unary methods by fully-qualified service name.
    public var rpcMethods: [String: Set<String>]
    public var hasData: Bool
    /// Native capabilities the App holds: what its engine was granted.
    public var nativeGrants: NativeGrants
    /// What the platform calls the App: for what the shell says of it.
    public var appName: String

    /// Nil for an id that is not a plain App id (it becomes a URL segment).
    public init?(
        appId: String, deploymentId: String, rpcMethods: [String: Set<String>], hasData: Bool,
        nativeGrants: NativeGrants = .none, appName: String = ""
    ) {
        guard AppScope.isAppId(appId) else { return nil }
        self.appId = appId
        self.deploymentId = deploymentId
        self.rpcMethods = rpcMethods
        self.hasData = hasData
        self.nativeGrants = nativeGrants
        self.appName = appName
    }

    public static func isAppId(_ value: String) -> Bool {
        !value.isEmpty && value.count <= 191
            && value.unicodeScalars.allSatisfy {
                CharacterSet.alphanumerics.contains($0) && $0.isASCII || $0 == "-" || $0 == "_"
            }
    }
}

/// What `hatch.nav.open` came to.
public enum OpenAppResult: Sendable {
    case opened
    /// The user does not see the App that asked.
    case notInFront
    /// No shell is showing the App, or its session ended.
    case unavailable
}

/// The shell side of the bridge: what the App's calls change outside it.
public protocol BridgeShell: AnyObject, Sendable {
    /// The NSH theme (JSON text) `hatch.theme.get` answers with; nil keeps
    /// the App's built-in theme.
    func themeJSON() async -> String?
    func setTitle(_ title: String?) async
    func setRoute(_ route: String) async
    /// Opens another App by slug.
    func openApp(slug: String, route: String) async -> OpenAppResult
    /// The instance refused the credential (401).
    func unauthorized() async
    /// The Data API says this deployment is no longer live (409).
    func deploymentStale() async
}

/// Answers an App's `hatch.*` host calls as the web player does: every
/// argument is checked, every request stays inside the App's scope, and
/// every answer is an envelope (`{ ok: true, ... }` or `{ ok: false, code,
/// message }`), never a rejection, which would lose its code.
public final class HostBridge: @unchecked Sendable {
    public static let maxTitleLength = 256
    public static let maxRouteLength = 4096
    /// How long one `hatch.data.events` call waits before answering "none".
    public static let eventsWait: TimeInterval = 25

    public let origin: URL
    private let credential: @Sendable () -> String?
    private let transport: HTTPTransport
    /// Held strongly: the shell is the engine's only link to its host, and
    /// nothing else needs to keep it.
    private let shell: BridgeShell?
    private let lock = NSLock()
    private var _scope: AppScope
    private let eventsWait: TimeInterval
    /// Native capabilities this shell implements.
    public let offered: Set<String>
    /// The implementation of each offered capability, by id.
    private let capabilityHandlers: [String: NativeCapabilityHandler]
    /// The device user's say over sensitive capabilities, for this run of
    /// the App; without one they are refused.
    private let consent: NativeConsentGate?
    /// What does the calls of `device`: in an App's own session only.
    private let device: DeviceCallHandler?

    public var scope: AppScope {
        get { lock.withLock { _scope } }
        set { lock.withLock { _scope = newValue } }
    }

    public init(
        origin: URL, scope: AppScope, credential: @escaping @Sendable () -> String?, transport: HTTPTransport,
        shell: BridgeShell?, eventsWait: TimeInterval = HostBridge.eventsWait,
        offered: Set<String> = NativeCapabilities.offered,
        capabilityHandlers: [String: NativeCapabilityHandler] = [:], consent: NativeConsentGate? = nil,
        device: DeviceCallHandler? = nil
    ) {
        self.origin = origin
        self._scope = scope
        self.credential = credential
        self.transport = transport
        self.shell = shell
        self.eventsWait = eventsWait
        self.offered = offered.filter(NativeCapabilities.isCatalogId)
        self.capabilityHandlers = capabilityHandlers
        self.consent = consent
        self.device = device
    }

    // MARK: - Envelopes

    public static func refuse(_ code: String, _ message: String) -> [String: Any] {
        ["ok": false, "code": code, "message": message]
    }

    /// The Connect code for an HTTP status the instance answered with.
    public static func code(forStatus status: Int) -> String {
        switch status {
        case 400: return "invalid_argument"
        case 401: return "unauthenticated"
        case 403: return "permission_denied"
        case 404: return "not_found"
        case 409: return "already_exists"
        case 429: return "resource_exhausted"
        case 503: return "unavailable"
        case 504: return "deadline_exceeded"
        default: return status >= 500 ? "internal" : "unknown"
        }
    }

    static func isServiceName(_ value: String) -> Bool {
        let parts = value.split(separator: ".", omittingEmptySubsequences: false)
        return !parts.isEmpty && parts.allSatisfy(isIdentifier)
    }

    static func isIdentifier<S: StringProtocol>(_ value: S) -> Bool {
        guard let first = value.unicodeScalars.first,
            first == "_" || (first.isASCII && CharacterSet.letters.contains(first))
        else { return false }
        return value.unicodeScalars.allSatisfy {
            $0 == "_" || ($0.isASCII && CharacterSet.alphanumerics.contains($0))
        }
    }

    static func isSlug(_ value: String) -> Bool {
        let scalars = Array(value.unicodeScalars)
        guard (1...64).contains(scalars.count) else { return false }
        func ok(_ c: Unicode.Scalar) -> Bool { ("a"..."z").contains(c) || ("0"..."9").contains(c) }
        return ok(scalars[0]) && scalars.dropFirst().allSatisfy { ok($0) || $0 == "-" }
    }

    /// The theme in the JSON text a shell keeps it as; nil without one.
    static func theme(_ json: String?) -> NSObject? {
        guard let json else { return nil }
        return (try? JSONSerialization.jsonObject(with: Data(json.utf8))) as? NSDictionary
    }

    // MARK: - Calls

    /// Answers the host call `name` with `args` (NSH's decoded JSON).
    public func call(_ name: String, _ args: Any?) async -> [String: Any] {
        let input: [String: Any]
        if args == nil || args is NSNull {
            input = [:]
        } else if let object = args as? [String: Any] {
            input = object
        } else {
            return Self.refuse("invalid_argument", "\(name) takes an object.")
        }
        switch name {
        case "hatch.rpc": return await rpc(input)
        case "hatch.data.query": return await data("query", input)
        case "hatch.data.mutate": return await data("mutate", input)
        case "hatch.data.events": return await events(input)
        case "hatch.theme.get":
            return ["ok": true, "theme": Self.theme(await shell?.themeJSON()) ?? NSNull()]
        case "hatch.nav.setTitle":
            let title = input["title"]
            if let title = title as? String, title.count <= Self.maxTitleLength {
                await shell?.setTitle(title.isEmpty ? nil : title)
                return ["ok": true]
            }
            if title == nil || title is NSNull {
                await shell?.setTitle(nil)
                return ["ok": true]
            }
            return Self.refuse(
                "invalid_argument",
                "hatch.nav.setTitle needs { title } (a string of at most \(Self.maxTitleLength) characters, or null).")
        case "hatch.nav.setRoute":
            guard let route = input["route"] as? String, route.count <= Self.maxRouteLength, !route.hasPrefix("#")
            else {
                return Self.refuse("invalid_argument", "hatch.nav.setRoute needs { route }: a fragment without \"#\".")
            }
            await shell?.setRoute(route)
            return ["ok": true]
        case "hatch.nav.open":
            let route = input["route"] ?? ""
            guard let slug = input["slug"] as? String, Self.isSlug(slug), let route = route as? String,
                route.count <= Self.maxRouteLength
            else { return Self.refuse("invalid_argument", "hatch.nav.open needs { slug, route? }.") }
            switch await shell?.openApp(slug: slug, route: route) ?? .unavailable {
            case .opened: return ["ok": true]
            case .notInFront: return Self.refuse("not_in_front", "The App is not on screen.")
            case .unavailable: return Self.refuse("unavailable", "No shell is showing this App.")
            }
        case "hatch.native.supports":
            return supports()
        default:
            if name.hasPrefix(Self.nativePrefix) { return await native(name, input) }
            if let device, HostCalls.deviceNames.contains(name) {
                do {
                    return await device.call(try DeviceCall.plan(name, input))
                } catch {
                    return (error as? DeviceCall.Refusal)?.envelope ?? Self.refuse("failed", "\(error)")
                }
            }
            return Self.refuse("unimplemented", "\(name) is not a host function.")
        }
    }

    // MARK: - Native capabilities

    static let nativePrefix = "hatch.native."

    /// The host calls a runtime registers with NSH for this App: the base
    /// names, those of `device`, then each method of the offered
    /// capabilities it implements.
    public var hostCalls: [String] {
        HostCalls.names + (device == nil ? [] : HostCalls.deviceNames)
            + NativeCapabilities.ordered(offered).flatMap { id in
                (capabilityHandlers[id]?.methods.sorted() ?? []).map { "\(Self.nativePrefix)\(id).\($0)" }
            }
    }

    /// What the App can use here: the capabilities this shell offers and
    /// the App holds (`capabilities`), and each set alone.
    func supports() -> [String: Any] {
        let granted = Set(scope.nativeGrants.ids)
        return [
            "ok": true,
            "capabilities": NativeCapabilities.ordered(granted.intersection(offered)),
            "offered": NativeCapabilities.ordered(offered),
            "granted": NativeCapabilities.ordered(granted),
            "catalogVersion": NativeCapabilities.catalogVersion,
            "device": device == nil ? [] : HostCalls.deviceFeatures,
        ]
    }

    /// A capability's call, `hatch.native.<id>.<method>`. One that uses the
    /// sensitive part of a sensitive capability needs the device user's
    /// consent.
    private func native(_ name: String, _ input: [String: Any]) async -> [String: Any] {
        let rest = name.dropFirst(Self.nativePrefix.count)
        guard let dot = rest.firstIndex(of: "."), !rest[rest.index(after: dot)...].isEmpty else {
            return Self.refuse("unimplemented", "\(name) is not a host function.")
        }
        let id = String(rest[..<dot])
        guard scope.nativeGrants.holds(id) else {
            return Self.refuse("ERR_ACCESS_DENIED", "This App does not hold the native capability \(id).")
        }
        guard offered.contains(id), let handler = capabilityHandlers[id] else {
            return Self.refuse("ERR_FEATURE_UNAVAILABLE_ON_PLATFORM", "\(id) is not available in this app.")
        }
        let method = String(rest[rest.index(after: dot)...])
        guard handler.methods.contains(method) else {
            return Self.refuse("unimplemented", "\(name) is not a host function.")
        }
        if !handler.withoutConsent.contains(method) {
            switch await consented(id) {
            case .allowed: break
            case .refused:
                return Self.refuse("not_consented", "The user of this device did not allow \(id) for this App.")
            case .notInFront:
                return Self.refuse(
                    "not_in_front",
                    "The user of this device has to allow \(id) first, and is asked only while the App is on screen.")
            }
        }
        return await handler.call(method, input, scope: scope)
    }

    private func consented(_ id: String) async -> NativeConsentDecision {
        let scope = self.scope
        let params = scope.nativeGrants.params(id) ?? [:]
        guard NativeConsent.scope(id, params: params) != nil else { return .allowed }
        return await consent?.decide(appId: scope.appId, appName: scope.appName, capability: id, params: params) ?? .refused
    }

    // MARK: - Requests

    /// `/api/app/<scope's App id>/<rest>` on the instance.
    func appURL(_ rest: String, query: [URLQueryItem] = []) -> URL {
        var components = URLComponents(url: origin, resolvingAgainstBaseURL: false)!
        components.percentEncodedPath = "/api/app/\(scope.appId)/\(rest)"
        components.queryItems = query.isEmpty ? nil : query
        return components.url!
    }

    private func authorized(_ headers: [String: String]) -> [String: String]? {
        guard let token = credential() else { return nil }
        var out = headers
        out["authorization"] = "Bearer \(token)"
        return out
    }

    private func perform(_ request: HTTPRequest) async -> Result<HTTPResponse, Error> {
        do {
            let response = try await transport.send(request)
            if response.status == 401 { await shell?.unauthorized() }
            return .success(response)
        } catch {
            return .failure(error)
        }
    }

    private func rpc(_ input: [String: Any]) async -> [String: Any] {
        let scope = self.scope
        guard !scope.rpcMethods.isEmpty else { return Self.refuse("unimplemented", "This App has no backend.") }
        guard let service = input["service"] as? String, Self.isServiceName(service),
            let method = input["method"] as? String, Self.isIdentifier(method),
            let message = input["message"]
        else { return Self.refuse("invalid_argument", "hatch.rpc needs { service, method, message }.") }
        guard scope.rpcMethods[service]?.contains(method) == true else {
            return Self.refuse("unimplemented", "\(service)/\(method) is not a unary method of this App.")
        }
        guard let body = try? JSONSerialization.data(withJSONObject: message, options: [.fragmentsAllowed]) else {
            return Self.refuse("invalid_argument", "hatch.rpc needs { service, method, message }.")
        }
        guard
            let headers = authorized([
                "content-type": "application/json", "connect-protocol-version": "1", "accept": "application/json",
            ])
        else { return Self.refuse("unauthenticated", "Sign in to this instance again.") }
        let request = HTTPRequest(
            method: "POST", url: appURL("rpc/\(service)/\(method)"), headers: headers, body: body)
        switch await perform(request) {
        case .failure(let error):
            return Self.refuse("unavailable", "\(error)")
        case .success(let response):
            let parsed: Any? =
                response.body.isEmpty
                ? [String: Any]()
                : try? JSONSerialization.jsonObject(with: response.body, options: [.fragmentsAllowed])
            guard (200..<300).contains(response.status) else {
                let failure = parsed as? [String: Any] ?? [:]
                return Self.refuse(
                    failure["code"] as? String ?? Self.code(forStatus: response.status),
                    failure["message"] as? String ?? "HTTP \(response.status)")
            }
            guard let parsed else { return Self.refuse("internal", "The backend answered with no JSON message.") }
            return ["ok": true, "message": parsed, "header": response.headers]
        }
    }

    private func data(_ action: String, _ input: [String: Any]) async -> [String: Any] {
        let scope = self.scope
        guard scope.hasData else { return Self.refuse("unimplemented", "This App has no Data Tables.") }
        guard let body = input["body"] as? [String: Any],
            let encoded = try? JSONSerialization.data(withJSONObject: body)
        else { return Self.refuse("invalid_argument", "hatch.data.\(action) needs { body }.") }
        guard
            let headers = authorized([
                "content-type": "application/json", "x-hatch-data-deployment": scope.deploymentId,
            ])
        else { return Self.refuse("unauthenticated", "Sign in to this instance again.") }
        let request = HTTPRequest(method: "POST", url: appURL("data/\(action)"), headers: headers, body: encoded)
        switch await perform(request) {
        case .failure(let error):
            return Self.refuse("unavailable", "\(error)")
        case .success(let response):
            guard (200..<300).contains(response.status) else {
                if response.status == 409 { await shell?.deploymentStale() }
                let text = String(decoding: response.body, as: UTF8.self)
                return Self.refuse(
                    Self.code(forStatus: response.status), text.isEmpty ? "HTTP \(response.status)" : text)
            }
            guard let result = try? JSONSerialization.jsonObject(with: response.body, options: [.fragmentsAllowed])
            else { return Self.refuse("internal", "The Data API answered with no JSON.") }
            return ["ok": true, "result": result]
        }
    }

    private final class Found: @unchecked Sendable {
        let lock = NSLock()
        var events: [[String: Any]] = []
        var type: String?
        var id: String?
    }

    private func events(_ input: [String: Any]) async -> [String: Any] {
        let scope = self.scope
        guard scope.hasData else { return Self.refuse("unimplemented", "This App has no Data Tables.") }
        guard let table = input["table"] as? String, !table.isEmpty, let sinceValue = input["since"],
            !JSON.isBool(sinceValue), let sinceNumber = sinceValue as? NSNumber,
            let since = Int64(exactly: sinceNumber.doubleValue), since >= 0, since <= 9_007_199_254_740_991
        else { return Self.refuse("invalid_argument", "hatch.data.events needs { table, since }.") }
        guard let headers = authorized(["x-hatch-data-deployment": scope.deploymentId, "accept": "text/event-stream"])
        else { return Self.refuse("unauthenticated", "Sign in to this instance again.") }
        let request = HTTPRequest(
            method: "GET",
            url: appURL(
                "data/events",
                query: [URLQueryItem(name: "since", value: String(since)), URLQueryItem(name: "table", value: table)]),
            headers: headers, timeout: eventsWait + 5)
        let found = Found()
        let transport = self.transport
        let wait = eventsWait
        do {
            let response: HTTPResponse? = try await withThrowingTaskGroup(of: HTTPResponse?.self) { group in
                group.addTask {
                    try await transport.lines(request) { line in
                        found.lock.withLock {
                            // An SSE block's fields until its blank line: only
                            // the two this uses.
                            if line.hasPrefix("event:") {
                                if found.type == nil { found.type = line.dropFirst(6).trimmingCharacters(in: .whitespaces) }
                                return true
                            }
                            if line.hasPrefix("id:") {
                                if found.id == nil { found.id = line.dropFirst(3).trimmingCharacters(in: .whitespaces) }
                                return true
                            }
                            guard line.isEmpty else { return true }
                            let type = found.type
                            let id = found.id
                            found.type = nil
                            found.id = nil
                            guard let type else { return true }
                            var event: [String: Any] = ["reset": type == "reset"]
                            if let id, let revision = Int64(id), revision >= 0 { event["revision"] = revision }
                            found.events.append(event)
                            return false
                        }
                    }
                }
                group.addTask {
                    try await Task.sleep(nanoseconds: UInt64(wait * 1_000_000_000))
                    return nil
                }
                let first = try await group.next() ?? nil
                group.cancelAll()
                return first
            }
            if let response, !(200..<300).contains(response.status) {
                if response.status == 401 { await shell?.unauthorized() }
                if response.status == 409 { await shell?.deploymentStale() }
                let text = String(decoding: response.body, as: UTF8.self)
                return Self.refuse(
                    Self.code(forStatus: response.status), text.isEmpty ? "HTTP \(response.status)" : text)
            }
        } catch is CancellationError {
            // Waited long enough: answer with what arrived (usually nothing).
        } catch {
            if found.lock.withLock({ found.events.isEmpty }) { return Self.refuse("unavailable", "\(error)") }
        }
        return ["ok": true, "events": found.lock.withLock { found.events }]
    }
}
