import AVFoundation
import Combine
import HatchAppCore
import HatchShellCore
import MediaPlayer
import NativeShell
import UIKit

/// The app's one player for the sound and video of its Apps, with the
/// system's controls (`docs/media.md`).
@MainActor
final class AppMedia {
    let center: MediaCenter
    let device = AVMediaDevice()

    init(apps: MediaApps, transport: HTTPTransport) {
        center = MediaCenter(apps: apps, device: device, controls: NowPlaying(), transport: transport)
    }
}

/// The lock screen, Control Center, the headphones and the car.
@MainActor
final class NowPlaying: MediaControls {
    var command: (MediaCommand) -> Void = { _ in }
    private static let skip: Double = 15
    private var targets: [(command: MPRemoteCommand, token: Any)] = []
    private var artwork: (data: Data, shown: MPMediaItemArtwork?)?

    func show(_ shown: MediaShown?) {
        let system = MPNowPlayingInfoCenter.default()
        guard let shown else {
            for target in targets {
                target.command.removeTarget(target.token)
                target.command.isEnabled = false
            }
            targets = []
            artwork = nil
            system.nowPlayingInfo = nil
            system.playbackState = .stopped
            return
        }
        if targets.isEmpty { listen() }
        let remote = MPRemoteCommandCenter.shared()
        remote.nextTrackCommand.isEnabled = shown.queue && shown.hasNext
        remote.previousTrackCommand.isEnabled = shown.queue
        remote.skipForwardCommand.isEnabled = !shown.queue
        remote.skipBackwardCommand.isEnabled = !shown.queue
        system.nowPlayingInfo = info(shown)
        // iOS reads it from the audio session, a Simulator only from here:
        // its lock screen shows no controls without it.
        system.playbackState = shown.plays ? .playing : .paused
    }

    private func info(_ shown: MediaShown) -> [String: Any] {
        var info: [String: Any] = [
            MPMediaItemPropertyTitle: shown.title,
            MPNowPlayingInfoPropertyMediaType:
                (shown.video ? MPNowPlayingInfoMediaType.video : .audio).rawValue,
            MPNowPlayingInfoPropertyElapsedPlaybackTime: shown.seconds,
            MPNowPlayingInfoPropertyPlaybackRate: shown.plays ? shown.rate : 0,
            MPNowPlayingInfoPropertyDefaultPlaybackRate: shown.rate,
        ]
        info[MPMediaItemPropertyArtist] = shown.artist
        info[MPMediaItemPropertyAlbumTitle] = shown.album
        info[MPMediaItemPropertyPlaybackDuration] = shown.duration
        if artwork?.data != shown.artwork {
            artwork = shown.artwork.map { ($0, nil) }
            if let data = shown.artwork { Task { [weak self] in self?.add(await Self.picture(data), of: data) } }
        }
        info[MPMediaItemPropertyArtwork] = artwork?.shown
        return info
    }

    private func add(_ picture: MPMediaItemArtwork?, of data: Data) {
        guard artwork?.data == data else { return }
        artwork?.shown = picture
        MPNowPlayingInfoCenter.default().nowPlayingInfo?[MPMediaItemPropertyArtwork] = picture
    }

    /// Not of the main actor: it takes a moment to read, and the system asks
    /// for the picture on a queue of its own.
    nonisolated private static func picture(_ data: Data) async -> MPMediaItemArtwork? {
        guard let image = MediaArtwork.thumbnail(data).map({ UIImage(cgImage: $0) }) else { return nil }
        return MPMediaItemArtwork(boundsSize: image.size) { _ in image }
    }

    private func listen() {
        let remote = MPRemoteCommandCenter.shared()
        let skip = Self.skip
        remote.skipForwardCommand.preferredIntervals = [NSNumber(value: skip)]
        remote.skipBackwardCommand.preferredIntervals = [NSNumber(value: skip)]
        on(remote.playCommand) { _ in .play }
        on(remote.pauseCommand) { _ in .pause }
        on(remote.togglePlayPauseCommand) { _ in .toggle }
        on(remote.nextTrackCommand) { _ in .next }
        on(remote.previousTrackCommand) { _ in .previous }
        on(remote.skipForwardCommand) { _ in .skip(skip) }
        on(remote.skipBackwardCommand) { _ in .skip(-skip) }
        on(remote.changePlaybackPositionCommand) {
            ($0 as? MPChangePlaybackPositionCommandEvent).map { .seek($0.positionTime) }
        }
    }

    private func on(_ command: MPRemoteCommand, _ read: @escaping (MPRemoteCommandEvent) -> MediaCommand?) {
        command.isEnabled = true
        let token = command.addTarget { [weak self] event in
            guard let command = read(event) else { return .commandFailed }
            Task { @MainActor in self?.command(command) }
            return .success
        }
        targets.append((command, token))
    }
}

/// `HatchMediaView`: the picture of the App's video, whole and centred.
/// Empty while the App plays none.
@MainActor
final class MediaPictureComponent: NshComponent, MediaPicture {
    private final class PlayerView: UIView {
        override class var layerClass: AnyClass { AVPlayerLayer.self }
        var playerLayer: AVPlayerLayer { layer as! AVPlayerLayer }
    }

    private let picture = PlayerView()
    private var player: AVPlayer?
    private var shows = false
    private var watch: AnyCancellable?
    var view: UIView { picture }

    init(device: AVMediaDevice, calls: MediaCalls) {
        picture.playerLayer.videoGravity = .resizeAspect
        watch = device.$player.sink { [weak self] player in
            self?.player = player
            self?.draw()
        }
        calls.add(self)
    }

    func setProp(_ name: String, _ value: Any?) {}

    func show(_ shows: Bool) {
        self.shows = shows
        draw()
    }

    private func draw() { picture.playerLayer.player = shows ? player : nil }
}
