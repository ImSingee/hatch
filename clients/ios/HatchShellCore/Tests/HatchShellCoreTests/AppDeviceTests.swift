import Foundation
import HatchAppCore
import XCTest

@testable import HatchShellCore

/// What an App session holds and moves, against a server on this Mac.
@MainActor
final class AppDeviceTests: XCTestCase {
    private final class Outgoing: OutgoingFile {
        let directory: URL
        init(_ directory: URL) { self.directory = directory }
    }

    @MainActor private final class Shell: DeviceShell {
        var isOnScreen = true
        /// What the next picks give: names and contents.
        var picks: [Result<[(String, Data)], Unpicked>] = []
        var asked: [String] = []
        var saves = true
        var saved: [String: Data] = [:]
        var progress: [Int64] = []
        var unauthorizedCount = 0
        var running = 0
        var expire: (() -> Void)?
        var stop: (() -> Void)?
        var ended = 0
        let staging = FileManager.default.temporaryDirectory.appendingPathComponent("device-\(UUID().uuidString)")

        func pick(_ pick: DevicePick, into directory: URL) async throws -> [PickedCopy] {
            try picks.removeFirst().get().enumerated().map { index, file in
                let place = directory.appendingPathComponent("\(index)")
                try FileManager.default.createDirectory(at: place, withIntermediateDirectories: true)
                let url = place.appendingPathComponent(file.0)
                try file.1.write(to: url)
                return PickedCopy(url: url, type: file.0.hasSuffix(".csv") ? "text/csv" : "")
            }
        }
        func endPick() { asked.append("end") }
        func open(_ url: URL) async -> Bool {
            asked.append(url.absoluteString)
            return url.scheme != "tel"
        }
        func copy(_ text: String) { asked.append(text) }
        /// What was shared: words, or a file's name and content.
        var shared: [String] = []
        var unshared: Unpicked?
        var toShare: [URL] = []
        func beginShare() throws -> URL {
            toShare.append(staging.appendingPathComponent(UUID().uuidString))
            try FileManager.default.createDirectory(at: toShare.last!, withIntermediateDirectories: true)
            return toShare.last!
        }
        /// What happens before the sheet can show.
        var preparing: () async -> Void = {}
        func share(_ share: DeviceShare, wanted: @MainActor () -> Bool) async throws {
            if let unshared { throw unshared }
            await preparing()
            guard wanted() else { throw CancellationError() }
            switch share {
            case .words(let text, let url): shared.append("\(text ?? "-") \(url?.absoluteString ?? "-")")
            case .file(let file): shared.append("\(file.lastPathComponent): \(try String(contentsOf: file, encoding: .utf8))")
            }
        }
        func beginSave(stop: @escaping @MainActor () -> Void) -> (any OutgoingFile)? {
            self.stop = stop
            let outgoing = Outgoing(staging.appendingPathComponent(UUID().uuidString))
            try? FileManager.default.createDirectory(at: outgoing.directory, withIntermediateDirectories: true)
            return outgoing
        }
        /// What happens while the user is asked where a file goes.
        var choosing: () async -> Void = {}
        func save(_ outgoing: any OutgoingFile, _ file: URL) async -> Bool {
            await choosing()
            if saves { saved[file.lastPathComponent] = try? Data(contentsOf: file) }
            return saves
        }
        func endSave(_ outgoing: any OutgoingFile) { ended += 1 }
        func send(_ event: String, _ data: [String: Any]) {
            XCTAssertEqual(event, "hatch.files.progress")
            progress.append(data["sent"] as? Int64 ?? -1)
        }
        func unauthorized() { unauthorizedCount += 1 }
        func keepRunning(_ expired: @escaping @MainActor () -> Void) -> @MainActor () -> Void {
            running += 1
            expire = expired
            return {
                self.running -= 1
                self.expire = nil
            }
        }
    }

    private var server: MediaServer!
    private var shell: Shell!
    private var device: AppDevice!
    private var directory: URL!
    private var origin: URL!

