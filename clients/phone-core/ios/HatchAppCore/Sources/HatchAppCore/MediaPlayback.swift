import Foundation

/// The `media` capability's player (`docs/media.md`).
public enum Media {
    /// The capability's id in the platform's catalog.
    public static let capability = "media"
    /// Tells the App's own engines what it plays (`{ state }`).
    public static let event = "hatch.native.media.changed"
    /// The native component that shows the video's picture.
    public static let view = "HatchMediaView"
    /// The most `play`s of one App in a minute.
    public static let playsPerMinute = 30
    /// The largest artwork, in bytes.
    public static let artworkLimit = 2 * 1024 * 1024

    /// Why an item failed, or its App plays no more (`state.error`).
    public enum Failure: String, Sendable, Equatable {
        case network, unavailable, unauthorized
        case notAllowed = "not_allowed"
        case notFound = "not_found"
        case unsupportedSource = "unsupported_source"
        case failed, replaced

        /// For the status a file was answered with.
        public init(status: Int) {
            switch status {
            case 401: self = .unauthorized
            case 403: self = .notAllowed
            case 404, 410: self = .notFound
            default: self = status >= 500 ? .unavailable : .failed
            }
        }
    }
}

/// One item of a queue, its addresses checked.
public struct MediaItem: Equatable, Sendable {
    public let id: String
    public let title: String
    public let artist: String?
    public let album: String?
    public let video: Bool
    /// How long the App says it is.
    public let seconds: Double?
    public let source: MediaRequest
    public let artwork: MediaRequest?
}

/// The arguments of `play`, checked.
public struct MediaQueue: Equatable, Sendable {
    public static let limit = 100
    public static let rates = 0.5...2.0
    /// The longest `id` and `title`, in Unicode code points.
    static let textLimit = 200

    public let items: [MediaItem]
    public let index: Int
    public let seconds: Double
    public let rate: Double

    /// Throws a `PlatformError` with the code the App gets.
    public init(_ args: [String: Any], addresses: MediaAddresses) throws {
        guard let list = args["items"] as? [Any], (1...Self.limit).contains(list.count) else {
            throw Self.invalid("play needs { items }, a list of 1 to \(Self.limit).")
        }
        var items: [MediaItem] = []
        var ids: Set<String> = []
        for (index, entry) in list.enumerated() {
            let item = try Self.item(entry, "items[\(index)]", addresses)
            guard ids.insert(item.id).inserted else { throw Self.invalid("The id of items[\(index)] is there twice.") }
            items.append(item)
        }
        var index = 0
        var seconds = 0.0
        if let value = args["start"], !(value is NSNull) {
            guard let start = value as? [String: Any] else { throw Self.invalid("start must be { id?, seconds? }.") }
            if let id = start["id"] {
                guard let found = items.firstIndex(where: { $0.id == id as? String }) else {
                    throw Self.invalid("start.id names no item of the queue.")
                }
                index = found
            }
            if let value = start["seconds"] {
                guard let number = Self.number(value), number >= 0 else {
                    throw Self.invalid("start.seconds must be 0 or more.")
                }
                seconds = number
            }
        }
        self.items = items
        self.index = index
        self.seconds = seconds
        rate = try args["rate"].map(Self.rate) ?? 1
    }

    /// The argument of `seek`.
    public static func seconds(_ value: Any?) throws -> Double {
        guard let seconds = number(value), seconds >= 0 else { throw invalid("seek needs { seconds }, 0 or more.") }
        return seconds
    }

    /// A rate, as `play` and `setRate` take it.
    public static func rate(_ value: Any?) throws -> Double {
        guard let rate = number(value), rates.contains(rate) else { throw invalid("rate must be 0.5 to 2.") }
        return rate
    }

    private static func item(_ value: Any, _ name: String, _ addresses: MediaAddresses) throws -> MediaItem {
        guard let item = value as? [String: Any] else { throw invalid("\(name) must be an object.") }
        func text(_ key: String) throws -> String {
            guard let text = item[key] as? String, (1...textLimit).contains(text.unicodeScalars.count) else {
                throw invalid("\(name).\(key) must have 1 to \(textLimit) characters.")
            }
            return text
        }
        func checked(_ key: String, _ use: MediaAddresses.Use) throws -> MediaRequest? {
            guard let value = item[key] else { return nil }
            guard let address = value as? String, let request = addresses.request(address, as: use) else {
                throw invalid("\(name).\(key) is no address the player may use.")
            }
            return request
        }
        let id = try text("id")
        let title = try text("title")
        let kind = item["kind"]
        guard kind == nil || kind as? String == "audio" || kind as? String == "video" else {
            throw invalid("\(name).kind must be audio or video.")
        }
        let seconds = try item["seconds"].map { value -> Double in
            guard let number = number(value), number >= 0 else { throw invalid("\(name).seconds must be 0 or more.") }
            return number
        }
        let artwork = try checked("artwork", .artwork)
        guard (item["path"] == nil) != (item["url"] == nil), let source = try checked("path", .path) ?? checked("url", .url)
        else { throw invalid("\(name) needs either path or url.") }
        let path = URLComponents(url: source.url, resolvingAgainstBaseURL: true)?.path ?? ""
        guard !path.lowercased().hasSuffix(".m3u8") else {
            throw PlatformError(code: Media.Failure.unsupportedSource.rawValue, message: "\(name): HLS does not play here.")
        }
        return MediaItem(
            id: id, title: title, artist: item["artist"] as? String, album: item["album"] as? String,
            video: kind as? String == "video", seconds: seconds, source: source, artwork: artwork)
    }

