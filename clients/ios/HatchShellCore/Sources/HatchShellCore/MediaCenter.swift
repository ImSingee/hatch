import Foundation
import HatchAppCore
import OSLog

/// A signed-in account of an instance: its token, and its own directory.
public struct MediaAccount: Equatable, Sendable {
    public let token: String
    public let directory: URL

    public init(token: String, directory: URL) {
        self.token = token
        self.directory = directory
    }
}

/// What an instance says of an App's `media` grant.
public enum MediaGrant: Sendable {
    case held
    /// Its definite answer: the grant or the App is gone.
    case gone
    /// It did not answer, or not as Hatch does.
    case unknown

    /// What `describe`, which has `seconds`, says of the App. `refused` runs
    /// when the instance refused the session.
    public static func ask(
        within seconds: TimeInterval, refused: @MainActor () -> Void,
        describe: @escaping @Sendable () async throws -> AppDescription
    ) async -> MediaGrant {
        do {
            let app = try await HatchShellCore.within(seconds) { try await describe() }
            return !app.archived && app.nativeGrants.holds(Media.capability) ? .held : .gone
        } catch let error as PlatformError {
            if error.code == "unauthenticated" { await refused() }
            // A proxy's answer is no word on the App.
            let gone = ["not_found", "permission_denied"].contains(error.code) || error.publicCode == "APP_ARCHIVED"
            return error.fromPlatform && gone ? .gone : .unknown
        } catch {
            return .unknown
        }
    }
}

/// What the player asks of the app.
@MainActor
public protocol MediaApps: AnyObject {
    /// Nil once the session on `origin` ended.
    func mediaAccount(_ origin: String) -> MediaAccount?
    func mediaGrant(_ origin: String, appId: String) async -> MediaGrant
    /// A file was refused `token` with HTTP 401. The App's own backend may
    /// have said so: the app asks the instance whether the session ended.
    func mediaRefused(_ origin: String, token: String)
    /// Whether the player loads now: the app stays awake until it is done.
    func mediaLoads(_ loads: Bool)
}

/// What the device's player loads.
public struct MediaLoad: Sendable {
    public let request: MediaRequest
    public let addresses: MediaAddresses
    /// Sent with the requests that may have it, and with no other.
    public let token: String
    public var seconds: Double
    public var rate: Double
    public var plays: Bool
}

/// What the device's player tells of the item it has loaded.
public enum MediaReport: Equatable, Sendable {
    /// Sound comes, or stands still until more is loaded.
    case moves(Bool)
    /// How long it is, or where it is after a seek, became known.
    case measured
    /// The system paused it (the headphones were unplugged).
    case paused
    /// It went on by itself with what the system had paused.
    case resumed
    /// A call, or another app's sound, paused it.
    case interrupted
    case interruptionEnded(resumes: Bool)
    case ended
    /// `tokenRefused`: a 401 to a request that had the session's token.
    case failed(Media.Failure, tokenRefused: Bool)
}

/// The device's one player.
@MainActor
public protocol MediaDevice: AnyObject {
    var report: (MediaReport) -> Void { get set }
    /// Takes the place of what it had loaded.
    func load(_ load: MediaLoad)
    func play()
    func pause()
    func seek(to seconds: Double)
    func setRate(_ rate: Double)
    /// Nil while it has none, also until a seek got to its place.
    var position: (seconds: Double, duration: Double?)? { get }
    /// Forgets the item; the next is about to be loaded.
    func unload()
    /// Forgets the item and gives the sound back to other apps.
    func stop()
}

/// What the system's controls show.
public struct MediaShown: Equatable, Sendable {
    public let title: String
    public let artist: String?
    public let album: String?
    public let artwork: Data?
    public let video: Bool
    public let plays: Bool
    public let seconds: Double
    public let duration: Double?
    public let rate: Double
    /// A queue of one item has 15 second skips in place of next and
    /// previous.
    public let queue: Bool
    public let hasNext: Bool
}

/// What the user does in the system's controls.
public enum MediaCommand: Equatable, Sendable {
    case play, pause, toggle, next, previous
    case seek(Double)
    case skip(Double)
}