    override func setUp() async throws {
        server = try MediaServer()
        let port = await server.start()
        origin = URL(string: "http://127.0.0.1:\(port)")!
        shell = Shell()
        directory = FileManager.default.temporaryDirectory.appendingPathComponent("picked-\(UUID().uuidString)")
        device = AppDevice(origin: origin, appId: "a1", token: "sample", directory: directory, shell: shell)
    }

    override func tearDown() async throws {
        device.end()
        server.stop()
        try? FileManager.default.removeItem(at: shell.staging)
    }

    private func pick(_ files: (String, Data)...) async -> [String: Any] {
        shell.picks.append(.success(files))
        return await device.call(.pick(DevicePick(photos: false, types: [], multiple: true)))
    }
    private func hold(_ name: String, _ content: Data) async throws -> String {
        let answer = await pick((name, content))
        return try XCTUnwrap((answer["files"] as? [[String: Any]])?.first?["id"] as? String)
    }
    private func upload(_ transfer: String, _ id: String, _ path: String = "/files") async -> [String: Any] {
        await device.call(.upload(transfer: transfer, id: id, path: path, method: "PUT"))
    }
    private func save(_ path: String, _ name: String? = nil) async -> [String: Any] {
        await device.call(.save(transfer: "s", from: .backend(path), name: name))
    }
    private func code(_ answer: [String: Any]) -> String? { answer["code"] as? String }

    func testAPickedFileIsTheSessionsUntilItIsReleased() async throws {
        let answer = await pick(("a b.csv", Data("é".utf8)), ("a b.csv", Data()))
        let files = try XCTUnwrap(answer["files"] as? [[String: Any]])
        XCTAssertEqual(files.map { $0["name"] as? String }, ["a b.csv", "a b.csv"])
        XCTAssertEqual(files.map { $0["size"] as? Int }, [2, 0])
        XCTAssertEqual(files[0]["type"] as? String, "text/csv")
        XCTAssertEqual(files[0].count, 4, "no path")
        let id = try XCTUnwrap(files[0]["id"] as? String)
        let content = await device.call(.read(id: id))
        XCTAssertEqual(content["content"] as? String, "w6k=")

        let other = AppDevice(origin: origin, appId: "a1", token: "sample", directory: directory, shell: shell)!
        let theirs = await other.call(.read(id: id))
        XCTAssertEqual(code(theirs), "file_gone")
        _ = await device.call(.release(ids: [id, "unknown"]))
        let released = await device.call(.read(id: id))
        XCTAssertEqual(code(released), "file_gone")

        let large = try await hold("large", Data(count: DeviceCall.maxContent + 1))
        let read = await device.call(.read(id: large))
        XCTAssertEqual(code(read), "too_large")
        device.end()
        XCTAssertFalse(FileManager.default.fileExists(atPath: directory.path))
        let after = await device.call(.read(id: large))
        XCTAssertEqual(code(after), "unavailable")
    }

    /// Calls are answered apart, so one may let go of a file before another
    /// that uses it opened it.
    func testAFileInUseIsReleasedOnceItsUseEnds() async throws {
        for _ in 0..<10 {
            let id = try await hold("a.csv", Data("a".utf8))
            async let sent = upload("t", id)
            while shell.running == 0 { await Task.yield() }
            _ = await device.call(.release(ids: [id]))
            let answer = await sent
            XCTAssertEqual(answer["ok"] as? Bool, true, "\(answer)")
            XCTAssertEqual(server.requests.last?.body, Data("a".utf8))
            let gone = await device.call(.read(id: id))
            XCTAssertEqual(code(gone), "file_gone")
        }
        for round in 1...10 {
            let id = try await hold("a.csv", Data(count: 4 << 20))
            async let shared = device.call(.sharePicked(transfer: "t", id: id))
            while shell.toShare.count < round { await Task.yield() }
            _ = await device.call(.release(ids: [id]))
            let answer = await shared
            XCTAssertEqual(answer["ok"] as? Bool, true, "\(answer)")
        }
        let left = FileManager.default.enumerator(at: directory, includingPropertiesForKeys: nil)?.allObjects as? [URL]
        XCTAssertEqual(left?.filter { $0.pathExtension == "csv" }, [])
    }

