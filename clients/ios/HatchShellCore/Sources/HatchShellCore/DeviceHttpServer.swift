import Foundation
import Network
import OSLog

/// What an App hears of its server, and what the device tells it.
@MainActor
protocol DeviceHttpOutside: AnyObject {
    /// Whether the user has the App before them now.
    var isOnScreen: Bool { get }
    /// Calls `then` once it is known what the App's grant is, if the app may
    /// have missed that it ended: at once, or never when nobody says so.
    func whenSure(_ then: @escaping () -> Void)
    /// A request that was let in; the App answers it with `respond`.
    func request(_ request: [String: Any])
    /// Nobody waits for the answer to request `id` any more. The App says
    /// something then, whatever it is (`DeviceHttpServer.heard`).
    func left(_ id: String)
    /// The App said nothing: its engine has stopped, or hangs.
    func silent()
    /// The state changed (`DeviceHttpServer.said`).
    func changed(_ state: DeviceHttp.State)
    /// It listens now, or no longer does.
    func listens(_ listens: Bool)
}

extension DeviceHttp {
    /// How long each wait may take, in seconds: whoever is on the network may
    /// open a connection, so every one has an end.
    struct Times {
        /// A connection on which nothing moves.
        var idle = 15.0
        /// A body on its way in, and the App's work on an answer.
        var request = 25.0
        /// An answer on its way out, however slowly it is taken.
        var answer = 120.0
        /// What a server that ends lets its last answers take, and a sender
        /// who was answered to hang up.
        var last = 1.0
        /// How long a request counts as worked on while the App does not say
        /// that it is done with it.
        var work = 120.0
        /// An App that hears that nobody waits any more says something in
        /// this time, or its engine has stopped.
        var silent = 10.0
        /// How often a server looks whether the App is still on screen: the
        /// UI may hide an App and say nothing of it for a while.
        var look = 1.0
    }

    /// Requests an App works on at the same time.
    static let maxHanded = 8
    /// Connections of all servers together, and of one sender.
    static let maxConnections = 96
    static let maxOfOne = 32

    /// A server's state, as the App hears it.
    struct State: Equatable {
        var running = false
        var link: String?
        var addresses: [String] = []
        var port: UInt16?
        var reason: Reason?

        var json: [String: Any] {
            [
                "running": running, "link": link as Any? ?? NSNull(), "addresses": addresses,
                "port": port.map { Int($0) } as Any? ?? NSNull(), "reason": reason?.rawValue as Any? ?? NSNull(),
                // iOS runs no App that is not on screen.
                "inBackground": false,
            ]
        }
    }

    /// Why nobody can reach a server that has not ended.
    enum Reason: String {
        case offScreen = "off-screen"
        case noNetwork = "no-network"
        case noPort = "no-port"
        case unconfirmed
    }
}

/// What the servers of an account's Apps share.
@MainActor
final class DeviceHttpServers {
    let keys: DeviceHttpKeys
    let networks: DeviceHttpNetworks
    let connections: DeviceHttpConnections
    let times: DeviceHttp.Times

    init(
        keys: DeviceHttpKeys, networks: DeviceHttpNetworks, connections: DeviceHttpConnections,
        times: DeviceHttp.Times = .init()
    ) {
        self.keys = keys
        self.networks = networks
        self.connections = connections
        self.times = times
    }
}

/// The connections open to all servers of this device, whichever account's.
/// One stays until its last answer is out, also when its server ended.
@MainActor
final class DeviceHttpConnections {
    private var open: [ObjectIdentifier: DeviceHttpConnection] = [:]

    var isEmpty: Bool { open.isEmpty }

    /// Whether `sender` may have one more.
    func hasRoom(for sender: DeviceHttpIP) -> Bool {
        open.count < DeviceHttp.maxConnections
            && open.values.filter { $0.from == sender }.count < DeviceHttp.maxOfOne
    }

