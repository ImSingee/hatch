import AVFoundation
import HatchAppCore
import MediaPlayer
import UIKit
import XCTest

@testable import Hatch
@testable import HatchShellCore

/// What `HatchShellCoreTests` cannot reach of the player: the system's
/// controls and the picture of a video.
@MainActor
final class MediaTests: XCTestCase {
    func testTheSystemsControlsGetTheArtworkMadeSmall() async throws {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let file = UIGraphicsImageRenderer(size: CGSize(width: 3000, height: 1500), format: format).pngData {
            UIColor.red.setFill()
            $0.fill(CGRect(x: 0, y: 0, width: 3000, height: 1500))
        }
        let controls = NowPlaying()
        defer { controls.show(nil) }
        controls.show(shown(artwork: file))
        let system = MPNowPlayingInfoCenter.default()
        XCTAssertEqual(system.nowPlayingInfo?[MPMediaItemPropertyTitle] as? String, "Episode 41")
        try await waitUntil { system.nowPlayingInfo?[MPMediaItemPropertyArtwork] != nil }
        let artwork = try XCTUnwrap(system.nowPlayingInfo?[MPMediaItemPropertyArtwork] as? MPMediaItemArtwork)
        XCTAssertEqual(artwork.bounds.size, CGSize(width: 1024, height: 512))
        XCTAssertNotNil(artwork.image(at: artwork.bounds.size))
        // It stays as the rest changes, and goes with an item that has none.
        controls.show(shown(artwork: file))
        XCTAssertNotNil(system.nowPlayingInfo?[MPMediaItemPropertyArtwork])
        controls.show(shown(artwork: nil))
        XCTAssertNil(system.nowPlayingInfo?[MPMediaItemPropertyArtwork])
    }

    func testThePictureFollowsThePlayer() throws {
        let device = AVMediaDevice()
        let apps = Apps()
        let center = MediaCenter(apps: apps, device: device, controls: NowPlaying(), transport: URLSessionTransport())
        let calls = MediaCalls(
            center: center, origin: "https://hatch.example", token: "t", appId: "podcasts",
            surface: .app(inFront: { true }), send: { _ in })
        let picture = MediaPictureComponent(device: device, calls: calls)
        let layer = try XCTUnwrap(picture.view.layer as? AVPlayerLayer)
        XCTAssertNil(layer.player)
        picture.show(true)
        let first = device.player
        XCTAssertTrue(layer.player === first)
        device.replacePlayer()
        XCTAssertFalse(device.player === first)
        XCTAssertTrue(layer.player === device.player)
        picture.show(false)
        XCTAssertNil(layer.player)
    }

    private func shown(artwork: Data?) -> MediaShown {
        MediaShown(
            title: "Episode 41", artist: nil, album: nil, artwork: artwork, video: false, plays: false, seconds: 0,
            duration: nil, rate: 1, queue: false, hasNext: false)
    }

    private final class Apps: MediaApps {
        func mediaAccount(_ origin: String) -> MediaAccount? { nil }
        func mediaGrant(_ origin: String, appId: String) async -> MediaGrant { .unknown }
        func mediaRefused(_ origin: String, token: String) {}
        func mediaLoads(_ loads: Bool) {}
    }
}