    /// Only the order they came in says what the App means.
    func testAReleaseThatOvertakesAnUploadLeavesItItsFile() async throws {
        let id = try await hold("a.csv", Data("a".utf8))
        let answered = device.expects(["transfer": "t", "id": id, "path": "/files"])
        _ = await device.call(.release(ids: [id]))
        let late = device.expects(["id": id])
        let answer = await upload("t", id)
        XCTAssertEqual(answer["ok"] as? Bool, true, "\(answer)")
        answered()
        late()
        let gone = await upload("t", id)
        XCTAssertEqual(code(gone), "file_gone")
        let left = FileManager.default.enumerator(at: directory, includingPropertiesForKeys: nil)?.allObjects as? [URL]
        XCTAssertEqual(left?.filter { $0.pathExtension == "csv" }, [])
        device.expects(nil)()
        device.expects(["id": 1])()
    }

    func testAPickThatGivesNothing() async {
        for (pick, expected) in [
            (.failure(.busy), "busy"), (.failure(.failed("no")), "failed"),
            (.success(Array(repeating: ("a", Data()), count: AppDevice.maxPicked + 1)), "too_many"),
        ] as [(Result<[(String, Data)], Unpicked>, String)] {
            shell.picks = [pick]
            let answer = await device.call(.pick(DevicePick(photos: false, types: [], multiple: true)))
            XCTAssertEqual(code(answer), expected)
        }
        let none = await pick()
        XCTAssertEqual((none["files"] as? [[String: Any]])?.count, 0)
        let left = (try? FileManager.default.contentsOfDirectory(atPath: directory.path)) ?? []
        XCTAssertEqual(left, [])
    }

    func testAnUploadStreamsTheFileWithTheToken() async throws {
        server.answer = { _ in .init(status: 201, headers: ["content-type": "application/json"], body: Data("{}".utf8)) }
        let content = Data((0..<3_000_000).map { UInt8(truncatingIfNeeded: $0) })
        let id = try await hold("a.csv", content)
        let answer = await upload("t", id, "/files?name=%C3%A9")
        XCTAssertEqual(answer["status"] as? Int, 201)
        XCTAssertEqual(answer["type"] as? String, "application/json")
        XCTAssertEqual(answer["body"] as? String, "{}")
        let request = try XCTUnwrap(server.requests.first)
        XCTAssertEqual(request.method, "PUT")
        XCTAssertEqual(request.path, "/api/app/a1/hook/files?name=%C3%A9")
        XCTAssertEqual(request.token, "Bearer sample")
        XCTAssertEqual(request.headers["x-hatch-body"], "streamed")
        XCTAssertEqual(request.headers["content-type"], "text/csv")
        XCTAssertEqual(request.headers["content-length"], "3000000")
        XCTAssertEqual(request.body, content)
        XCTAssertEqual(shell.progress.last, 3_000_000)
        XCTAssertEqual(shell.running, 0)

        let empty = try await hold("empty", Data())
        let nothing = await upload("t", empty)
        XCTAssertEqual(nothing["status"] as? Int, 201)
        XCTAssertEqual(server.requests.last?.headers["content-length"], "0")
    }

    func testWhatTheBackendRefusesReachesTheApp() async throws {
        let id = try await hold("a", Data("a".utf8))
        for status in [413, 401] {
            server.answer = { _ in .init(status: status, body: Data("why".utf8)) }
            for answer in [await upload("t", id), await save("/a")] {
                XCTAssertEqual(answer["status"] as? Int, status)
                XCTAssertEqual(answer["body"] as? String, "why")
            }
        }
        XCTAssertEqual(shell.unauthorizedCount, 2)
        server.answer = { _ in .init(status: 500, body: Data(count: 1024 * 1024 + 1)) }
        for answer in [await upload("t", id), await save("/a")] { XCTAssertEqual(code(answer), "failed") }
        XCTAssertEqual(shell.ended, 3)
        XCTAssertEqual(shell.saved, [:])
    }