    func start(_ connection: DeviceHttpConnection) {
        open[ObjectIdentifier(connection)] = connection
        connection.start()
    }

    func ended(_ connection: DeviceHttpConnection) { open[ObjectIdentifier(connection)] = nil }

    func close(of listening: DeviceHttpServer.Listening) {
        for connection in open.values where connection.listening === listening { connection.serverEnded() }
    }
}

/// One App's server: whether it listens follows from what the App asked for,
/// whether the App is on screen, and the networks (`standing`); everything
/// else here carries that out. The desktop core's `device_http.rs` is the
/// same but for what goes on off screen, which iOS has not.
@MainActor
final class DeviceHttpServer {
    nonisolated static let log = Logger(subsystem: "app.hatch.mobile", category: "device-http")

    struct NoPort: Error {}

    /// A request the App was handed and is not done with.
    private struct Handed {
        /// Who waits for the answer. Without one it still counts: the App
        /// goes on with what a sender left behind.
        var waits: ((DeviceHttp.Answer?) -> Void)?
        let at: ContinuousClock.Instant
    }

    /// The rules a request was let in by.
    struct LetInBy {
        let access: DeviceHttp.Access
        let key: String
    }

    /// The sockets of a server, one for each network, all on the same port.
    final class Listening {
        let places: [DeviceHttpPlace]
        let port: UInt16
        fileprivate let listeners: [NWListener]
        fileprivate(set) var stands = true

        init(places: [DeviceHttpPlace], port: UInt16, listeners: [NWListener]) {
            self.places = places
            self.port = port
            self.listeners = listeners
        }
    }

    private enum Standing: Equatable {
        case listens
        case waits(DeviceHttp.Reason)
        case ended
    }

    let app: String
    let servers: DeviceHttpServers
    private weak var outside: DeviceHttpOutside?

    private(set) var wish: DeviceHttp.Wish?
    private var isOnScreen: Bool
    private var places: [DeviceHttpPlace] = []
    private var listening: Listening?
    /// The sockets closed last, until they are.
    private var closing: [Task<Void, Never>] = []
    private var settling: Task<Void, Never>?
    private var looking: Task<Void, Never>?
    /// No port could be had.
    private var failed = false
    private var ended = false
    /// Whether the App's grant stands could not be learned for a while.
    private var unconfirmed = false
    private var handed: [String: Handed] = [:]
    /// How often the App said something.
    private var words = 0
    private var told = DeviceHttp.State()

    init(app: String, servers: DeviceHttpServers, outside: DeviceHttpOutside) {
        self.app = app
        self.servers = servers
        self.outside = outside
        isOnScreen = outside.isOnScreen
    }

    // MARK: - What the App and the device ask for

    /// Starts it, or gives the running one other options; the state once it
    /// listens where it can. A failed one changes nothing but that a server
    /// without a port ends.
    func start(_ wish: DeviceHttp.Wish) async throws -> DeviceHttp.State {
        guard !ended else { throw CancellationError() }
        _ = try servers.keys.key(app)
        let before = self.wish
        self.wish = wish
        places = servers.networks.places
        failed = false
        // Other rules, or another port: what is open is not what was asked
        // for.
        if before?.access != wish.access || wish.port.map({ $0 != listening?.port }) ?? false { pause() }
        look()
        lookAgain()
        await settle()
        guard !failed else {
            stop()
            throw NoPort()
        }
        return said
    }

    /// Ends it at once, and tells the App.
    func stop() {
        guard wish != nil else { return }
        wish = nil
        close()
        tell()
    }

    /// The App's session is gone, and with it the server for good.
    func end() {
        ended = true
        wish = nil
        close()
    }

    /// Whether others can reach it now.
    var isOpen: Bool { listening != nil }

    /// Whether the App's grant is known to stand. Until it is, nobody is let
    /// in, but nothing has ended.
    func set(confirmed: Bool) {
        guard unconfirmed == confirmed else { return }
        unconfirmed = !confirmed
        reconsider()
    }

