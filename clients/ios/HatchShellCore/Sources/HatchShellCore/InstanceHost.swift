import Foundation
import HatchAppCore

/// Where the host keeps the saved instances: their list (no secrets) and a
/// session token per origin (the Keychain in the app).
public protocol InstanceStorage: AnyObject {
    func loadRecords() -> Data?
    /// False when the list could not be written.
    @discardableResult func saveRecords(_ data: Data) -> Bool
    func token(for origin: String) -> String?
    func setToken(_ token: String?, for origin: String)
}

/// Time for the sign-in's polling, replaceable in tests.
public protocol HostClock: Sendable {
    func now() -> Date
    func sleep(seconds: Double) async
}

public struct SystemClock: HostClock {
    public init() {}
    public func now() -> Date { Date() }
    public func sleep(seconds: Double) async {
        try? await Task.sleep(nanoseconds: UInt64(max(0, seconds) * 1e9))
    }
}

/// What the instance host asks of the app.
@MainActor
public protocol InstanceHostDelegate: AnyObject {
    /// Stop the running engine (ending its App sessions) and start one for
    /// `role`, after the call that asked has answered.
    func instanceHost(start role: HostContract.Role)
    /// A sign-in the picker started ended: send `signIn.ended`.
    func instanceHost(signInEnded attemptId: String, outcome: String)
    /// Before a session is revoked by a sign-out or a removal: drop the
    /// device's push registration there (step 4 of `session.signOut`).
    /// `token` is nil when the stored session could not be read: the push
    /// key goes all the same.
    func instanceHost(willSignOut origin: String, token: String?) async
    /// A sign-out ended: what it moved aside can be deleted, in the
    /// background.
    func instanceHost(signedOut origin: String)
    /// The instance refused the session: its push key goes, as the device
    /// registration went with the session.
    func instanceHost(expired origin: String)
    /// A sign-in saved a session in place of the instance's earlier one,
    /// which is revoked and takes the device registration with it: its
    /// push key goes, before the new session's engine starts.
    func instanceHost(replaced origin: String)
    /// The instance was forgotten: delete everything kept for it (its
    /// packages, trust store and storage) once the work still under way for
    /// it stopped. A removal answers, and the instance can be added again,
    /// only after this returns.
    func instanceHost(removed origin: String) async
}

/// The saved instances and their sessions, and the instance picker's calls
/// (`docs/platform-ui-host.md`, "The instance picker"). The app answers the
/// picker's calls through it only from the engine it started as the picker.
@MainActor
public final class InstanceHost {
    /// How long a sign-out or a removal waits for the instance to revoke the
    /// session: less than the UI waits for the answer (30 seconds).
    public static let revokeDeadline: TimeInterval = 20

    struct Entry: Codable, Equatable {
        var origin: String
        var user: HostUser?
        var expired: Bool
        /// A sign-out began and has not ended: the instance has no session
        /// until one ends, at the latest at the next launch.
        var signingOut: Bool?
    }

    struct Saved: Codable, Equatable {
        var instances: [Entry] = []
        var current: String?
    }

    public weak var delegate: InstanceHostDelegate?
    private let storage: InstanceStorage
    private let client: InstanceClient
    private let clock: HostClock
    /// Plain `http://` on loopback (development builds only).
    private let allowLoopbackHTTP: Bool
    private var saved = Saved()

    private struct Attempt {
        let id: String
        let origin: String
    }

    private var attempt: Attempt?
    private var attempts = 0
    /// Counts `beginSignIn` calls: the latest one wins.
    private var begins = 0
    /// Removals deleting what was kept for an instance: adding it again
    /// waits for them.
    private var removals: [String: Task<Void, Never>] = [:]
    /// Sign-outs under way: from the start of one, no engine gets the
    /// instance's session and no sign-in to it begins.
    private var signOuts: [String: Task<Void, Never>] = [:]
    /// Called when a sign-in begins waiting for a sign-out (tests wait for
    /// it).
    var waitsForSignOut: (() -> Void)?
    /// Work the host started and does not wait for: sign-ins it follows and
    /// sessions it gives back.
    private var background: [Task<Void, Never>] = []

    public init(
        storage: InstanceStorage, client: InstanceClient, clock: HostClock = SystemClock(),
        allowLoopbackHTTP: Bool
    ) {
        self.storage = storage
        self.client = client
        self.clock = clock
        self.allowLoopbackHTTP = allowLoopbackHTTP
        load()
    }