    /// The usual way of a file that is too large: the backend says so and
    /// takes no more of it.
    /// The platform takes the rest then. The answer comes once the sockets are
    /// full: URLSession says nothing of one until it can send again.
    func testABackendMayRefuseAnUploadBeforeItHasAllOfIt() async throws {
        server.answersEarly = true
        server.answer = { _ in
            .init(status: 413, headers: ["content-type": "text/plain"], body: Data("why".utf8), after: 0.3, drains: true)
        }
        let id = try await hold("large", Data(count: 60_000_000))
        let answer = await upload("t", id)
        XCTAssertEqual(answer["status"] as? Int, 413, "\(answer)")
        XCTAssertEqual(answer["type"] as? String, "text/plain")
        XCTAssertEqual(answer["body"] as? String, "why")
        XCTAssertLessThan(try XCTUnwrap(server.requests.last).body.count, 60_000_000)
    }

    /// Whoever takes no more of it, such as a proxy in between. If it refused,
    /// the App hears that.
    func testAnUploadOfWhichNothingMovesEnds() async throws {
        device.end()
        device = AppDevice(
            origin: origin, appId: "a1", token: "sample", directory: directory, shell: shell, standstill: 1)
        server.answersEarly = true
        let large = try await hold("large", Data(count: 60_000_000))
        let why = Data("why".utf8)
        let answers: [(MediaServer.Answer, Int?)] = [
            (.init(status: 413, body: why, standsAfter: 3, after: 0.3), 413),
            (.init(status: 413, body: why, dropsAfter: 3, after: 0.3), 413),
            (.init(status: 200, body: why, standsAfter: 3, after: 0.3), nil),
            (.init(status: 413, body: why, standsAfter: 3, after: 60), nil),
        ]
        for (answered, expected) in answers {
            server.answer = { _ in answered }
            let sends = Task { await upload("t", large) }
            let limit = Task {
                try await Task.sleep(nanoseconds: 15_000_000_000)
                _ = await device.call(.cancel(transfer: "t"))
            }
            let answer = await sends.value
            limit.cancel()
            XCTAssertEqual(answer["status"] as? Int, expected, "\(answer)")
            if expected == nil { XCTAssertEqual(code(answer), "unavailable") }
            XCTAssertLessThan(try XCTUnwrap(shell.progress.last), 60_000_000)
            XCTAssertEqual(shell.running, 0)
        }

        // One that is sent waits for its answer.
        server.answersEarly = false
        server.answer = { _ in .init(status: 200, body: Data("yes".utf8), after: 2) }
        for content in [Data("a".utf8), Data()] {
            let id = try await hold("small", content)
            let late = await upload("t", id)
            XCTAssertEqual(late["status"] as? Int, 200, "\(late)")
        }
    }

    /// Nothing says how much more of it comes, or when.
    func testARefusalIsNotLoadedPastWhatAnAppGets() async throws {
        server.answer = { _ in .init(status: 500, body: Data(count: 8 << 20), standsAfter: 4 << 20) }
        var answers: [[String: Any]] = []
        let calls = [
            DeviceCall.save(transfer: "s", from: .backend("/a"), name: nil),
            .shareFile(transfer: "t", from: .backend("/a"), name: nil),
        ]
        for call in calls { Task { answers.append(await device.call(call)) } }
        for _ in 0..<100 where answers.count < calls.count { try await Task.sleep(nanoseconds: 100_000_000) }
        XCTAssertEqual(answers.map(code), ["failed", "failed"])
    }