    /// The App said something: its engine runs.
    func heard() { words += 1 }

    /// A new key: who has the link of before is let in no more.
    func renew() throws -> DeviceHttp.State {
        try servers.keys.renew(app)
        told = said
        return told
    }

    /// The App may be on screen now, or have left it.
    func look() {
        let now = outside?.isOnScreen ?? false
        guard now != isOnScreen else { return }
        isOnScreen = now
        if now { failed = false }
        reconsider()
    }

    /// This device may be in other networks now.
    func networkChanged() {
        let now = servers.networks.places
        guard now != places else { return }
        places = now
        failed = false
        reconsider()
    }

    // MARK: - Requests

    /// Calls `then` once the server may take a request
    /// (`DeviceHttpOutside.whenSure`).
    func whenSure(_ then: @escaping () -> Void) { outside?.whenSure(then) }

    /// Hands the App a request that `listening` let in. `answered` gets its
    /// answer, or nil when it or its server is gone. Returns the request's
    /// id; throws `DeviceHttp.Refused`.
    func ask(
        _ request: DeviceHttp.LetIn, body: Data, from: DeviceHttpIP, letInBy: LetInBy, by listening: Listening,
        answered: @escaping (DeviceHttp.Answer?) -> Void
    ) throws -> String {
        look()
        let now = ContinuousClock.now
        handed = handed.filter { $0.value.at.duration(to: now) < .seconds(servers.times.work) }
        // What let it in may have ended while the body came in, though the
        // server listens again by other rules.
        guard listening.stands, handed.count < DeviceHttp.maxHanded, let outside else {
            throw DeviceHttp.Refused(status: 503)
        }
        // Or the link was renewed.
        guard letInBy.access == .open || letInBy.key == servers.keys.known(app) else {
            throw DeviceHttp.Refused(status: 401)
        }
        let id = UUID().uuidString.lowercased()
        handed[id] = Handed(waits: answered, at: now)
        let text = String(data: body, encoding: .utf8)
        outside.request([
            "requestId": id, "method": request.method, "path": request.path, "query": request.query,
            "headers": request.headers, "body": text ?? body.base64EncodedString(),
            "encoding": text == nil ? "base64" : "utf8", "from": from.description, "access": letInBy.access.rawValue,
        ])
        return id
    }

    /// The App's answer to request `id`, with which it is done; whether
    /// somebody still waited for it.
    func respond(_ id: String, _ answer: DeviceHttp.Answer) -> Bool {
        guard let waits = handed.removeValue(forKey: id)?.waits else { return false }
        waits(answer)
        return true
    }

    /// The App gave no answer that can be sent to request `id`.
    func refuse(_ id: String) { _ = respond(id, .init(status: 500, headers: [], body: Data())) }

    /// Nobody waits for the answer to request `id` any more, if anyone did:
    /// the App hears it, and has to show that it runs.
    func leave(_ id: String) {
        guard handed[id]?.waits != nil else { return }
        handed[id]?.waits = nil
        outside?.left(id)
        expectWord()
    }

    /// Whoever waited is gone, and the App knows: an engine that runs says
    /// something then.
    private func expectWord() {
        let before = words
        let time = servers.times.silent
        Task { [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(time * 1_000_000_000))
            guard let self, wish != nil, words == before else { return }
            outside?.silent()
        }
    }

    // MARK: - The state

    private var standing: Standing {
        guard wish != nil else { return .ended }
        if unconfirmed { return .waits(.unconfirmed) }
        if places.isEmpty { return .waits(.noNetwork) }
        return isOnScreen ? .listens : .waits(.offScreen)
    }

    private var reason: DeviceHttp.Reason? {
        switch standing {
        case .waits(let reason): return reason
        case .listens: return failed ? .noPort : nil
        case .ended: return nil
        }
    }