/// The lock screen, Control Center and the headphones' buttons.
@MainActor
public protocol MediaControls: AnyObject {
    var command: (MediaCommand) -> Void { get set }
    func show(_ shown: MediaShown?)
}

/// A place for the video's picture, in an engine of its App.
@MainActor
public protocol MediaPicture: AnyObject {
    func show(_ shows: Bool)
}

/// The player of the `media` capability (`docs/media.md`): one queue for the
/// whole device, of one App on one instance and account. It outlives the
/// App's engine, and ends with the session, the grant or the user.
@MainActor
public final class MediaCenter {
    nonisolated private static let log = Logger(subsystem: "app.hatch.mobile", category: "media")
    /// How often the position is written down while it plays, in seconds:
    /// the app may end without a word.
    static let saveEvery = 10

    /// An App on one instance, for one account.
    struct Owner: Hashable {
        let origin: String
        let directory: URL
        let appId: String
    }

    private struct Question: Hashable {
        let owner: Owner
        let token: String
    }

    /// Where an App's last queue stopped (`status().last`).
    struct Last: Codable, Equatable {
        let itemId: String
        let seconds: Double
        let at: Int
    }

    private struct Queue {
        let owner: Owner
        let token: String
        let addresses: MediaAddresses
        var playback: MediaPlayback
        /// The load under way or done; artwork of an older one is dropped.
        var load = UUID()
        /// The grant is asked for; the device has nothing yet.
        var waits = true
        var artwork: Data?
        /// When the system paused it, if nothing else did since.
        var systemPausedAt: Int?
        var interrupted = false
    }

    private final class WeakCalls {
        weak var calls: MediaCalls?
        init(_ calls: MediaCalls) { self.calls = calls }
    }
    private final class WeakPicture {
        weak var picture: MediaPicture?
        let owner: Owner
        init(_ picture: MediaPicture, _ owner: Owner) {
            self.picture = picture
            self.owner = owner
        }
    }

    private unowned let apps: MediaApps
    private let device: MediaDevice
    private let controls: MediaControls
    private let transport: HTTPTransport
    private let now: () -> Int
    private let sleep: @Sendable (TimeInterval) async throws -> Void
    private var queue: Queue?
    private var engines: [WeakCalls] = []
    private var pictures: [WeakPicture] = []
    private var plays: [Owner: [Int]] = [:]
    /// The sessions of an App whose grant is being asked for.
    private var asked: Set<Question> = []
    private var artwork: Task<Void, Never>?
    private var clock: Task<Void, Never>?

    public init(
        apps: MediaApps, device: MediaDevice, controls: MediaControls, transport: HTTPTransport,
        now: @escaping () -> Int = { Int(Date().timeIntervalSince1970 * 1000) },
        sleep: @escaping @Sendable (TimeInterval) async throws -> Void = {
            try await Task.sleep(nanoseconds: UInt64($0 * 1_000_000_000))
        }
    ) {
        self.apps = apps
        self.device = device
        self.controls = controls
        self.transport = transport
        self.now = now
        self.sleep = sleep
        device.report = { [weak self] in self?.reported($0) }
        controls.command = { [weak self] in self?.commanded($0) }
    }

    // MARK: - An App's calls

    /// The App `appId` on `origin` as the session `token` runs it; nil once
    /// that session ended.
    func owner(_ origin: String, token: String, appId: String) -> Owner? {
        guard let account = apps.mediaAccount(origin), account.token == token else { return nil }
        return Owner(origin: origin, directory: account.directory, appId: appId)
    }

    func add(_ calls: MediaCalls) {
        engines.removeAll { $0.calls == nil }
        engines.append(WeakCalls(calls))
    }

    /// Shows the picture in `picture` while the App plays a video.
    func add(_ picture: MediaPicture, for owner: Owner) {
        pictures.removeAll { $0.picture == nil }
        pictures.append(WeakPicture(picture, owner))
        showPictures()
    }

