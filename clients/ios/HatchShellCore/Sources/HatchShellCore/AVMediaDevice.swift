import AVFoundation
import Combine
import Foundation
import HatchAppCore

/// The device's player on `AVPlayer`.
@MainActor
public final class AVMediaDevice: MediaDevice {
    public var report: (MediaReport) -> Void = { _ in }
    /// What a view shows the picture of; another one after `replacePlayer`.
    @Published public private(set) var player = AVMediaDevice.makePlayer()
    private var broken: AnyCancellable?

    private var loader: MediaLoader?
    private var loaded: MediaLoad?
    private var watches: Set<AnyCancellable> = []
    /// Asked to play: `AVPlayer` may pause itself.
    private var plays = false
    private var rate = 1.0
    /// Where to begin, until the item is ready for it.
    private var start: Double?
    private var seeks = 0
    private var sought: Sought?
    /// The system paused it, and may go on with it.
    private var stopped = false
    private var retryAfter: TimeInterval = 1
    private var stillness = MediaLoader.stillness
    #if os(iOS)
        private var before: AVAudioSession.Category?
        private var session: Set<AnyCancellable> = []
    #endif

    /// The last seek.
    private struct Sought {
        let from: Double
        let to: Double
        let since = ContinuousClock.now
        /// The player was seen at the new place.
        var arrived = false
    }

    public init() {
        watchPlayer()
        #if os(iOS)
            watchSession()
        #endif
    }

    private static func makePlayer() -> AVPlayer {
        let player = AVPlayer()
        player.actionAtItemEnd = .pause
        // Its requests come from here: another device could not make them.
        player.allowsExternalPlayback = false
        // A video's sound goes on without its picture.
        player.audiovisualBackgroundPlaybackPolicy = .continuesIfPossible
        return player
    }

    private func watchPlayer() {
        broken = player.publisher(for: \.status).filter { $0 == .failed }.receive(on: DispatchQueue.main)
            .sink { [weak self] _ in MainActor.assumeIsolated { self?.replacePlayer() } }
    }

    /// An `AVPlayer` that failed, or lost the system's media services, plays
    /// nothing again. What it played fails, and may be tried again.
    func replacePlayer() {
        if let item = player.currentItem { fail(item, .init(failure: .failed)) }
        player = Self.makePlayer()
        watchPlayer()
    }

    convenience init(retryAfter: TimeInterval, stillness: TimeInterval) {
        self.init()
        self.retryAfter = retryAfter
        self.stillness = stillness
    }

    public func load(_ load: MediaLoad) {
        unload()
        let loader = MediaLoader(load, retryAfter: retryAfter, stillness: stillness) { [weak self] loader, why in
            DispatchQueue.main.async { MainActor.assumeIsolated { self?.failed(loader, why) } }
        }
        self.loader = loader
        loaded = load
        plays = load.plays
        rate = load.rate
        start = load.seconds
        let item = AVPlayerItem(asset: loader.asset)
        watch(item)
        player.replaceCurrentItem(with: item)
        if plays { begin() }
    }

    public func play() {
        if lost { return again(from: player.currentTime().seconds, plays: true) }
        plays = true
        stopped = false
        begin()
    }

    /// Takes the sound, and plays once there is something to.
    private func begin() {
        #if os(iOS)
            guard takeSession() else {
                plays = false
                return report(.paused)
            }
        #endif
        if start == nil { player.rate = Float(rate) }
    }

    public func pause() {
        plays = false
        stopped = false
        player.pause()
    }

    public func seek(to seconds: Double) {
        guard start == nil else { return start = seconds }
        if lost { return again(from: seconds, plays: plays) }
        seeks += 1
        sought = Sought(from: player.currentTime().seconds, to: seconds)
        let item = player.currentItem
        player.seek(
            to: CMTime(seconds: seconds, preferredTimescale: 600), toleranceBefore: .zero, toleranceAfter: .zero
        ) { [weak self] _ in
            DispatchQueue.main.async {
                MainActor.assumeIsolated {
                    guard let self, self.player.currentItem === item else { return }
                    self.seeks -= 1
                    if self.seeks == 0 { self.report(.measured) }
                }
            }
        }
    }