    /// Its state, as the App hears it.
    var said: DeviceHttp.State {
        guard let wish else { return .init() }
        var state = DeviceHttp.State(running: true, reason: reason)
        guard state.reason == nil, let listening else { return state }
        state.port = listening.port
        state.addresses = listening.places.map { DeviceHttp.Address(ip: $0.address, port: listening.port).origin }
        let key = wish.access == .link ? servers.keys.known(app) : nil
        state.link = state.addresses.first.map { address in
            key.map { "\(address)/?\(DeviceHttp.key)=\($0)" } ?? "\(address)/"
        }
        return state
    }

    /// Tells the App its state, unless it knows.
    private func tell() {
        let now = said
        guard !ended, told != now else { return }
        told = now
        outside?.changed(now)
    }

    /// Whether what listens is what should.
    private var isSettled: Bool {
        guard standing == .listens else { return listening == nil }
        return listening.map { $0.places == places } ?? failed
    }

    // MARK: - The sockets

    /// Nothing listens from now on, and nobody waits for an answer; whether
    /// anyone did.
    @discardableResult
    private func close() -> Bool {
        var waited = false
        let was = listening
        listening = nil
        was?.stands = false
        for (id, one) in handed {
            guard let waits = one.waits else { continue }
            handed[id]?.waits = nil
            waited = true
            outside?.left(id)
            waits(nil)
        }
        guard let was else { return waited }
        servers.connections.close(of: was)
        closing += was.listeners.map(Self.close)
        outside?.listens(false)
        return waited
    }

    /// `close` for a server that goes on, if the App still runs.
    private func pause() { if close() { expectWord() } }

    /// Closes at once what should not listen, and has the rest opened.
    private func reconsider() {
        if !isSettled { pause() }
        if isSettled { tell() } else { Task { await settle() } }
    }

    /// Opens the sockets the state asks for, as long as it asks for others.
    private func settle() async {
        if settling == nil { settling = Task { await open() } }
        await settling?.value
    }

    private func open() async {
        while !isSettled {
            pause()
            let (places, wished, closed) = (places, wish?.port, closing)
            closing = []
            // The port they had is free then.
            for socket in closed { await socket.value }
            let opened = await Self.listen(places, [wished, servers.keys.port(app)].compactMap { $0 })
            // It ended, moved or was asked for another port meanwhile: these
            // are not the ones.
            guard standing == .listens, self.places == places, wish?.port == wished,
                opened?.listeners.allSatisfy({ $0.state == .ready }) ?? true
            else {
                closing += opened?.listeners.map(Self.close) ?? []
                continue
            }
            guard let opened else {
                Self.log.error("no port is free for the server of an App")
                failed = true
                continue
            }
            servers.keys.keep(port: opened.port, of: app)
            listening = opened
            for (listener, place) in zip(opened.listeners, places) { accept(listener, place, opened) }
            outside?.listens(true)
        }
        // Nothing waits between the last look and this.
        settling = nil
        tell()
    }

    /// A socket in each of `places`, all on one port: the first of `ports`
    /// that is free everywhere, or any other.
    private static func listen(_ places: [DeviceHttpPlace], _ ports: [UInt16]) async -> Listening? {
        // The system's pick for one network may be taken in another.
        for wish in ports + Array(repeating: 0, count: 5) {
            var port = wish
            var listeners: [NWListener] = []
            for place in places {
                guard let listener = await listen(place.address, port), let its = listener.port else { break }
                port = its.rawValue
                listeners.append(listener)
            }
            if !places.isEmpty, listeners.count == places.count {
                return Listening(places: places, port: port, listeners: listeners)
            }
            for listener in listeners { await close(listener).value }
        }
        return nil
    }