    func play(_ owner: Owner, token: String, _ args: [String: Any]) throws -> [String: Any]? {
        guard let origin = URL(string: owner.origin), let addresses = MediaAddresses(origin: origin, appId: owner.appId)
        else { throw PlatformError(code: "invalid_argument", message: "Not an App of an instance.") }
        let next = MediaPlayback(try MediaQueue(args, addresses: addresses))
        let at = now()
        let recent = (plays[owner] ?? []).filter { at - $0 < 60_000 }
        guard recent.count < Media.playsPerMinute else {
            throw PlatformError(
                code: "too_many", message: "An App may start to play \(Media.playsPerMinute) times a minute.")
        }
        plays[owner] = recent + [at]
        if let queue, queue.owner != owner { replace(queue) }
        queue = Queue(owner: owner, token: token, addresses: addresses, playback: next)
        load()
        changed()
        return state(owner)
    }

    func command(_ owner: Owner, _ move: (inout MediaPlayback) -> MediaPlayback.Effect) -> [String: Any]? {
        guard queue?.owner == owner else { return nil }
        perform(move)
        return state(owner)
    }

    /// Ends what the App plays, as its user closes it: for one whose engine
    /// has no `MediaCalls`.
    public func closes(_ origin: String, token: String, appId: String) -> @MainActor () -> Void {
        guard let owner = owner(origin, token: token, appId: appId) else { return {} }
        return { [self] in stop(owner) }
    }

    /// The App stopped it, or the user closed the App.
    func stop(_ owner: Owner) {
        guard queue?.owner == owner else { return }
        readPosition()
        save()
        clear()
    }

    func status(_ owner: Owner) -> [String: Any] {
        let playback = state(owner)
        let last = playback == nil ? read(owner.directory)[owner.appId] : nil
        return [
            "ok": true, "playback": playback ?? NSNull(),
            "last": last.map { ["itemId": $0.itemId, "seconds": $0.seconds, "at": $0.at] as [String: Any] }
                ?? NSNull(),
        ]
    }

    /// What the App plays now; nil when it plays nothing, also while another
    /// does.
    private func state(_ owner: Owner) -> [String: Any]? {
        guard queue?.owner == owner else { return nil }
        readPosition()
        return queue?.playback.json
    }

    // MARK: - What ends it

    /// The sessions of these accounts on `origin` ended (a sign-out, or the
    /// instance said so): their queue stops, and what it left goes.
    public func ended(_ origin: String, accounts: [URL]) {
        if let owner = queue?.owner, owner.origin == origin, accounts.contains(owner.directory) { clear() }
        for directory in accounts { try? FileManager.default.removeItem(at: Self.file(directory)) }
    }

    /// Another App plays.
    private func replace(_ queue: Queue) {
        readPosition()
        save()
        var playback = self.queue?.playback ?? queue.playback
        playback.replaced()
        tell(queue.owner, playback.json)
        clear()
    }

    /// Nothing plays. The App hears of it.
    private func clear() {
        guard let owner = queue?.owner else { return }
        queue = nil
        artwork?.cancel()
        artwork = nil
        clock?.cancel()
        clock = nil
        device.stop()
        controls.show(nil)
        apps.mediaLoads(false)
        showPictures()
        tell(owner, nil)
    }

    // MARK: - Playing

    private func perform(_ move: (inout MediaPlayback) -> MediaPlayback.Effect) {
        guard queue != nil else { return }
        readPosition()
        let before = queue!.playback
        let effect = move(&queue!.playback)
        queue!.systemPausedAt = nil
        queue!.interrupted = false
        apply(effect)
        if queue?.playback != before || effect != .none { changed() }
    }

    private func apply(_ effect: MediaPlayback.Effect) {
        if effect == .load { return load() }
        // Until the grant is confirmed the device has no item: what it then
        // loads is what the queue says by that time.
        guard let queue, !queue.waits else { return }
        switch effect {
        case .none, .load: break
        case .play: device.play()
        case .pause: device.pause()
        case .seek: device.seek(to: queue.playback.seconds)
        case .rate: device.setRate(queue.playback.rate)
        }
    }

