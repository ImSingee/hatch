import CryptoKit
import Foundation
import HatchAppCore
import HatchShellCore
import OSLog
import Security
import UIKit
import UserNotifications

/// The APNs token: asked for when push is turned on or refreshed, and handed
/// on whenever the system gives a new one.
@MainActor
final class PushTokens {
    static let shared = PushTokens()
    /// How long a registration waits for the system's answer.
    static let wait: TimeInterval = 30

    private(set) var current: String?
    private var waiters: [UUID: CheckedContinuation<String?, Never>] = [:]
    /// Each waiter's give-up time, stopped once it has its answer.
    private var timers: [UUID: Task<Void, Never>] = [:]
    /// A token other than the last one (or the first) arrived.
    var changed: ((String) -> Void)?

    /// The token, once the system gives one; throws when it gives none in
    /// time or refuses, or the caller is cancelled.
    func request() async throws -> String {
        UIApplication.shared.registerForRemoteNotifications()
        if let current { return current }
        try Task.checkCancellation()
        let id = UUID()
        let token: String? = await withTaskCancellationHandler {
            await withCheckedContinuation { waiter in
                waiters[id] = waiter
                timers[id] = Task { @MainActor [weak self] in
                    try? await Task.sleep(nanoseconds: UInt64(Self.wait * 1_000_000_000))
                    guard !Task.isCancelled else { return }
                    self?.answer(id, nil)
                }
            }
        } onCancel: {
            Task { @MainActor [weak self] in self?.answer(id, nil) }
        }
        try Task.checkCancellation()
        guard let token else { throw URLError(.timedOut) }
        return token
    }

    func received(_ data: Data) {
        let token = data.map { String(format: "%02x", $0) }.joined()
        let previous = current
        current = token
        finish(token)
        // The first token too: a registration may have given up waiting.
        // One that sent it already does not send it again.
        if previous != token { changed?(token) }
    }

    func failed(_ error: Error) {
        Logger(subsystem: "app.hatch.mobile", category: "push").error(
            "no push token: \(String(describing: error), privacy: .public)")
        finish(nil)
    }

    private func finish(_ token: String?) {
        for id in Array(waiters.keys) { answer(id, token) }
    }

    private func answer(_ id: UUID, _ token: String?) {
        timers.removeValue(forKey: id)?.cancel()
        waiters.removeValue(forKey: id)?.resume(returning: token)
    }
}

/// This device's side of push: the system's permission and token, the key
/// shared with the Notification Service Extension (`app.hatch.mobile.push-keys`
/// in the Keychain group both join) and this app's own record per instance.
@MainActor
final class PushDevice: PushPlatform {
    static let keyService = "app.hatch.mobile.push-keys"
    /// `app.hatch.mobile.push-record` in Release; a development build keeps
    /// its own.
    private static let recordService = "\(Bundle.main.bundleIdentifier ?? "app.hatch.mobile").push-record"
    private static let log = Logger(subsystem: "app.hatch.mobile", category: "push")

    /// The group the extension reads keys from, as signed into the app.
    static var sharedGroup: String? {
        guard let group = Bundle.main.object(forInfoDictionaryKey: "HatchSharedKeychainGroup") as? String,
            !group.isEmpty, !group.contains("$(")
        else { return nil }
        return group
    }

    var environment: String {
        Bundle.main.object(forInfoDictionaryKey: "HatchApnsEnvironment") as? String == "production"
            ? "production" : "sandbox"
    }

    var bundleId: String { Bundle.main.bundleIdentifier ?? "" }

    /// The name the user gave the device where the system tells it, else
    /// (since iOS 16 it answers "iPhone" for every one) its model's.
    func deviceName() -> String {
        let device = UIDevice.current
        guard device.name == device.model else { return device.name }
        return DeviceModel.name(DeviceModel.identifier) ?? device.name
    }

    func permission() async -> PushPermission {
        switch await UNUserNotificationCenter.current().notificationSettings().authorizationStatus {
        case .authorized, .provisional, .ephemeral: return .granted
        case .denied: return .denied
        default: return .prompt
        }
    }

