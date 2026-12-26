import Foundation
import XCTest

@testable import HatchAppCore
@testable import HatchShellCore

/// The Apps' alarms on this device, with the system's side played: it rings
/// them by itself and tells nobody.
@MainActor
final class AlarmHostTests: XCTestCase {
    private final class System: AlarmSystem {
        var alarms: [UUID: (alarm: KeptAlarm, phase: AlarmPhase)] = [:]
        var state = AlarmReadiness(.ready)
        var outcome = AlarmOutcome.set
        /// The system does not say what it has.
        var silent = false
        /// The user has the system's question before them.
        var asked: Gate?
        /// It takes its time to set one.
        var setting: Gate?
        /// Set where the system would have asked the user by itself.
        var askedByItself = false
        private(set) var given: [UUID] = []

        func held() throws -> [UUID: AlarmPhase] {
            if silent { throw URLError(.unknown) }
            return alarms.mapValues(\.phase)
        }
        func set(_ id: UUID, _ alarm: KeptAlarm, of account: DeviceAccount) async -> AlarmOutcome {
            if !state.rings { askedByItself = true }
            given.append(id)
            try? await setting?.wait()
            if outcome == .set { alarms[id] = (alarm, .waiting) }
            return outcome
        }
        func cancel(_ id: UUID) { alarms[id] = nil }
        func silence(_ id: UUID) {
            guard let alarm = alarms[id]?.alarm else { return }
            alarms[id] = alarm.record.alarm.weekdays == nil ? nil : (alarm, .waiting)
        }
        func ready(asking: Bool) async -> AlarmReadiness {
            if asking { try? await asked?.wait() }
            return state
        }

        /// What the user sees of `phase`, in order.
        func titles(_ phase: AlarmPhase = .waiting) -> [String] {
            alarms.values.filter { $0.phase == phase }.map(\.alarm.title).sorted()
        }
        func ring(_ title: String) {
            for (id, value) in alarms where value.alarm.title == title { alarms[id]?.phase = .ringing }
        }
        /// The user stops what rings.
        func stop() { for (id, value) in alarms where value.phase == .ringing { silence(id) } }
    }

    private static let minute = 60_000
    private let origin = "https://hatch.example.test"
    private let avery = DeviceAccount(origin: "https://hatch.example.test", user: "u1")
    private var directories: InstanceDirectories!
    private var system: System!
    private var session: (token: String, user: HostUser)?
    private var consent: Bool? = true
    private var signedOut = false
    private var time = 1_798_192_800_000  // 2026-12-25 10:00 UTC, a Friday
    private var zone = TimeZone(identifier: "UTC")!
    private var failures = 0