    func testTheTokenGoesNowhereElse() async throws {
        let id = try await hold("a", Data("a".utf8))
        for path in ["/../../a2/hook/a", "https://evil.example/a", "a", "//evil.example/a"] {
            for answer in [await upload("t", id, path), await save(path)] {
                XCTAssertEqual(code(answer), "not_allowed", path)
            }
        }
        XCTAssertEqual(server.requests.count, 0)
        server.answer = { _ in .init(status: 302, headers: ["location": "/api/app/a1/hook/b"]) }
        for answer in [await upload("t", id), await save("/a")] { XCTAssertEqual(code(answer), "not_allowed") }
        XCTAssertEqual(server.requests.count, 2)
    }

    /// The App, the system off screen or the end of the session stops it, and
    /// the backend sees that.
    func testAnUploadThatIsStopped() async throws {
        let device = try XCTUnwrap(device)
        // Larger than what the sockets take, so it cannot end by itself.
        let id = try await hold("large", Data(count: 60_000_000))
        server.answer = { _ in .init(status: 200, body: Data(count: 100), pace: 20) }
        for (stop, expected) in [
            ({ _ = await device.call(.cancel(transfer: "t")) }, "cancelled"),
            ({ await self.shell.expire?() }, "unavailable"), ({ await device.end() }, "unavailable"),
        ] as [(() async -> Void, String)] {
            let sends = Task { await upload("t", id) }
            for _ in 0..<500 where shell.progress.isEmpty { try await Task.sleep(nanoseconds: 5_000_000) }
            XCTAssertFalse(shell.progress.isEmpty)
            await stop()
            let answer = await sends.value
            XCTAssertEqual(code(answer), expected)
            XCTAssertEqual(shell.running, 0)
            shell.progress = []
        }
    }

    func testOnlySoManyAtOnceAndEachUnderItsOwnName() async throws {
        server.answer = { _ in .init(body: Data(count: 1000), pace: 200) }
        let id = try await hold("a", Data("a".utf8))
        let first = (0..<AppDevice.maxTransfers).map { index in Task { await upload("t\(index)", id) } }
        for _ in 0..<500 where shell.running < AppDevice.maxTransfers { try await Task.sleep(nanoseconds: 5_000_000) }
        let more = await upload("t9", id)
        XCTAssertEqual(code(more), "too_many")
        let again = await upload("t0", id)
        XCTAssertEqual(code(again), "invalid_argument")
        device.end()
        for one in first { _ = await one.value }
    }

    func testASavedFileAndItsName() async throws {
        server.answer = { request in
            let named = request.path.hasSuffix("/named")
            return .init(headers: named ? ["content-disposition": "attachment; filename=\"../b.csv\""] : [:], body: Data("a,b".utf8))
        }
        for answer in [
            await save("/named"), await save("/named", "mine.csv"), await save("/x/%E8%8F%9C.csv?a=/c"),
            await device.call(.save(transfer: "s", from: .content(Data("own".utf8)), name: "own.txt")),
        ] { XCTAssertEqual(answer["result"] as? String, "saved") }
        let file = Data("a,b".utf8)
        XCTAssertEqual(
            shell.saved, ["b.csv": file, "mine.csv": file, "菜.csv": file, "own.txt": Data("own".utf8)])
        XCTAssertEqual(server.requests.map(\.token), Array(repeating: "Bearer sample", count: 3))
        shell.saves = false
        let declined = await save("/named")
        XCTAssertEqual(declined["result"] as? String, "cancelled")
    }

    func testAFetchedFileIsNamedByWhatTheBackendCallsIt() async throws {
        server.answer = { _ in .init(headers: ["content-type": "application/pdf"], body: Data("1".utf8)) }
        for (path, name) in [("/report", nil), ("/x", "mine"), ("/a.csv", nil)] { _ = await save(path, name) }
        XCTAssertEqual(shell.saved.keys.sorted(), ["a.csv", "mine.pdf", "report.pdf"])
        _ = await device.call(.shareFile(transfer: "t", from: .backend("/report"), name: nil))
        XCTAssertEqual(shell.shared, ["report.pdf: 1"])
    }