    func requestPermission() async -> Bool {
        if await permission() == .prompt {
            _ = try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound])
        }
        return await permission() == .granted
    }

    func apnsToken() async throws -> String {
        try await PushTokens.shared.request()
    }

    func randomBytes(_ count: Int) -> Data {
        var bytes = Data(count: count)
        let status = bytes.withUnsafeMutableBytes { SecRandomCopyBytes(kSecRandomDefault, count, $0.baseAddress!) }
        precondition(status == errSecSuccess, "no random bytes")
        return bytes
    }

    // MARK: - The key the extension reads

    private static func keyQuery(_ kid: String) -> [String: Any] {
        var query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: keyService,
            kSecAttrAccount as String: kid,
        ]
        if let group = sharedGroup { query[kSecAttrAccessGroup as String] = group }
        return query
    }

    func setSharedKey(_ key: Data, kid: String) throws {
        SecItemDelete(Self.keyQuery(kid) as CFDictionary)
        var item = Self.keyQuery(kid)
        item[kSecValueData as String] = key
        // The extension decrypts while the phone is locked.
        item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let status = SecItemAdd(item as CFDictionary, nil)
        guard status == errSecSuccess else { throw KeychainFailure(status: status) }
    }

    func hasSharedKey(kid: String) -> Bool {
        sharedKey(kid: kid) != nil
    }

    static func sharedKey(kid: String) -> SymmetricKey? {
        var query = keyQuery(kid)
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        query[kSecReturnData as String] = true
        var item: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess, let data = item as? Data,
            data.count == 32
        else { return nil }
        return SymmetricKey(data: data)
    }

    func sharedKey(kid: String) -> SymmetricKey? { Self.sharedKey(kid: kid) }

    func removeSharedKey(kid: String) {
        SecItemDelete(Self.keyQuery(kid) as CFDictionary)
    }

    /// Deletes the shared keys no record of this app names: the Expo app's,
    /// whose sessions were signed out with it. False unless every key was
    /// read and every foreign one deleted: an unreadable list of this app's
    /// records is not an empty one, and deletes nothing.
    func removeForeignSharedKeys() -> Bool {
        var query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: Self.keyService,
            kSecMatchLimit as String: kSecMatchLimitAll,
            kSecReturnAttributes as String: true,
        ]
        if let group = Self.sharedGroup { query[kSecAttrAccessGroup as String] = group }
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        if status == errSecItemNotFound { return true }
        guard status == errSecSuccess, let items = result as? [[String: Any]], let records = records() else {
            return false
        }
        let ours = Set(records.map(\.kid))
        var removed = true
        for item in items {
            let account =
                item[kSecAttrAccount as String] as? String
                ?? (item[kSecAttrAccount as String] as? Data).map { String(decoding: $0, as: UTF8.self) }
            guard let account else {
                removed = false
                continue
            }
            if !ours.contains(account) {
                let deleted = SecItemDelete(Self.keyQuery(account) as CFDictionary)
                if deleted != errSecSuccess, deleted != errSecItemNotFound { removed = false }
            }
        }
        return removed
    }

    // MARK: - This app's records

    private static func recordQuery(_ origin: String) -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: recordService,
            kSecAttrAccount as String: origin,
        ]
    }

    func record(for origin: String) -> PushRecord? {
        var query = Self.recordQuery(origin)
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        query[kSecReturnData as String] = true
        var item: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess, let data = item as? Data else {
            return nil
        }
        return PushRecord(reading: data)
    }

    /// This app's records; nil when the Keychain could not list them.
    private func records() -> [PushRecord]? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: Self.recordService,
            kSecMatchLimit as String: kSecMatchLimitAll,
            kSecReturnData as String: true,
        ]
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        if status == errSecItemNotFound { return [] }
        guard status == errSecSuccess, let items = result as? [Data] else { return nil }
        return items.compactMap(PushRecord.init(reading:))
    }

    /// Replaces the record in place: a write that fails leaves the one
    /// before it.
    func setRecord(_ record: PushRecord, for origin: String) throws {
        let data = try JSONEncoder().encode(record)
        let updated = SecItemUpdate(
            Self.recordQuery(origin) as CFDictionary, [kSecValueData as String: data] as CFDictionary)
        if updated == errSecSuccess { return }
        guard updated == errSecItemNotFound else { throw KeychainFailure(status: updated) }
        var item = Self.recordQuery(origin)
        item[kSecValueData as String] = data
        item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let status = SecItemAdd(item as CFDictionary, nil)
        guard status == errSecSuccess else { throw KeychainFailure(status: status) }
    }

    func removeRecord(for origin: String) {
        SecItemDelete(Self.recordQuery(origin) as CFDictionary)
    }

    struct KeychainFailure: Error, CustomStringConvertible {
        let status: OSStatus
        var description: String { "The Keychain refused the push key (OSStatus \(status))." }
    }
}