    // MARK: - State

    private func load() {
        guard let data = storage.loadRecords(), let decoded = try? JSONDecoder().decode(Saved.self, from: data)
        else { return }
        var instances: [Entry] = []
        for entry in decoded.instances {
            guard let origin = InstanceOrigin.normalize(entry.origin), origin == entry.origin, takes(origin),
                !instances.contains(where: { $0.origin == origin })
            else { continue }
            instances.append(entry)
        }
        saved = Saved(
            instances: instances,
            current: decoded.current.flatMap { current in instances.contains { $0.origin == current } ? current : nil })
    }

    @discardableResult
    private func persist() -> Bool {
        guard let data = try? JSONEncoder().encode(saved) else { return false }
        return storage.saveRecords(data)
    }

    /// Plain http (loopback only) in development builds; a build that
    /// takes none also drops an http instance another build saved.
    private func takes(_ origin: String) -> Bool {
        allowLoopbackHTTP || origin.hasPrefix("https://")
    }

    private func index(_ origin: String) -> Int? { saved.instances.firstIndex { $0.origin == origin } }

    /// Moves an instance to the top, as the one used last.
    private func use(_ origin: String) {
        guard let at = index(origin) else { return }
        let entry = saved.instances.remove(at: at)
        saved.instances.insert(entry, at: 0)
        saved.current = origin
    }

    /// The app made for one App has its instance alone, saved before anyone
    /// signs in. Any other, which a build made for another address saved,
    /// is signed out and removed.
    public func keepOnly(_ origin: String) {
        if index(origin) == nil { saved.instances.insert(Entry(origin: origin, user: nil, expired: false), at: 0) }
        saved.current = origin
        persist()
        for other in origins where other != origin { run { [weak self] in _ = await self?.remove(other) } }
    }

    /// The instance's signed-in engine could not start: it is no longer the
    /// one the host runs, at launch or in the picker's list, and keeps its
    /// session for the user to try again.
    public func couldNotStart(_ origin: String) {
        guard saved.current == origin else { return }
        saved.current = nil
        persist()
    }

    /// The engine to start at launch: the instance used last if it has a
    /// session, else the picker.
    public var launchRole: HostContract.Role {
        if let current = saved.current, session(for: current) != nil { return .signedIn(origin: current) }
        return .picker
    }

    /// The instance's session: its token and user, while it has one.
    public func session(for origin: String) -> (token: String, user: HostUser)? {
        guard signOuts[origin] == nil, let at = index(origin), !saved.instances[at].expired,
            saved.instances[at].signingOut != true, let user = saved.instances[at].user,
            let token = storage.token(for: origin), SessionToken.isValid(token)
        else { return nil }
        return (token, user)
    }

    /// Whose session `origin` has or had last: until the user signs out,
    /// also once the instance refused it (`expired`).
    public func account(for origin: String) -> (user: HostUser, expired: Bool)? {
        guard signOuts[origin] == nil, let at = index(origin), saved.instances[at].signingOut != true,
            let user = saved.instances[at].user
        else { return nil }
        return (user, saved.instances[at].expired)
    }

    /// The saved instances that are signed in, by the saved list alone: one
    /// whose token cannot be read now is one of them.
    public var signedInOrigins: [String] {
        saved.instances.filter {
            $0.user != nil && !$0.expired && $0.signingOut != true && signOuts[$0.origin] == nil
        }.map(\.origin)
    }

    /// Whether a saved instance is signed in: what the last user chose (the
    /// language of the picker) is kept as long.
    public var anySignedIn: Bool { saved.instances.contains { session(for: $0.origin) != nil } }

    /// `session.get`'s answer for an engine of `origin`.
    public func sessionAnswer(for origin: String) -> Any {
        guard let session = session(for: origin) else { return NSNull() }
        return ["origin": origin, "token": session.token, "user": session.user.json] as [String: Any]
    }

    /// The user's name and email changed on the instance (the foreground
    /// check read them).
    public func update(user: HostUser, for origin: String) {
        guard let at = index(origin), saved.instances[at].user != user else { return }
        saved.instances[at].user = user
        persist()
    }

    /// Something was refused `token` with HTTP 401, which an App's backend or
    /// a reverse proxy may have said: asks the instance whether it refuses
    /// the token too. False for a token that is not the saved session's.
    public func confirmsRefusal(origin: String, token: String) async -> Bool {
        guard session(for: origin)?.token == token else { return false }
        return await client.checkSession(origin, token: token) == .refused
    }