    /// What iOS gives an app off screen is for bytes that move. A file that is
    /// there waits for the user however long they are away.
    func testAFileThatIsThereOutlastsTheTimeOffScreen() async throws {
        server.answer = { _ in .init(body: Data("a".utf8)) }
        let away = { [shell] in
            shell!.expire?()
            XCTAssertEqual(shell!.running, 0)
        }
        shell.choosing = away
        shell.preparing = away
        let kept = await save("/a.txt")
        XCTAssertEqual(kept["result"] as? String, "saved", "\(kept)")
        let shared = await device.call(.shareFile(transfer: "t", from: .backend("/a.txt"), name: nil))
        XCTAssertEqual(shared["ok"] as? Bool, true, "\(shared)")
        shell.saves = false
        let declined = await save("/a.txt")
        XCTAssertEqual(declined["result"] as? String, "cancelled", "\(declined)")
        XCTAssertEqual(shell.running, 0)
    }

    /// Too late to stop: the file may be where the user wanted it.
    func testACancelWhileTheUserIsAskedChangesNothing() async throws {
        shell.choosing = { [device] in _ = await device!.call(.cancel(transfer: "s")) }
        let call = DeviceCall.save(transfer: "s", from: .content(Data("a".utf8), type: ""), name: "a.txt")
        let kept = await device.call(call)
        XCTAssertEqual(kept["result"] as? String, "saved")
        XCTAssertEqual(Array(shell.saved.keys), ["a.txt"])
        shell.saves = false
        let declined = await device.call(call)
        XCTAssertEqual(code(declined), "cancelled")
    }

    func testAnAppSharesWordsAndFiles() async throws {
        server.answer = { request in
            let refused = request.path.hasSuffix("/none")
            return .init(status: refused ? 404 : 200, body: Data((refused ? "No" : "a,b").utf8))
        }
        let id = try await hold("a b.csv", Data("1".utf8))
        let calls: [DeviceCall] = [
            .share(text: "Beds", url: URL(string: "https://example.com/")), .sharePicked(transfer: "t", id: id),
            .shareFile(transfer: "t", from: .content(Data("own".utf8)), name: "../own.txt"),
            .shareFile(transfer: "t", from: .backend("/x/%E8%8F%9C.csv?a=/c"), name: nil),
        ]
        for call in calls {
            let answer = await device.call(call)
            XCTAssertEqual(answer as? [String: Bool], ["ok": true])
        }
        XCTAssertEqual(shell.shared, ["Beds https://example.com/", "a b.csv: 1", "own.txt: own", "菜.csv: a,b"])
        XCTAssertEqual(server.requests.map(\.token), ["Bearer sample"])
        // A file is what the ending of its name says.
        for (name, type) in [
            ("report", "application/pdf"), ("page", "Text/HTML; charset=utf-8"), ("a.toml", "text/plain"),
            ("notes", "x/none"), ("raw", "application/octet-stream"),
        ] {
            _ = await device.call(.shareFile(transfer: "t", from: .content(Data("1".utf8), type: type), name: name))
        }
        XCTAssertEqual(shell.shared.suffix(5), ["report.pdf: 1", "page.html: 1", "a.toml: 1", "notes: 1", "raw: 1"])
        shell.shared.removeLast(5)
        _ = await device.call(.save(transfer: "s", from: .content(Data("1".utf8), type: "application/pdf"), name: "report"))
        XCTAssertEqual(Array(shell.saved.keys), ["report.pdf"])
        shell.toShare.removeLast(5)
        // Who gets a file may read it after the App ended.
        XCTAssertEqual(shell.toShare.count, 3)
        XCTAssertTrue(shell.toShare.allSatisfy { FileManager.default.fileExists(atPath: $0.path) })

        let refused = await device.call(.shareFile(transfer: "t", from: .backend("/none"), name: nil))
        XCTAssertEqual(refused["status"] as? Int, 404)
        XCTAssertEqual(refused["body"] as? String, "No")
        shell.unshared = .busy
        for call in calls {
            let answer = await device.call(call)
            XCTAssertEqual(code(answer), "busy")
        }
        shell.unshared = nil
        // The user went away while the file came.
        server.answer = { [shell] _ in
            DispatchQueue.main.sync { MainActor.assumeIsolated { shell!.isOnScreen = false } }
            return .init(body: Data("a".utf8))
        }
        let late = await device.call(calls[3])
        XCTAssertEqual(code(late), "not_in_front")
        XCTAssertEqual(shell.shared.count, 4)
        XCTAssertFalse(shell.toShare[3...].contains { FileManager.default.fileExists(atPath: $0.path) })
        XCTAssertEqual(shell.running, 0)
    }