/// What the app does with a Hatch notification the user opened.
@MainActor
protocol PushOpening: AnyObject {
    /// Opens `open` on `instance`'s engine (`push.opened`, or a page by
    /// `link.open`). `trusted`: the instance's own push, which may switch
    /// to it without asking.
    func open(_ open: HostOpen, instance: String?, trusted: Bool)
    /// Opens a web page or another app's link through the system.
    func openOutside(_ url: URL) async -> Bool
}

/// The app's notification center delegate, set before the launch ends so a
/// tap that launched the app is not lost: Hatch notifications in front, a
/// tap (`push.opened` or the sender's verified link) and an answer sent from
/// the notification itself.
@MainActor
final class PushController: NSObject, UNUserNotificationCenterDelegate {
    static let shared = PushController()
    private static let log = Logger(subsystem: "app.hatch.mobile", category: "push")

    #if DEBUG
        static let allowLoopbackHTTP = true
    #else
        static let allowLoopbackHTTP = false
    #endif

    private let device = PushDevice()
    /// Answers from a notification: no cookies, and no redirects.
    private let transport = URLSessionTransport()
    /// Taps that came before the app's screen.
    private var waiting: [(PushOpening) -> Void] = []
    weak var opener: PushOpening? {
        didSet {
            guard let opener else { return }
            let actions = waiting
            waiting = []
            for action in actions { action(opener) }
        }
    }