    private static func number(_ value: Any?) -> Double? {
        guard let value, !JSON.isBool(value), let number = (value as? NSNumber)?.doubleValue, number.isFinite else {
            return nil
        }
        return number
    }

    private static func invalid(_ message: String) -> PlatformError {
        PlatformError(code: "invalid_argument", message: message)
    }
}

/// A queue under way: what the App and the system's controls ask for, and
/// what the device's player reports, decided here
/// (`clients/phone-core/fixtures/media/player.json`, `moves`).
public struct MediaPlayback: Equatable, Sendable {
    public enum Status: String, Sendable {
        case loading, playing, paused, ended, failed
    }

    /// What the device's player has to do for a move.
    public enum Effect: Equatable, Sendable {
        case none
        /// Load the item at `index`, from `seconds`; play it unless `paused`.
        case load
        case play, pause, seek, rate
    }

    /// `previous` within this much of an item goes to the one before.
    static let start = 3.0

    public let items: [MediaItem]
    public private(set) var index: Int
    public private(set) var status = Status.loading
    public private(set) var seconds: Double
    /// Nil until the device knows.
    public private(set) var duration: Double?
    public private(set) var rate: Double
    public private(set) var error: Media.Failure?

    public init(_ queue: MediaQueue) {
        items = queue.items
        index = queue.index
        seconds = queue.seconds
        rate = queue.rate
    }

    public var item: MediaItem { items[index] }
    public var hasNext: Bool { index < items.count - 1 }
    /// The device's, or what the App said until then.
    private var length: Double? { duration ?? item.seconds }

    // MARK: - Asked for

    public mutating func pause() -> Effect {
        guard status == .playing || status == .loading else { return .none }
        status = .paused
        return .pause
    }

    public mutating func resume() -> Effect {
        switch status {
        case .playing, .loading: return .none
        case .ended: return load(0)
        case .failed: return load(index, from: seconds)
        case .paused:
            status = .loading
            return .play
        }
    }

    public mutating func next() -> Effect { hasNext ? load(index + 1) : .none }

    public mutating func previous() -> Effect {
        switch status {
        case .ended: return load(index)
        case .failed: return load(max(0, index - 1))
        case .loading, .playing, .paused:
            if seconds <= Self.start, index > 0 { return load(index - 1) }
            return seek(to: 0)
        }
    }

    public mutating func seek(to target: Double) -> Effect {
        seconds = min(max(0, target), length ?? .infinity)
        // A failed item has nothing loaded: this is where it tries again.
        if status == .failed { return .none }
        if status == .ended { status = .paused }
        return .seek
    }

    public mutating func setRate(_ rate: Double) -> Effect {
        self.rate = rate
        return .rate
    }

    // MARK: - Reported by the device's player

    /// Sound comes, or stands still until more is loaded.
    public mutating func moves(_ moves: Bool) {
        guard status == .loading || status == .playing else { return }
        status = moves ? .playing : .loading
    }

    public mutating func at(_ seconds: Double, of duration: Double?) {
        if let duration, duration.isFinite, duration > 0 { self.duration = duration }
        guard status != .ended, status != .failed, seconds.isFinite else { return }
        self.seconds = min(max(0, seconds), self.duration ?? .infinity)
    }

    public mutating func itemEnded() -> Effect {
        guard status != .ended, status != .failed else { return .none }
        if hasNext { return load(index + 1) }
        status = .ended
        if let length { seconds = length }
        return .none
    }

    public mutating func itemFailed(_ failure: Media.Failure) {
        guard status != .ended else { return }
        status = .failed
        error = failure
    }

    /// Another App plays now: what this one hears last.
    public mutating func replaced() {
        status = .paused
        error = .replaced
    }

    private mutating func load(_ index: Int, from seconds: Double = 0) -> Effect {
        status = status == .paused ? .paused : .loading
        if index != self.index { duration = nil }
        self.index = index
        self.seconds = seconds
        error = nil
        return .load
    }

    /// `MediaState` of `@hatch/app/native/media`.
    public var json: [String: Any] {
        [
            "status": status.rawValue, "itemId": item.id, "index": index, "seconds": seconds,
            "duration": duration ?? NSNull(), "rate": rate, "error": error?.rawValue ?? NSNull(),
        ]
    }
}