    /// Loads the queue's item, once the App may still play: its webhook does
    /// not know of the grant.
    private func load() {
        device.unload()
        let id = UUID()
        let previous = queue?.artwork
        queue?.load = id
        queue?.waits = true
        // The same picture is not loaded again for each item of an album.
        let keepsArtwork = previous != nil && shownArtwork == queue?.playback.item.artwork
        queue?.artwork = keepsArtwork ? previous : nil
        artwork?.cancel()
        artwork = nil
        // One question at a time: its answer serves whichever item the queue
        // is at by then, however often the App moved on.
        guard let question = queue.map({ Question(owner: $0.owner, token: $0.token) }),
            asked.insert(question).inserted
        else { return }
        let owner = question.owner
        Task {
            let grant = await apps.mediaGrant(owner.origin, appId: owner.appId)
            asked.remove(question)
            guard let queue, queue.owner == owner, queue.token == question.token, queue.waits else { return }
            guard grant != .gone else { return refuse(owner) }
            self.queue!.waits = false
            let playback = queue.playback
            device.load(
                MediaLoad(
                    request: playback.item.source, addresses: queue.addresses, token: queue.token,
                    seconds: playback.seconds, rate: playback.rate, plays: playback.status != .paused))
            if queue.artwork == nil { loadArtwork() }
        }
    }

    /// The grant or the App is gone: so is what it played.
    private func refuse(_ owner: Owner) {
        Self.log.notice("App \(owner.appId, privacy: .public) may no longer play")
        clear()
        edit(owner.directory) { $0[owner.appId] = nil }
    }

    private func reported(_ report: MediaReport) {
        guard let queue else { return }
        switch report {
        // Of the device, whatever it has loaded.
        case .interrupted, .interruptionEnded: break
        default: guard !queue.waits else { return }
        }
        let before = queue.playback
        readPosition()
        switch report {
        case .moves(let moves): self.queue!.playback.moves(moves)
        case .measured: break
        case .paused:
            if self.queue!.playback.pause() != .none { self.queue!.systemPausedAt = now() }
        case .resumed:
            guard queue.playback.status == .paused else { break }
            // It plays already.
            _ = self.queue!.playback.resume()
            self.queue!.systemPausedAt = nil
            self.queue!.interrupted = false
        case .interrupted:
            let paused = self.queue!.playback.pause() != .none
            // The player may stop a moment before the system says why. A
            // pause of another cause, such as headphones unplugged earlier,
            // is not the call's to end.
            let justPaused = queue.systemPausedAt.map { now() - $0 < 1000 } ?? false
            self.queue!.interrupted = paused || justPaused
        case .interruptionEnded(let resumes):
            guard queue.interrupted else { return }
            self.queue!.interrupted = false
            if resumes { return perform { $0.resume() } }
        case .ended: apply(self.queue!.playback.itemEnded())
        case .failed(let failure, let tokenRefused):
            self.queue!.playback.itemFailed(failure)
            if tokenRefused { apps.mediaRefused(queue.owner.origin, token: queue.token) }
        }
        if self.queue?.playback != before { changed() }
    }

    private func readPosition() {
        guard queue?.waits == false, let position = device.position else { return }
        queue!.playback.at(position.seconds, of: position.duration)
    }

    private func commanded(_ command: MediaCommand) {
        switch command {
        case .play: perform { $0.resume() }
        case .pause: perform { $0.pause() }
        case .toggle: perform { $0.status == .playing || $0.status == .loading ? $0.pause() : $0.resume() }
        case .next: perform { $0.next() }
        case .previous: perform { $0.previous() }
        case .seek(let seconds): perform { $0.seek(to: seconds) }
        case .skip(let seconds): perform { $0.seek(to: $0.seconds + seconds) }
        }
    }

    // MARK: - Telling of it