    override func setUp() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("alarms-\(UUID().uuidString)")
        directories = InstanceDirectories(support: root, caches: root.appendingPathComponent("caches"))
        system = System()
        session = ("token-1", HostUser(id: "u1", name: "Avery", email: nil))
    }

    override func tearDown() async throws {
        try? lock(directories.account(avery).deletingLastPathComponent(), 0o700)
        for account in ["u1", "u2"] { try? lock(DeviceAccount(origin: origin, user: account), 0o700) }
        try? FileManager.default.removeItem(at: directories.support)
    }

    private func host() -> AlarmHost {
        AlarmHost(
            directories: directories, system: system,
            shell: .init(
                session: { [unowned self] in $0 == origin ? session : nil },
                consented: { [unowned self] _, _ in consent }, signedOut: { [unowned self] _ in signedOut },
                now: { [unowned self] in time }, zone: { [unowned self] in zone },
                failed: { [unowned self] _ in failures += 1 }))
    }

    private func app(_ id: String = "notes", name: String = "Notes") -> AppScope {
        AppScope(appId: id, deploymentId: "dep1", rpcMethods: [:], hasData: false, nativeGrants: .none, appName: name)!
    }

    private func at(_ id: String, _ minutes: Int) throws -> Alarm {
        try Alarm.read(["id": id, "title": id, "at": time + minutes * Self.minute])
    }

    private func once(_ id: String, _ time: String) throws -> Alarm {
        try Alarm.read(["id": id, "title": id, "time": time])
    }

    private func daily(_ id: String) throws -> Alarm {
        try Alarm.read(["id": id, "title": id, "time": "07:00", "weekdays": Array(1...7)])
    }

    @discardableResult
    private func set(_ host: AlarmHost, _ alarm: Alarm, _ app: AppScope? = nil, asking: Bool = true) async throws
        -> AlarmRecord
    {
        try await host.set(avery, app ?? self.app(), slug: "notes", alarm, asking: asking)
    }

    private func code(_ body: () async throws -> Void) async -> String? {
        do {
            try await body()
            return nil
        } catch {
            return (error as? PlatformError)?.code ?? "\(error)"
        }
    }

    private func ids(_ host: AlarmHost, _ account: DeviceAccount? = nil) async -> [String] {
        await host.list(account ?? avery, "notes").map(\.alarm.id)
    }

    private func file(_ account: DeviceAccount? = nil) -> URL {
        directories.account(account ?? avery).appendingPathComponent("alarms.json")
    }

    /// `mode` for the account's directory: 0o500 lets nothing be written.
    private func lock(_ account: DeviceAccount, _ mode: Int) throws { try lock(directories.account(account), mode) }

    private func lock(_ directory: URL, _ mode: Int) throws {
        try FileManager.default.setAttributes([.posixPermissions: mode], ofItemAtPath: directory.path)
    }

    private func readable(_ yes: Bool) throws {
        try FileManager.default.setAttributes([.posixPermissions: yes ? 0o600 : 0], ofItemAtPath: file().path)
    }

    // MARK: - Setting

    func testAnAlarmIsKeptAndSetAgainOnlyWhereTheSystemLostIt() async throws {
        let first = host()
        let record = try await set(first, at("tea", 5))
        XCTAssertEqual(record.next, time + 5 * Self.minute)
        XCTAssertEqual(system.titles(), ["Notes: tea"])
        await host().settle()
        XCTAssertEqual(system.given.count, 1, "the system has it")
        system.alarms = [:]
        await host().settle()
        XCTAssertEqual(system.titles(), ["Notes: tea"])
        XCTAssertEqual(Set(system.given).count, 2, "never the same one twice")
        // One the system has for nobody goes.
        system.alarms[UUID()] = system.alarms.values.first
        await host().settle()
        XCTAssertEqual(system.titles(), ["Notes: tea"])
    }

    /// Nobody says that one rang.
    func testWhatIsKeptFollowsTheTime() async throws {
        let host = host()
        let wake = try await set(host, daily("wake")).next
        try await set(host, at("tea", 5))
        time += 5 * Self.minute
        var left = await ids(host)
        XCTAssertEqual(left, ["wake"])
        // The system is about to ring it, or rings it: it can still be ended.
        await host.settle()
        XCTAssertEqual(system.titles(), ["Notes: tea", "Notes: wake"])
        system.ring("Notes: tea")
        time += 30 * Self.minute
        await host.settle()
        XCTAssertEqual(system.titles(.ringing), ["Notes: tea"])
        system.stop()
        await host.settle()
        XCTAssertFalse(try String(contentsOf: file(), encoding: .utf8).contains("tea"))
        // The system goes on with a repeating one by itself.
        time = wake + Self.minute
        await self.host().settle()
        let next = await self.host().list(avery, "notes").first?.next
        XCTAssertEqual(next, wake + 24 * 60 * Self.minute)
        XCTAssertEqual(system.given.count, 2)
        left = await ids(host)
        XCTAssertEqual(left, ["wake"])
        // One that is long over, and that the system still waits for, is not to ring.
        try await set(host, at("egg", 5))
        time += 60 * Self.minute
        await host.settle()
        XCTAssertEqual(system.titles(), ["Notes: wake"])
    }

    /// The system follows a time of day into another zone by itself, and
    /// does not say so.
    func testATimeOfDayIsNotOverWhereItIsStillToCome() async throws {
        let hour = 60 * Self.minute
        zone = TimeZone(identifier: "America/New_York")!  // 05:00
        let there = try await set(host(), once("wake", "07:00")).next
        XCTAssertEqual(there, time + 2 * hour)
        zone = TimeZone(identifier: "America/Los_Angeles")!
        for late in [0, 10, 11, 179] {
            time = there + late * Self.minute
            let host = host()
            var next = await host.list(avery, "notes").first?.next
            XCTAssertEqual(next, there + 3 * hour, "before anything was compared")
            await host.settle()
            XCTAssertEqual(system.titles(), ["Notes: wake"], "\(late) minutes after 07:00 in New York")
            next = await host.list(avery, "notes").first?.next
            XCTAssertEqual(next, there + 3 * hour)
        }
        XCTAssertEqual(system.given.count, 1)
        time = there + 3 * hour
        system.ring("Notes: wake")
        system.stop()
        await host().settle()
        var left = await ids(host())
        XCTAssertEqual(left, [])

        // One that rang before the flight does not ring again.
        time = there - hour
        zone = TimeZone(identifier: "America/New_York")!
        try await set(host(), once("wake", "07:00"))
        system.ring("Notes: wake")
        system.stop()
        time = there + hour
        zone = TimeZone(identifier: "America/Los_Angeles")!
        await host().settle()
        XCTAssertTrue(system.alarms.isEmpty)
        left = await ids(host())
        XCTAssertEqual(left, [])

        // East, its time comes earlier, or has passed: it is of that day.
        zone = TimeZone(identifier: "America/New_York")!  // 08:00
        let evening = try await set(host(), once("evening", "20:00")).next
        try await set(host(), once("noon", "12:00"))
        zone = TimeZone(identifier: "Europe/Berlin")!  // 14:00
        await host().settle()
        let list = await host().list(avery, "notes")
        XCTAssertEqual(list.map(\.alarm.id), ["evening"])
        XCTAssertEqual(list.first?.next, evening - 6 * hour)
        XCTAssertEqual(system.titles(), ["Notes: evening"])
    }

    func testTheSameIdReplacesAndAPastTimeIsRefusedBeforeTheUserIsAsked() async throws {
        let host = host()
        try await set(host, at("tea", 5))
        let next = try await set(host, at("tea", 9)).next
        XCTAssertEqual(system.alarms.values.map(\.alarm.record.next), [next])
        let count = await ids(host).count
        XCTAssertEqual(count, 1)
        system.state = .alarmsOff
        let past = await code { try await self.set(host, self.at("past", 0)) }
        XCTAssertEqual(past, "invalid_argument")
    }

    /// An App that sets its alarms anew cannot silence one, and can end it.
    func testOneThatRingsGoesOnAsItIsReplacedAndEndsWithItsId() async throws {
        let enders: [(String, (AlarmHost) async throws -> Void)] = [
            ("remove", { try await $0.remove(self.avery, "notes", "wake") }),
            ("withdrawal", { await $0.withdrawn(self.avery, "notes") }),
            ("sign-out", { await $0.signedOut(self.origin) }),
        ]
        for (name, end) in enders {
            let host = host()
            try await set(host, daily("wake"))
            system.ring("Notes: wake")
            try await set(host, daily("wake"))
            try await set(host, daily("wake"))
            XCTAssertEqual(system.titles(.ringing), ["Notes: wake"], name)
            XCTAssertEqual(system.titles(), ["Notes: wake"], name)
            // Also by a run of the app that did not see it start.
            let next = self.host()
            await next.settle()
            XCTAssertEqual(system.titles(.ringing), ["Notes: wake"], name)
            try await end(next)
            XCTAssertTrue(system.alarms.isEmpty, name)
        }
        // Stopped by the user, the one replaced does not go on.
        let host = host()
        try await set(host, daily("wake"))
        system.ring("Notes: wake")
        let next = try await set(host, daily("wake"))
        system.stop()
        XCTAssertEqual(system.alarms.count, 2)
        await host.settle()
        XCTAssertEqual(system.alarms.values.map(\.alarm.record), [next])
    }

    /// One set anew each time it rings: the App cannot have ever more ring.
    func testOfOneReplacedAgainAndAgainOnlyTheNewestRingsOn() async throws {
        let host = host()
        for _ in 0..<4 {
            try await set(host, at("tea", 1))
            time += Self.minute
            system.ring("Notes: tea")
        }
        try await set(host, at("tea", 1))
        XCTAssertEqual(system.titles(), ["Notes: tea"])
        XCTAssertEqual(system.alarms.filter { $0.value.phase == .ringing }.map(\.key), [system.given[3]])
        try await host.remove(avery, "notes", "tea")
        XCTAssertTrue(system.alarms.isEmpty)
    }

    /// What is kept is this device's own: a new phone starts with neither the
    /// old one's alarms nor its user's word.
    func testWhatIsKeptIsInNoBackup() async throws {
        let store = NativeConsentStore(directory: directories.account(avery))
        for minutes in [5, 6] {
            try await set(host(), at("tea", minutes))
            try store.record(appId: "notes\(minutes)", capability: "alarm", scope: [:])
            for name in ["alarms.json", "native-consent.json"] {
                let file = directories.account(avery).appendingPathComponent(name)
                XCTAssertEqual(
                    try file.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup, true, name)
            }
        }
        XCTAssertEqual(
            Set(try FileManager.default.contentsOfDirectory(atPath: directories.account(avery).path)),
            ["alarms.json", "native-consent.json"])
    }

    func testAnAppAndTheDeviceHaveOnlySoManyToCome() async throws {
        let host = host()
        for index in 0..<AlarmHost.perApp { try await set(host, at("a\(index)", 5 + index)) }
        let more = await code { try await self.set(host, self.at("more", 5)) }
        XCTAssertEqual(more, "too_many")
        // In place of one it has, or of one that is over, but not of one
        // that rings.
        try await set(host, at("a1", 6))
        time += 5 * Self.minute
        system.ring("Notes: a0")
        for _ in 0..<2 {
            let ringing = await code { try await self.set(host, self.at("more", 60)) }
            XCTAssertEqual(ringing, "too_many")
            time += 30 * Self.minute
            for index in 1..<AlarmHost.perApp { try await set(host, at("a\(index)", 60)) }
            await host.settle()
        }
        system.stop()
        try await set(host, at("more", 60))
        for app in 1..<AlarmHost.perDevice / AlarmHost.perApp {
            for index in 0..<AlarmHost.perApp { try await set(host, at("a\(index)", 60), self.app("app\(app)")) }
        }
        let last = await code { try await self.set(host, self.at("a", 60), self.app("last")) }
        XCTAssertEqual(last, "too_many")
        try await set(host, at("more", 61))
    }

    func testWhatTheSystemOrTheDeviceDoesNotTakeChangesNothing() async throws {
        let host = host()
        let kept = try await set(host, at("tea", 5))
        let before = Set(system.alarms.keys)
        for (outcome, expected) in [(AlarmOutcome.denied, "system_denied"), (.full, "too_many"), (.failed, "internal")] {
            system.outcome = outcome
            for id in ["tea", "egg"] {
                let refused = await code { try await self.set(host, self.at(id, 9)) }
                XCTAssertEqual(refused, expected)
            }
        }
        system.outcome = .set
        system.state = .alarmsOff
        let denied = await code { try await self.set(host, self.at("egg", 9)) }
        XCTAssertEqual(denied, "system_denied")
        system.state = AlarmReadiness(.ready)
        try lock(avery, 0o500)
        let unwritable = await code { try await self.set(host, self.at("egg", 9)) }
        XCTAssertEqual(unwritable, "internal")
        // Nor is one removed; but one that rings ends, whatever becomes of the rest.
        system.ring("Notes: tea")
        let unremoved = await code { try await host.remove(self.avery, "notes", "tea") }
        XCTAssertEqual(unremoved, "internal")
        XCTAssertEqual(system.titles(.ringing), [])
        try lock(avery, 0o700)
        for host in [host, self.host()] {
            let list = await host.list(avery, "notes")
            XCTAssertEqual(list, [kept])
        }
        XCTAssertEqual(before.count, 1)
        XCTAssertEqual(system.titles(), ["Notes: tea"])
    }

    /// Where the system never asked, setting one would ask: only over the App
    /// that sets it.
    func testTheSystemAsksOnlyOverTheAppThatSetsOne() async throws {
        let host = host()
        try await set(host, at("tea", 5))
        system.alarms = [:]
        system.state = AlarmReadiness(.unasked)
        let refused = await code { try await self.set(host, self.at("egg", 5), asking: false) }
        XCTAssertEqual(refused, "not_in_front")
        await self.host().settle()
        await host.renamed(avery, "notes", name: "Memo", slug: "memo")
        XCTAssertFalse(system.askedByItself)
        // Kept all the while, and set once the system lets it.
        system.state = AlarmReadiness(.limited)
        await host.settle()
        XCTAssertEqual(system.titles(), ["Notes: tea"])
    }

    func testAlarmsSetAtOnceAreAllKept() async throws {
        let host = host()
        try await withThrowingTaskGroup(of: Void.self) { group in
            for index in 1...5 {
                let alarm = try at("a\(index)", index)
                group.addTask { @MainActor in try await self.set(host, alarm) }
            }
            try await group.waitForAll()
        }
        let kept = await ids(self.host())
        XCTAssertEqual(kept, ["a1", "a2", "a3", "a4", "a5"])
    }

    // MARK: - What the device kept

    /// Before the device's first unlock, say: what it kept is not lost, nor
    /// to be written over, and the system's alarms are not strangers.
    func testAlarmsThatCannotBeReadNowAreNotNone() async throws {
        try await set(host(), at("tea", 60))
        let before = try Data(contentsOf: file())
        try readable(false)
        let host = host()
        await host.settle()
        XCTAssertEqual(system.titles(), ["Notes: tea"])
        let refused = await code { try await self.set(host, self.at("egg", 60)) }
        XCTAssertEqual(refused, "internal")
        let unremoved = await code { try await host.remove(self.avery, "notes", "tea") }
        XCTAssertEqual(unremoved, "internal")
        try readable(true)
        XCTAssertEqual(try Data(contentsOf: file()), before)
        let kept = await ids(host)
        XCTAssertEqual(kept, ["tea"])
        try await set(host, at("egg", 61))
        XCTAssertEqual(system.titles(), ["Notes: egg", "Notes: tea"])
        // Nor where the device does not say which accounts it has.
        let accounts = directories.account(avery).deletingLastPathComponent()
        try lock(accounts, 0o300)
        let blind = self.host()
        await blind.settle()
        let unknown = await code { try await self.set(blind, self.at("rice", 60)) }
        try lock(accounts, 0o700)
        XCTAssertEqual(unknown, "internal")
        XCTAssertEqual(system.titles(), ["Notes: egg", "Notes: tea"])
        // The same user signs in again: only the other accounts' go.
        try readable(false)
        await self.host().signedOut(origin, except: "u1")
        XCTAssertEqual(system.titles(), ["Notes: egg", "Notes: tea"])
        XCTAssertTrue(FileManager.default.fileExists(atPath: file().path))
        // A sign-out ends them all the same.
        await self.host().signedOut(origin)
        XCTAssertTrue(system.alarms.isEmpty)
        XCTAssertFalse(FileManager.default.fileExists(atPath: file().path))
    }

    func testADamagedRecordIsLostWithItsAlarmsAndOneDamagedEntryLosesNoOther() async throws {
        try await set(host(), at("tea", 60))
        try await set(host(), at("egg", 61))
        let text = try String(contentsOf: file(), encoding: .utf8)
        try text.replacingOccurrences(of: "\"title\":\"tea\"", with: "\"title\":3")
            .write(to: file(), atomically: true, encoding: .utf8)
        var kept = await ids(host())
        XCTAssertEqual(kept, ["egg"])
        XCTAssertEqual(system.titles(), ["Notes: egg"])
        // Another account's file is nobody's.
        let blake = DeviceAccount(origin: origin, user: "u2")
        try FileManager.default.createDirectory(at: directories.account(blake), withIntermediateDirectories: true)
        try FileManager.default.moveItem(at: file(), to: file(blake))
        failures = 0
        let host = host()
        await host.settle()
        XCTAssertEqual(failures, 1)
        XCTAssertTrue(system.alarms.isEmpty)
        try await set(host, at("rice", 60))
        kept = await ids(self.host())
        XCTAssertEqual(kept, ["rice"])
    }

    /// The file parses, but no App could have set such an alarm: counting
    /// with it would end the app at each start.
    func testAnEntryWithValuesOutOfRangeIsLost() async throws {
        try await set(host(), at("tea", 5))
        try await set(host(), daily("wake"))
        try await set(host(), once("nap", "11:00"))
        let whole = try JSONSerialization.jsonObject(with: Data(contentsOf: file())) as! [String: Any]
        let entries = whole["alarms"] as! [[String: Any]]
        XCTAssertEqual(entries.count, 3)
        let wrong: [(Int, (inout [String: Any]) -> Void)] = [
            (0, { $0["next"] = Int.min }),
            (0, { $0["next"] = Int.max }),
            (0, { $0["day"] = "999999999999-01-01" }),
            (1, { record in
                var alarm = record["alarm"] as! [String: Any]
                alarm["time"] = "99:99"
                record["alarm"] = alarm
            }),
            (1, { record in
                var alarm = record["alarm"] as! [String: Any]
                alarm["weekdays"] = [0, 1]
                record["alarm"] = alarm
            }),
        ]
        for (at, change) in wrong {
            var damaged = entries[at]
            var record = damaged["record"] as! [String: Any]
            change(&record)
            damaged["record"] = record
            var book = whole
            book["alarms"] = [damaged, entries[2]]
            try JSONSerialization.data(withJSONObject: book).write(to: file())
            let left = await ids(host())
            XCTAssertEqual(left, ["nap"])
        }
    }

    func testASystemThatDoesNotSayWhatItHasIsLeftAsItIs() async throws {
        try await set(host(), at("tea", 60))
        system.alarms[UUID()] = system.alarms.values.first
        system.silent = true
        await host().settle()
        XCTAssertEqual(system.alarms.count, 2)
        XCTAssertEqual(system.given.count, 1)
    }

    // MARK: - What ends them

    func testAnExpiredSessionKeepsTheAlarmsAndASignOutEndsThem() async throws {
        let host = host()
        try await set(host, at("tea", 5))
        session = nil
        system.alarms = [:]
        await self.host().settle()
        XCTAssertEqual(system.titles(), ["Notes: tea"])
        await host.signedOut("https://other.example.test")
        XCTAssertEqual(system.titles(), ["Notes: tea"])
        await host.signedOut(origin)
        XCTAssertTrue(system.alarms.isEmpty)
        XCTAssertFalse(FileManager.default.fileExists(atPath: file().path))
    }

    func testAnotherAccountsAlarmsDoNotStay() async throws {
        for running in [false, true] {
            session = ("token-1", HostUser(id: "u1", name: "Avery", email: nil))
            let host = host()
            try await set(host, at("tea", 5))
            session = ("token-2", HostUser(id: "u2", name: "Blake", email: nil))
            let blake = DeviceAccount(origin: origin, user: "u2")
            _ = try await host.set(blake, app(), slug: "notes", at("egg", 5), asking: true)
            if running { await host.signedOut(origin, except: "u2") } else { await self.host().settle() }
            XCTAssertEqual(system.titles(), ["Notes: egg"])
            XCTAssertFalse(FileManager.default.fileExists(atPath: file().path))
        }
    }

    func testAnAnswerThatComesAfterTheSignOutOrAWithdrawalSetsNothing() async throws {
        for signsOut in [false, true] {
            let host = host()
            let asked = Gate()
            system.asked = asked
            let alarm = try at("tea", 5)
            let setting = Task { await self.code { try await self.set(host, alarm) } }
            await asked.waiting()
            if signsOut {
                session = nil
                await host.signedOut(origin)
            } else {
                consent = false
                await host.withdrawn(avery, "notes")
            }
            asked.open()
            let refused = await setting.value
            XCTAssertEqual(refused, signsOut ? "unavailable" : "not_consented")
            XCTAssertTrue(system.given.isEmpty)
            XCTAssertFalse(FileManager.default.fileExists(atPath: file().path))
            consent = true
        }
    }

    func testASignOutWhileTheSystemSetsOneTakesItWithIt() async throws {
        let host = host()
        let gate = Gate()
        system.setting = gate
        let alarm = try at("tea", 5)
        let setting = Task { await self.code { try await self.set(host, alarm) } }
        await gate.waiting()
        session = nil
        let signOut = Task { await host.signedOut(self.origin) }
        await Task.yield()
        gate.open()
        _ = await setting.value
        await signOut.value
        XCTAssertEqual(system.given.count, 1)
        XCTAssertTrue(system.alarms.isEmpty)
        XCTAssertFalse(FileManager.default.fileExists(atPath: file().path))
    }

    /// What ended them could not be written, or the app stopped first.
    func testAlarmsThatEndedWhileTheAppWasGoneAreGoneAtTheNextStart() async throws {
        try await set(host(), at("tea", 5))
        consent = nil
        await host().settle()
        XCTAssertEqual(system.titles(), ["Notes: tea"], "a consent that cannot be read ends nothing")
        consent = false
        await host().settle()
        XCTAssertTrue(system.alarms.isEmpty)
        consent = true
        let kept = await ids(host())
        XCTAssertEqual(kept, [])

        try await set(host(), at("tea", 5))
        signedOut = true
        session = nil
        await host().settle()
        XCTAssertTrue(system.alarms.isEmpty)
        XCTAssertFalse(FileManager.default.fileExists(atPath: file().path))
    }

    func testAnEndThatCouldNotBeWrittenIsWrittenLater() async throws {
        let host = host()
        try await set(host, at("tea", 5))
        try lock(avery, 0o500)
        await host.withdrawn(avery, "notes")
        XCTAssertTrue(system.alarms.isEmpty)
        try lock(avery, 0o700)
        await host.settle()
        // Not even with a later consent.
        await self.host().settle()
        XCTAssertTrue(system.alarms.isEmpty)
    }

    /// The system was told the name with the alarm.
    func testAnAlarmRingsUnderTheAppsNameNow() async throws {
        let host = host()
        try await set(host, at("tea", 5))
        try await set(host, at("egg", 5), app("other", name: "Other"))
        await host.renamed(avery, "notes", name: "Memo", slug: "memo")
        XCTAssertEqual(system.titles(), ["Memo: tea", "Other: egg"])
        await host.renamed(avery, "notes", name: "Memo", slug: "memo")
        XCTAssertEqual(system.given.count, 3)
        system.outcome = .failed
        await host.renamed(avery, "notes", name: "Pad", slug: "memo")
        XCTAssertEqual(system.titles(), ["Memo: tea", "Other: egg"])
        system.outcome = .set
        await self.host().renamed(avery, "notes", name: "Pad", slug: "memo")
        XCTAssertEqual(system.titles(), ["Other: egg", "Pad: tea"])
    }

    // MARK: - The App's calls

    func testAnAppsCallsAnswerAsTheContractSays() async throws {
        let calls = AlarmCalls(host: host(), account: avery, slug: "notes", asking: { true })
        XCTAssertEqual(calls.methods.subtracting(calls.withoutConsent), ["set"])
        func call(_ method: String, _ args: [String: Any] = [:]) async -> NSDictionary {
            NSDictionary(dictionary: await calls.call(method, args, scope: app()))
        }
        let next = time + 5 * Self.minute
        let tea: [String: Any] = ["id": "tea", "title": "Tea", "at": next, "next": next]
        let set = await call("set", ["id": "tea", "title": " Tea ", "at": next])
        XCTAssertEqual(set, ["ok": true, "alarm": tea])
        let list = await call("list")
        XCTAssertEqual(list, ["ok": true, "alarms": [tea]])
        for (method, args) in [("set", ["id": "tea"]), ("remove", ["id": ""])] {
            let refused = await call(method, args)
            XCTAssertEqual(refused["code"] as? String, "invalid_argument", method)
        }
        for _ in 0..<2 {
            let removed = await call("remove", ["id": "tea"])
            XCTAssertEqual(removed, ["ok": true])
        }
        consent = nil
        system.state = .alarmsOff
        let status = await call("status")
        XCTAssertEqual(status, ["ok": true, "consent": false, "system": "denied", "reasons": ["alarms-off"]])
    }
}