    /// The instance refused `token`: the session ended. Answers whether it
    /// was the saved session (a refusal of an older token changes nothing).
    @discardableResult
    public func expire(origin: String, token: String) -> Bool {
        guard let at = index(origin), storage.token(for: origin) == token else { return false }
        storage.setToken(nil, for: origin)
        saved.instances[at].expired = true
        persist()
        delegate?.instanceHost(expired: origin)
        return true
    }

    /// Instances whose sign-out the app stopped in: the launch ends them.
    public var interruptedSignOuts: [String] {
        saved.instances.filter { $0.signingOut == true }.map(\.origin)
    }

    /// Saved instances the user signed out of, also where that did not end
    /// yet: what an account still has there is nobody's. An expired session
    /// is no sign-out.
    public var signedOutOrigins: [String] {
        saved.instances.filter { $0.signingOut == true || $0.user == nil }.map(\.origin)
    }

    /// Signs out of `origin` as `session.signOut` does: `cleanUp` (the App
    /// sessions end and what Apps saved is moved aside), the push
    /// registration, then the session on the instance (offline, it forgets
    /// the session anyway). The instance stays saved, signed out. From its
    /// start until it returns, no engine gets the session (a screen rebuilt
    /// meanwhile starts the picker) and a sign-in to the instance waits.
    /// The start is saved before anything is cleaned up, so an app that
    /// stops on the way comes back signed out, and its launch ends the
    /// sign-out: never signed in with what the Apps saved moved aside.
    /// `cleanUp` is told whether to move what Apps saved aside: not when
    /// the start could not be saved, as an app stopped then would come back
    /// signed in without it. The Apps still end, and the session still goes.
    public func signOut(origin: String, cleanUp: @escaping @MainActor (_ moveAside: Bool) async -> Void = { _ in })
        async
    {
        let previous = signOuts[origin]
        let signOut = Task { [weak self] in
            await previous?.value
            await self?.signingOut(origin, cleanUp: cleanUp)
        }
        signOuts[origin] = signOut
        await signOut.value
        if signOuts[origin] == signOut { signOuts[origin] = nil }
    }

    private func signingOut(_ origin: String, cleanUp: @MainActor (_ moveAside: Bool) async -> Void) async {
        // A sign-in to it under way would land after the sign-out.
        if let attempt, attempt.origin == origin { cancelSignIn(attempt.id) }
        var marked = false
        if let at = index(origin) {
            saved.instances[at].signingOut = true
            marked = persist()
        }
        await cleanUp(marked)
        // A session that cannot be read (the Keychain failed) is not revoked,
        // but this device forgets it all the same.
        let token = storage.token(for: origin)
        await delegate?.instanceHost(willSignOut: origin, token: token)
        if let token { await client.revoke(origin, token: token, timeout: Self.revokeDeadline) }
        // A session saved while this waited (a sign-in approved meanwhile)
        // goes too: the user asked to be signed out.
        if let late = storage.token(for: origin), late != token {
            run { [client] in await client.revoke(origin, token: late) }
        }
        storage.setToken(nil, for: origin)
        if let at = index(origin) {
            saved.instances[at].user = nil
            saved.instances[at].expired = false
            saved.instances[at].signingOut = nil
            persist()
        }
        delegate?.instanceHost(signedOut: origin)
    }

    // MARK: - The picker's calls

    private func shown(_ entry: Entry) -> [String: Any] {
        let signedIn = storage.token(for: entry.origin) != nil && !entry.expired && entry.signingOut != true
        return [
            "origin": entry.origin,
            "user": signedIn ? (entry.user?.json ?? NSNull()) : NSNull(),
            "expired": entry.expired,
        ]
    }

    private func error(_ code: String, _ message: String) -> [String: Any] {
        ["error": ["code": code, "message": message]]
    }

    /// The saved instances' origins.
    public var origins: [String] { saved.instances.map(\.origin) }

    public func list() -> [String: Any] {
        ["instances": saved.instances.map(shown), "current": saved.current as Any? ?? NSNull()]
    }

    /// Saves the instances another app knew, signed out, after those saved
    /// here; one it cannot use is left out. False when they could not be
    /// written.
    public func carryOver(_ origins: [String]) -> Bool {
        let new = origins.filter { InstanceOrigin.normalize($0) == $0 && takes($0) && index($0) == nil }
        guard !new.isEmpty else { return true }
        saved.instances += new.map { Entry(origin: $0, user: nil, expired: false) }
        return persist()
    }