    /// The queue changed: its App, the system's controls and the file with
    /// its place hear of it.
    private func changed() {
        guard let queue else { return }
        tell(queue.owner, queue.playback.json)
        show()
        showPictures()
        save()
        apps.mediaLoads(queue.playback.status == .loading)
        let plays = queue.playback.status == .playing
        if plays, clock == nil {
            clock = Task { [weak self, sleep] in
                var seconds = 0
                while (try? await sleep(1)) != nil, !Task.isCancelled {
                    seconds += 1
                    self?.passed(seconds)
                }
            }
        } else if !plays {
            clock?.cancel()
            clock = nil
        }
    }

    /// One more second played.
    private func passed(_ seconds: Int) {
        guard let owner = queue?.owner, queue?.playback.status == .playing else { return }
        readPosition()
        tell(owner, queue!.playback.json, onScreen: true)
        if seconds % Self.saveEvery == 0 { save() }
    }

    private func tell(_ owner: Owner, _ state: [String: Any]?, onScreen: Bool = false) {
        for engine in engines {
            guard let calls = engine.calls, calls.owner == owner, !onScreen || calls.onScreen() else { continue }
            calls.send(["state": state ?? NSNull()])
        }
    }

    private func show() {
        guard let queue else { return }
        let playback = queue.playback
        controls.show(
            MediaShown(
                title: playback.item.title, artist: playback.item.artist, album: playback.item.album,
                artwork: queue.artwork, video: playback.item.video, plays: playback.status == .playing,
                seconds: playback.seconds, duration: playback.duration ?? playback.item.seconds, rate: playback.rate,
                queue: playback.items.count > 1, hasNext: playback.hasNext))
    }

    private func showPictures() {
        for entry in pictures {
            entry.picture?.show(queue?.owner == entry.owner && queue?.playback.item.video == true)
        }
    }

    // MARK: - Artwork

    /// Loads the item's artwork beside its sound. One that fails is left out.
    private func loadArtwork() {
        guard let queue, let request = queue.playback.item.artwork else { return }
        shownArtwork = nil
        let (load, addresses, token, transport) = (queue.load, queue.addresses, queue.token, transport)
        artwork = Task { [weak self] in
            let data = await Self.fetch(request, addresses: addresses, token: token, transport: transport)
            guard let self, let data, !Task.isCancelled, self.queue?.load == load else { return }
            shownArtwork = request
            self.queue!.artwork = data
            show()
        }
    }

    private var shownArtwork: MediaRequest?

    /// Follows redirects itself: the token goes only where it may.
    nonisolated static func fetch(
        _ first: MediaRequest, addresses: MediaAddresses, token: String, transport: HTTPTransport
    ) async -> Data? {
        var request = first
        while true {
            let answer = try? await transport.send(
                HTTPRequest(
                    method: "GET", url: request.url,
                    headers: request.token ? ["authorization": "Bearer \(token)"] : [:],
                    maxBody: Media.artworkLimit))
            guard let answer else { return nil }
            if (300..<400).contains(answer.status) {
                guard let next = answer.headers["location"].flatMap({ addresses.redirect(of: request, to: $0) })
                else { return nil }
                request = next
                continue
            }
            return answer.status == 200 ? answer.body : nil
        }
    }

    // MARK: - Where it stopped

    private static func file(_ directory: URL) -> URL { directory.appendingPathComponent("media.json") }

    private func read(_ directory: URL) -> [String: Last] {
        guard let data = try? Data(contentsOf: Self.file(directory)) else { return [:] }
        return (try? JSONDecoder().decode([String: Last].self, from: data)) ?? [:]
    }

    private func save() {
        guard let queue else { return }
        let last = Last(itemId: queue.playback.item.id, seconds: queue.playback.seconds, at: now())
        edit(queue.owner.directory) { $0[queue.owner.appId] = last }
    }

    private func edit(_ directory: URL, _ change: (inout [String: Last]) -> Void) {
        var all = read(directory)
        change(&all)
        do {
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            var options: Data.WritingOptions = .atomic
            #if os(iOS)
                // Written with the device locked.
                options.insert(.completeFileProtectionUntilFirstUserAuthentication)
            #endif
            try JSONEncoder().encode(all).write(to: Self.file(directory), options: options)
        } catch {
            Self.log.error("could not save where a queue stopped: \(String(describing: error), privacy: .public)")
        }
    }
}