    /// One socket; nil when the port is not free. The system gives a port
    /// that a program listens on to nobody else, whatever address it has, and
    /// one of ours that ended at once, also while it waits for connections
    /// of before.
    private static func listen(_ address: DeviceHttpIP, _ port: UInt16) async -> NWListener? {
        let parameters = NWParameters.tcp
        parameters.requiredLocalEndpoint = .hostPort(
            host: .ipv4(address.address), port: NWEndpoint.Port(rawValue: port) ?? .any)
        guard let listener = try? NWListener(using: parameters) else { return nil }
        // It needs one to start; `accept` sets the right one.
        listener.newConnectionHandler = { $0.cancel() }
        let ready = await withCheckedContinuation { (told: CheckedContinuation<Bool, Never>) in
            listener.stateUpdateHandler = { [weak listener] state in
                switch state {
                case .setup: return
                case .ready: told.resume(returning: true)
                // Waiting: the address is not this device's any more.
                default: told.resume(returning: false)
                }
                listener?.stateUpdateHandler = nil
            }
            listener.start(queue: .main)
        }
        if !ready { listener.cancel() }
        return ready ? listener : nil
    }

    private static func close(_ listener: NWListener) -> Task<Void, Never> {
        listener.newConnectionHandler = { $0.cancel() }
        let closed = AsyncStream<Void> { closed in
            listener.stateUpdateHandler = { if case .cancelled = $0 { closed.finish() } }
            // One that failed says no more.
            if case .cancelled = listener.state { closed.finish() }
            listener.cancel()
        }
        return Task { for await _ in closed {} }
    }

    private func accept(_ listener: NWListener, _ place: DeviceHttpPlace, _ listening: Listening) {
        let at = DeviceHttp.Address(ip: place.address, port: listening.port)
        listener.newConnectionHandler = { [weak self] connection in
            MainActor.assumeIsolated {
                // Near only. Who is not gets no answer at all.
                guard let self, listening.stands, case .hostPort(.ipv4(let from), _) = connection.endpoint,
                    place.isNear(DeviceHttpIP(from))
                else { return connection.forceCancel() }
                self.look()
                self.serve(DeviceHttpSocket(connection), from: DeviceHttpIP(from), at: at, by: listening)
            }
        }
        // The system took it: the app was suspended, or the network is gone.
        listener.stateUpdateHandler = { [weak self] state in
            MainActor.assumeIsolated {
                switch state {
                case .failed, .waiting, .cancelled:
                    guard let self, listening.stands else { return }
                    Self.log.info("the socket of an App's server closed")
                    self.pause()
                    self.places = self.servers.networks.places
                    self.reconsider()
                default: return
                }
            }
        }
    }

    /// Answers the request of one connection.
    func serve(_ stream: DeviceHttpStream, from: DeviceHttpIP, at: DeviceHttp.Address, by listening: Listening) {
        guard listening.stands else { return stream.close() }
        guard servers.connections.hasRoom(for: from) else { return DeviceHttpConnection.refuse(stream) }
        servers.connections.start(
            DeviceHttpConnection(
                stream, from: from, at: at, server: self, connections: servers.connections, listening: listening,
                times: servers.times))
    }

    /// Judges a request that `listening` took, by the rules of now.
    func judge(_ head: DeviceHttp.Head, at: DeviceHttp.Address, by listening: Listening) throws
        -> (judged: DeviceHttp.Judged, by: LetInBy)
    {
        guard listening.stands, let wish, let key = servers.keys.known(app) else {
            throw DeviceHttp.Refused(status: 503)
        }
        return (try DeviceHttp.judge(head, at: at, access: wish.access, key: key), LetInBy(access: wish.access, key: key))
    }

    /// Looks again and again while there is a server.
    private func lookAgain() {
        guard looking == nil else { return }
        let time = servers.times.look
        looking = Task { [weak self] in
            while true {
                try? await Task.sleep(nanoseconds: UInt64(time * 1_000_000_000))
                guard let self else { return }
                guard wish != nil else {
                    looking = nil
                    return
                }
                look()
            }
        }
    }
}