    /// The item can be played, but no more of it came: `AVPlayer` plays what
    /// it has and never asks again.
    private var lost: Bool { start == nil && loader?.failure != nil }

    private func again(from seconds: Double, plays: Bool) {
        guard var load = loaded else { return }
        load.seconds = seconds
        load.rate = rate
        load.plays = plays
        self.load(load)
    }

    public func setRate(_ rate: Double) {
        self.rate = rate
        if plays, start == nil { player.rate = Float(rate) }
    }

    public var position: (seconds: Double, duration: Double?)? {
        guard let item = player.currentItem, start == nil else { return nil }
        let (seconds, duration) = (item.currentTime().seconds, item.duration.seconds)
        guard arrived(seconds) else { return nil }
        return (seconds, duration.isFinite ? duration : nil)
    }

    /// `seconds` is no place from before a seek. `AVPlayer` may play from the
    /// new place for many seconds before it says that the seek is done.
    private func arrived(_ seconds: Double) -> Bool {
        guard seeks > 0, let sought else { return true }
        // At the highest rate there is.
        let played = (ContinuousClock.now - sought.since) / Duration.seconds(1) * 2
        func after(_ place: Double) -> Bool { seconds >= place - 0.1 && seconds <= place + played + 0.1 }
        // Where both may be, it is the old one until the new one was seen.
        if after(sought.to), !after(sought.from) { self.sought?.arrived = true }
        return self.sought?.arrived ?? true
    }

    public func unload() {
        watches = []
        player.pause()
        player.replaceCurrentItem(with: nil)
        loader?.close()
        loader = nil
        loaded = nil
        plays = false
        start = nil
        seeks = 0
        sought = nil
        stopped = false
    }

    public func stop() {
        unload()
        #if os(iOS)
            giveSession()
        #endif
    }

    // MARK: - What AVPlayer says

    private func watch(_ item: AVPlayerItem) {
        let center = NotificationCenter.default
        item.publisher(for: \.status).receive(on: DispatchQueue.main).sink { [weak self] status in
            MainActor.assumeIsolated {
                switch status {
                case .readyToPlay: self?.ready(item)
                case .failed: self?.fail(item)
                default: break
                }
            }
        }.store(in: &watches)
        item.publisher(for: \.duration).dropFirst().receive(on: DispatchQueue.main).sink { [weak self] _ in
            MainActor.assumeIsolated { self?.report(.measured) }
        }.store(in: &watches)
        player.publisher(for: \.timeControlStatus).dropFirst().receive(on: DispatchQueue.main).sink { [weak self] status in
            MainActor.assumeIsolated { self?.moved(status, item) }
        }.store(in: &watches)
        center.publisher(for: AVPlayerItem.didPlayToEndTimeNotification, object: item).receive(on: DispatchQueue.main)
            .sink { [weak self] _ in
                MainActor.assumeIsolated {
                    self?.plays = false
                    self?.report(.ended)
                }
            }.store(in: &watches)
        center.publisher(for: AVPlayerItem.failedToPlayToEndTimeNotification, object: item)
            .receive(on: DispatchQueue.main).sink { [weak self] _ in
                MainActor.assumeIsolated { self?.fail(item) }
            }.store(in: &watches)
    }

    /// The item can be played: from where the queue said, then with sound.
    private func ready(_ item: AVPlayerItem) {
        guard let start else { return }
        self.start = nil
        if start > 0 { seek(to: start) }
        report(.measured)
        if plays { player.rate = Float(rate) }
    }