    /// Checks an address and saves it.
    public func add(_ typed: String) async -> [String: Any] {
        guard let origin = InstanceOrigin.normalize(typed), takes(origin)
        else { return error("invalid_origin", "Enter the instance's https:// address.") }
        await removals[origin]?.value
        if let at = index(origin) { return ["instance": shown(saved.instances[at])] }
        switch await client.probe(origin) {
        case .ok: break
        case .unreachable: return error("unreachable", "No answer from the instance.")
        case .notHatch: return error("not_hatch", "This address is not a Hatch instance.")
        }
        // Saved meanwhile by another call.
        if let at = index(origin) { return ["instance": shown(saved.instances[at])] }
        let entry = Entry(origin: origin, user: nil, expired: false)
        saved.instances.insert(entry, at: 0)
        persist()
        return ["instance": shown(entry)]
    }

    /// Signs out there first, cancels a sign-in under way to it, then
    /// forgets the instance with its session.
    public func remove(_ origin: String) async -> [String: Any] {
        guard index(origin) != nil else { return ["removed": false] }
        if let attempt, attempt.origin == origin { cancelSignIn(attempt.id) }
        await signOut(origin: origin)
        guard let at = index(origin) else { return ["removed": false] }
        saved.instances.remove(at: at)
        if saved.current == origin { saved.current = nil }
        // A session saved while the sign-out waited on the instance.
        if let late = storage.token(for: origin) {
            run { [client] in await client.revoke(origin, token: late) }
        }
        storage.setToken(nil, for: origin)
        persist()
        let previous = removals[origin]
        let removal = Task { [weak self] in
            await previous?.value
            await self?.delegate?.instanceHost(removed: origin)
        }
        removals[origin] = removal
        await removal.value
        if removals[origin] == removal { removals[origin] = nil }
        return ["removed": true]
    }

    public func select(_ origin: String) -> [String: Any] {
        guard index(origin) != nil else { return error("not_found", "This instance is not saved.") }
        guard session(for: origin) != nil else { return error("signed_out", "Sign in to this instance first.") }
        use(origin)
        persist()
        delegate?.instanceHost(start: .signedIn(origin: origin))
        return ["selected": true]
    }

    /// Starts the device login to a saved instance; one at a time.
    public func beginSignIn(_ origin: String) async -> [String: Any] {
        guard index(origin) != nil else { return error("not_found", "This instance is not saved.") }
        // A newer request takes over from this one, even while it waits.
        begins += 1
        let begun = begins
        // Its session is still being forgotten: the new one comes after.
        if let signOut = signOuts[origin] {
            waitsForSignOut?()
            await signOut.value
        }
        guard begun == begins else { return error("cancelled", "The sign-in was given up.") }
        guard index(origin) != nil else { return error("not_found", "This instance is not saved.") }
        if let attempt { cancelSignIn(attempt.id) }
        attempts += 1
        let id = "sign-in-\(attempts)-\(UUID().uuidString.prefix(8))"
        attempt = Attempt(id: id, origin: origin)
        let answer = await client.requestDeviceCode(origin)
        guard live(id) else {
            return error("cancelled", "The sign-in was given up.")
        }
        guard case .code(let code) = answer,
            let page = SignInPage.check(origin: origin, page: code.verificationUrl, userCode: code.userCode)
        else {
            attempt = nil
            if answer == .unreachable { return error("unreachable", "No answer from the instance.") }
            if answer == .unavailable { return error("unavailable", "The instance cannot serve now.") }
            if case .code(let code) = answer, SignInPage.elsewhere(origin: origin, page: code.verificationUrl) {
                return error("other_origin", "The instance knows itself by another address.")
            }
            return error("refused", "The instance did not start a sign-in. It may be too old for this app.")
        }
        let expiresAt = clock.now().addingTimeInterval(TimeInterval(code.expiresIn))
        run { [weak self] in
            await self?.follow(id: id, origin: origin, code: code, expiresAt: expiresAt)
        }
        return [
            "attemptId": id, "userCode": code.userCode, "verificationUrl": page,
            "expiresAt": Int64((expiresAt.timeIntervalSince1970 * 1000).rounded()),
        ]
    }

