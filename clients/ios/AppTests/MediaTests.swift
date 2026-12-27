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
    private let apps = Apps()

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

    /// One that played natively may run as a web App by then, after a
    /// rollback, and its sound went on.
    func testClosingAnAppThatRunsAsAWebAppEndsItsSound() async throws {
        let instance = try await LoopbackInstance(
            answering: "/app/podcasts/embed/?platform=ios", with: 200, body: "<p>Podcasts")
        defer { instance.close() }
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        apps.account = MediaAccount(token: "t", directory: root)
        let transport = RolledBack(origin: instance.origin)
        let media = AppMedia(apps: apps, transport: transport)
        defer { media.device.stop() }
        media.device.player.isMuted = true
        let calls = MediaCalls(
            center: media.center, origin: instance.origin, token: "t", appId: "podcasts",
            surface: .app(inFront: { true }), send: { _ in })
        let scope = try XCTUnwrap(AppScope(appId: "podcasts", deploymentId: "d", rpcMethods: [:], hasData: false))
        _ = await calls.call("play", ["items": [["id": "41", "path": "/41.wav", "title": "Episode 41"]]], scope: scope)
        calls.end()

        let trust = InstanceTrust(directory: root, makeStore: { try NshStore(directory: $0) })
        let launcher = AppLauncher(
            apps: .init(
                origin: instance.origin, account: DeviceAccount(origin: instance.origin, user: "ada"),
                url: try XCTUnwrap(URL(string: instance.origin)), token: "t",
                packages: AppPackages(directory: root, trust: trust), accountDirectory: root, cacheRoot: root),
            transport: transport, unauthorized: {}, isSignedIn: { true }, openLink: { _ in false },
            downloads: DownloadsTests.downloads(), offered: { [] }, glanceActed: { _ in },
            tasks: HatchHost.shared.tasks, media: media, taps: HatchHost.shared.taps,
            questions: ConsentQuestions(presenter: { nil }, instances: { 1 }, appName: ""),
            consents: NativeConsentStore(directory: root), alarms: nil, health: nil, servers: { nil },
            described: { _ in }, opened: { _ in })
        launcher.pageLimit = patience
        let sessions = AppSessions(launcher: launcher, limit: 1, closed: { _, _ in })
        func open() async throws -> String {
            let answer = await sessions.open(AppOpenRequest(appId: "podcasts"))
            return try XCTUnwrap(answer["sessionId"] as? String, "\(answer)")
        }
        sessions.close(sessionId: try await open())
        XCTAssertNotNil(MPNowPlayingInfoCenter.default().nowPlayingInfo, "to start again is no close")
        sessions.close(sessionId: try await open(), byUser: true)
        XCTAssertNil(MPNowPlayingInfoCenter.default().nowPlayingInfo)
    }

    private func shown(artwork: Data?) -> MediaShown {
        MediaShown(
            title: "Episode 41", artist: nil, album: nil, artwork: artwork, video: false, plays: false, seconds: 0,
            duration: nil, rate: 1, queue: false, hasNext: false)
    }

    /// An instance whose App `podcasts` is a web App now.
    private struct RolledBack: HTTPTransport {
        let origin: String

        func send(_ request: HTTPRequest) async throws -> HTTPResponse {
            let answer: [String: Any]
            switch request.url.lastPathComponent {
            case "GetApp":
                let app: [String: Any] = [
                    "id": "podcasts", "slug": "podcasts", "currentDeploymentId": "d", "frontend": ["runtime": "web"],
                ]
                answer = ["resource": ["view": app]]
            case "CreateHandoff":
                answer = [
                    "url": origin + WebHandoff.consumePath, "ticket": String(repeating: "a", count: 43),
                    "expiresAt": ISO8601DateFormatter().string(from: Date().addingTimeInterval(60)),
                    "completionUrl": origin + WebHandoff.completionPath,
                ]
            default: throw URLError(.unsupportedURL)
            }
            return HTTPResponse(status: 200, body: try JSONSerialization.data(withJSONObject: answer))
        }
        func lines(_ request: HTTPRequest, _ line: @Sendable (String) -> Bool) async throws -> HTTPResponse {
            throw URLError(.unsupportedURL)
        }
    }

    private final class Apps: MediaApps {
        var account: MediaAccount?
        func mediaAccount(_ origin: String) -> MediaAccount? { account }
        func mediaGrant(_ origin: String, appId: String) async -> MediaGrant { .unknown }
        func mediaRefused(_ origin: String, token: String) {}
        func mediaLoads(_ loads: Bool) {}
    }
}