    private func moved(_ status: AVPlayer.TimeControlStatus, _ item: AVPlayerItem) {
        switch status {
        case .playing:
            // What it told a moment ago may be over.
            if stopped, player.timeControlStatus == .playing {
                stopped = false
                plays = true
                report(.resumed)
            }
            report(.moves(true))
        case .waitingToPlayAtSpecifiedRate:
            report(.moves(false))
            checkFailure()
        case .paused:
            // At its end, on a failure and before it is ready `AVPlayer`
            // stands still by itself, and says so in another way.
            guard plays, start == nil, item.status == .readyToPlay, item.error == nil else { return }
            // Told to go on right after a pause, it is still paused for a
            // moment, at the rate it was told.
            guard player.rate == 0 else { return }
            guard item.currentTime().seconds >= item.duration.seconds - 0.5 else { return paused() }
            // Its end, or a pause just before it: the end is told at once.
            DispatchQueue.main.asyncAfter(deadline: .now() + 1) { [weak self] in
                MainActor.assumeIsolated {
                    guard let self, self.plays, self.player.currentItem === item, self.player.rate == 0
                    else { return }
                    self.paused()
                }
            }
        @unknown default: break
        }
    }

    /// The system paused it.
    private func paused() {
        plays = false
        stopped = true
        report(.paused)
    }

    /// A request failed for good. What came before still plays; an item that
    /// did not begin fails, since `AVPlayer` may wait for ever for bytes it
    /// was refused.
    private func failed(_ loader: MediaLoader, _ why: MediaLoader.Failure) {
        guard loader === self.loader, let item = player.currentItem else { return }
        guard start == nil else { return fail(item, why) }
        checkFailure()
    }

    /// Fails the item once nothing is left to play and no more comes.
    private func checkFailure() {
        guard lost, player.timeControlStatus == .waitingToPlayAtSpecifiedRate, let item = player.currentItem
        else { return }
        fail(item)
    }

    private func fail(_ item: AVPlayerItem, _ failure: MediaLoader.Failure? = nil) {
        guard item === player.currentItem else { return }
        let why = failure ?? loader?.failure
        // Its bytes came, so it is the file: `AVPlayer` says no more than
        // "unknown" of most.
        var own = Media.Failure.unsupportedSource
        #if os(iOS)
            if (item.error as? AVError)?.code == .mediaServicesWereReset { own = .failed }
        #endif
        // Told while it has the item: where it stopped is read from it.
        report(.failed(why?.failure ?? own, tokenRefused: why?.tokenRefused ?? false))
        if item === player.currentItem { unload() }
    }

    // MARK: - The audio session

    #if os(iOS)
        /// False while another app holds the sound, in a call.
        private func takeSession() -> Bool {
            let session = AVAudioSession.sharedInstance()
            if before == nil { before = session.category }
            do {
                try session.setCategory(.playback)
                try session.setActive(true)
                return true
            } catch {
                return false
            }
        }

        /// What the App's own clips play with again.
        private func giveSession() {
            guard let before else { return }
            self.before = nil
            let session = AVAudioSession.sharedInstance()
            try? session.setActive(false, options: .notifyOthersOnDeactivation)
            try? session.setCategory(before)
        }

        private func watchSession() {
            NotificationCenter.default.publisher(for: AVAudioSession.interruptionNotification)
                .receive(on: DispatchQueue.main).sink { [weak self] note in
                    MainActor.assumeIsolated { self?.interrupted(note) }
                }.store(in: &session)
            NotificationCenter.default.publisher(for: AVAudioSession.mediaServicesWereResetNotification)
                .receive(on: DispatchQueue.main).sink { [weak self] _ in
                    MainActor.assumeIsolated { self?.replacePlayer() }
                }.store(in: &session)
        }

        private func interrupted(_ note: Notification) {
            guard let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
                let type = AVAudioSession.InterruptionType(rawValue: raw)
            else { return }
            switch type {
            case .began:
                plays = false
                // The system says when this ends.
                stopped = false
                report(.interrupted)
            case .ended:
                let options = AVAudioSession.InterruptionOptions(
                    rawValue: note.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt ?? 0)
                report(.interruptionEnded(resumes: options.contains(.shouldResume)))
            @unknown default: break
            }
        }
    #endif
}