    private func withOpener(_ action: @escaping (PushOpening) -> Void) {
        if let opener { action(opener) } else { waiting.append(action) }
    }

    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter, willPresent notification: UNNotification,
        withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
    ) {
        let body = notification.request.content.userInfo["body"] as? [String: Any]
        switch PushPresentation.of(body) {
        case .banner: completionHandler([.banner, .list, .sound])
        case .listOnly: completionHandler([.list])
        case .nothing:
            // A recall removes the notification it recalls (same identifier).
            center.removeDeliveredNotifications(withIdentifiers: [notification.request.identifier])
            completionHandler([])
        }
    }

    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
        withCompletionHandler completionHandler: @escaping () -> Void
    ) {
        let action = response.actionIdentifier
        let content = response.notification.request.content
        let body = content.userInfo["body"] as? [String: Any]
        let text = (response as? UNTextInputNotificationResponse)?.userText
        let category = content.categoryIdentifier
        let thread = content.threadIdentifier
        nonisolated(unsafe) let unsafeBody = body
        nonisolated(unsafe) let done = completionHandler
        Task { @MainActor in
            await self.received(
                action: action, body: unsafeBody, text: text, category: category, thread: thread)
            done()
        }
    }

    private func received(action: String, body: [String: Any]?, text: String?, category: String, thread: String) async {
        if action.hasPrefix(PushReply.optionPrefix) || action == PushReply.textAction {
            // An answer from the notification: never a tap, and never sent
            // without this device's signature over its fields.
            guard
                let reply = PushReply.make(
                    action: action, text: text, body: body, category: category, now: Date(),
                    key: { PushDevice.sharedKey(kid: $0) })
            else { return }
            await send(reply, notificationId: body?["hatchNotificationId"] as? String ?? "", thread: thread)
            return
        }
        guard action == UNNotificationDefaultActionIdentifier || action == PushReply.formAction,
            let tap = PushTap.read(body, allowLoopbackHTTP: Self.allowLoopbackHTTP)
        else { return }
        let notification = tap.opens(action: action, standalone: HatchHost.shared.standalone != nil)
        let record = device.record(for: tap.origin)
        // Switching to its instance without asking needs the extension's
        // signature: a push that skipped it could name any instance.
        let verified = tap.isVerified(record: record)
        // The sender asked for its link instead of the notification. If it
        // is not verified, or nothing opens it, the notification opens.
        if action == UNNotificationDefaultActionIdentifier, let url = tap.verifiedURL(record: record) {
            switch TapAction.of(url, origin: tap.origin, allowLoopbackHTTP: Self.allowLoopbackHTTP) {
            case .page(let link):
                let instance = link.instance ?? tap.origin
                return withOpener { $0.open(.link(path: link.path), instance: instance, trusted: instance == tap.origin) }
            case .outside(let target):
                return withOpener { opener in
                    Task { @MainActor in
                        if await !opener.openOutside(target) {
                            opener.open(notification, instance: tap.origin, trusted: verified)
                        }
                    }
                }
            case .none:
                break
            }
        }
        withOpener { $0.open(notification, instance: tap.origin, trusted: verified) }
    }

    /// Sends an answer while the system may suspend the app: background
    /// time covers the request, which stops when that time runs out. A
    /// refusal is reported on a notification that opens the form.
    private func send(_ reply: PushReply, notificationId: String, thread: String) async {
        let sending = Task { [transport] in try await transport.send(reply.request) }
        let time = BackgroundTime("hatch.reply") { sending.cancel() }
        defer { time.end() }
        var status = 0
        var message: String?
        do {
            let response = try await sending.value
            status = response.status
            let json = try? JSONSerialization.jsonObject(with: response.body) as? [String: Any]
            message = (json?["error"] as? [String: Any])?["message"] as? String
        } catch {
            message = error.localizedDescription
        }
        guard status != 200 else { return }
        Self.log.notice("an answer from a notification was refused: \(status, privacy: .public)")
        let content = UNMutableNotificationContent()
        content.title = (status == 409 ? HostText.answerNotNeeded : .answerNotSent).text()
        content.body = String((message ?? HostText.answerInApp.text()).prefix(300))
        content.threadIdentifier = thread
        content.userInfo = ["body": PushReply.failed(notificationId: notificationId, origin: reply.origin)]
        try? await UNUserNotificationCenter.current().add(
            UNNotificationRequest(identifier: "\(notificationId).reply-failed", content: content, trigger: nil))
    }

    /// Removes what `origin` delivered from Notification Center: an account
    /// signed out, replaced or expired leaves none of its notifications.
    /// With `ids`, only those of its notifications it no longer has.
    func removeDelivered(for origin: String, ids: Set<String>? = nil) {
        Task {
            let center = UNUserNotificationCenter.current()
            let delivered = await center.deliveredNotifications().filter {
                let body = $0.request.content.userInfo["body"] as? [String: Any]
                guard (body?["hatchOrigin"] as? String).flatMap(InstanceOrigin.normalize) == origin else { return false }
                return ids.map { $0.contains(body?["hatchNotificationId"] as? String ?? "") } ?? true
            }.map(\.request.identifier)
            if !delivered.isEmpty { center.removeDeliveredNotifications(withIdentifiers: delivered) }
        }
    }

    /// Without the filtering entitlement a recall leaves a silent
    /// "recalled" placeholder in Notification Center: cleared once the app
    /// is in front.
    func clearRecalledPlaceholders() {
        Task {
            let center = UNUserNotificationCenter.current()
            let recalled = await center.deliveredNotifications().filter {
                PushPresentation.of($0.request.content.userInfo["body"] as? [String: Any]) == .nothing
            }.map(\.request.identifier)
            if !recalled.isEmpty { center.removeDeliveredNotifications(withIdentifiers: recalled) }
        }
    }
}

/// Time the system gives the app in the background, ended once when the
/// work is done or when the system takes it back (`expired` runs first).
@MainActor
private final class BackgroundTime {
    private var id = UIBackgroundTaskIdentifier.invalid

    init(_ name: String, expired: @escaping () -> Void) {
        id = UIApplication.shared.beginBackgroundTask(withName: name) { [weak self] in
            expired()
            self?.end()
        }
    }

    func end() {
        guard id != .invalid else { return }
        UIApplication.shared.endBackgroundTask(id)
        id = .invalid
    }
}