    /// Stops polling; a token that still arrives is revoked, never saved.
    public func cancelSignIn(_ attemptId: String) {
        guard attempt?.id == attemptId else { return }
        attempt = nil
    }

    /// Gives up the sign-in under way, if any, and one still waiting for a
    /// sign-out to begin: the picker that asked is gone, and an approval
    /// must not switch the app on its own.
    public func cancelSignIn() {
        attempt = nil
        begins += 1
    }

    private func live(_ id: String) -> Bool { attempt?.id == id }

    private func ended(_ id: String, _ outcome: String) {
        guard live(id) else { return }
        attempt = nil
        delegate?.instanceHost(signInEnded: id, outcome: outcome)
    }

    /// Polls until the user approves, declines or the request expires, then
    /// checks the session and the instance's host contract before it saves it.
    private func follow(id: String, origin: String, code: InstanceClient.DeviceCode, expiresAt: Date) async {
        var interval = Double(code.interval)
        while clock.now() < expiresAt {
            await clock.sleep(seconds: min(interval, max(0, expiresAt.timeIntervalSince(clock.now()))))
            guard live(id) else { return }
            if clock.now() >= expiresAt { break }
            // A poll under way runs to its answer.
            let poll = await client.poll(origin, deviceCode: code.deviceCode)
            guard live(id) else {
                if case .approved(let token) = poll { await client.revoke(origin, token: token) }
                return
            }
            switch poll {
            case .pending, .unavailable: continue
            case .slowDown:
                interval += 5
                continue
            case .denied: return ended(id, "denied")
            case .expired: return ended(id, "expired")
            case .failed: return ended(id, "failed")
            case .approved(let token):
                return await approved(id: id, origin: origin, token: token)
            }
        }
        ended(id, "expired")
    }

    private func approved(id: String, origin: String, token: String) async {
        let check = await client.checkSession(origin, token: token)
        guard live(id) else { return void(await client.revoke(origin, token: token)) }
        guard case .user(let user) = check else {
            await client.revoke(origin, token: token)
            return ended(id, "failed")
        }
        // An instance whose platform UI needs another host contract: the
        // session goes before anything uses it.
        let major = await client.platformUiMajor(origin, token: token)
        guard live(id) else { return void(await client.revoke(origin, token: token)) }
        if let major, major != HostContract.major {
            await client.revoke(origin, token: token)
            return ended(id, major > HostContract.major ? "too_new" : "too_old")
        }
        guard let at = index(origin) else {
            await client.revoke(origin, token: token)
            return ended(id, "failed")
        }
        let previous = storage.token(for: origin)
        storage.setToken(token, for: origin)
        // A session the device cannot keep (no Keychain) is given back
        // rather than run once and lost.
        let kept = storage.token(for: origin)
        guard kept == token else {
            // Nor is the session it replaced, once the write dropped it: said
            // at once, not when the instance has answered.
            let dropped = kept == previous ? nil : previous
            if dropped != nil { delegate?.instanceHost(replaced: origin) }
            await client.revoke(origin, token: token)
            if let dropped { await client.revoke(origin, token: dropped) }
            return ended(id, "failed")
        }
        let before = saved
        saved.instances[at].user = user
        saved.instances[at].expired = false
        // A sign-out that stopped short (the app stopped in it): this
        // session replaces the one it left.
        saved.instances[at].signingOut = nil
        use(origin)
        // A session the saved list does not name would be lost, or revoked
        // as an unfinished sign-out's, at the next launch: given back, and
        // the session it would replace kept.
        guard persist() else {
            saved = before
            storage.setToken(previous, for: origin)
            await client.revoke(origin, token: token)
            return ended(id, "failed")
        }
        // A session the instance still had for this device is replaced.
        if let previous, previous != token {
            delegate?.instanceHost(replaced: origin)
            run { [client] in await client.revoke(origin, token: previous) }
        }
        ended(id, "signed_in")
        delegate?.instanceHost(start: .signedIn(origin: origin))
    }

    private func void(_: Bool) {}

    private func run(_ work: @escaping @MainActor () async -> Void) {
        background.removeAll { $0.isCancelled }
        // Not part of the engine call that started it.
        background.append(Task { await CallScope.$current.withValue(nil) { await work() } })
    }

    /// Waits until the work the host started has finished, including work
    /// that work started.
    func settled() async {
        while !background.isEmpty {
            let running = background
            background.removeAll()
            for task in running { await task.value }
        }
    }
}