    /// Calls are answered apart, so a cancel may come before what it ends.
    func testACancelThatComesFirstStillEndsWhatItIsFor() async throws {
        let id = try await hold("a", Data("a".utf8))
        let own = DeviceCall.Source.content(Data("a".utf8))
        for call in [
            .upload(transfer: "t", id: id, path: "/files", method: "PUT"),
            .save(transfer: "t", from: .backend("/a"), name: nil), .save(transfer: "t", from: own, name: "a"),
            .sharePicked(transfer: "t", id: id), .shareFile(transfer: "t", from: own, name: "a"),
        ] as [DeviceCall] {
            _ = await device.call(.cancel(transfer: "t"))
            let answer = await device.call(call)
            XCTAssertEqual(code(answer), "cancelled", "\(call)")
        }
        XCTAssertEqual(server.requests.count, 0)
        XCTAssertEqual(shell.saved, [:])
        XCTAssertEqual(shell.shared, [])
        let next = await device.call(.save(transfer: "t", from: own, name: "a"))
        XCTAssertEqual(next["result"] as? String, "saved")
    }

    func testNoSheetShowsForWhatTheAppCancelledMeanwhile() async throws {
        shell.preparing = { [device] in _ = await device!.call(.cancel(transfer: "t")) }
        let answer = await device.call(.shareFile(transfer: "t", from: .content(Data("a".utf8)), name: "a"))
        XCTAssertEqual(code(answer), "cancelled")
        XCTAssertEqual(shell.shared, [])
        XCTAssertFalse(FileManager.default.fileExists(atPath: shell.toShare[0].path))
    }

    func testTheUserStopsASave() async throws {
        server.answer = { _ in .init(body: Data(count: 100_000), pace: 1000) }
        let saves = Task { await save("/slow") }
        for _ in 0..<500 where server.requests.isEmpty { try await Task.sleep(nanoseconds: 5_000_000) }
        shell.stop?()
        let answer = await saves.value
        XCTAssertEqual(answer["result"] as? String, "cancelled")
        XCTAssertEqual(shell.ended, 1)
    }

    func testWhatNeedsTheScreen() async throws {
        let id = try await hold("a", Data("a".utf8))
        let url = URL(string: "https://example.com/")!
        let calls: [DeviceCall] = [
            .pick(DevicePick(photos: true, types: [], multiple: false)), .open(url), .copy("a"),
            .save(transfer: "s", from: .content(Data()), name: "a"), .share(text: "a", url: nil),
            .sharePicked(transfer: "s", id: id), .shareFile(transfer: "s", from: .content(Data()), name: "a"),
        ]
        shell.isOnScreen = false
        for call in calls {
            let answer = await device.call(call)
            XCTAssertEqual(code(answer), "not_in_front")
        }
        XCTAssertEqual(shell.asked, [])
        server.answer = { _ in .init() }
        let sent = await upload("t", id)
        XCTAssertEqual(sent["status"] as? Int, 200)
        shell.isOnScreen = true
        for call in calls[1...] {
            let answer = await device.call(call)
            XCTAssertEqual(answer["ok"] as? Bool, true)
        }
        let none = await device.call(.open(URL(string: "tel:1")!))
        XCTAssertEqual(code(none), "no_handler")
        XCTAssertEqual(shell.asked, ["https://example.com/", "a", "tel:1"])
    }
}
