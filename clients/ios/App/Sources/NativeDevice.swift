import HatchAppCore
import HatchShellCore
import NativeShell
@preconcurrency import PhotosUI
import SafariServices
import UIKit
import UniformTypeIdentifiers

/// What an App's calls of `device` do on screen: the system's pickers, its
/// own browser, the clipboard, the share sheet, and the files it saves
/// (`Downloads`).
@MainActor
final class NativeDevice: NSObject, DeviceShell, DownloadPage {
    /// Copies of what users picked, a directory for each App session.
    static let picked = FileManager.default.temporaryDirectory.appendingPathComponent("Picked", isDirectory: true)
    /// Files users share from Apps, a directory for each in that of its
    /// instance. No backup takes them.
    static let shared = FileManager.default.temporaryDirectory.appendingPathComponent("Shared", isDirectory: true)
    /// Its session ended: what users shared from the Apps of `origin` goes.
    static func dropShared(_ origin: String) {
        guard let place = places.removeValue(forKey: origin) else { return }
        try? FileManager.default.removeItem(at: place)
    }
    /// The directory of each instance in `shared`, whose name tells nobody
    /// which one it is. A launch starts with none.
    private static var places: [String: URL] = [:]
    /// How long one stays for those who get it, who tell nobody when they
    /// have read it.
    var sharedFor: TimeInterval = 60 * 60
    /// How long a dialog on its way in or out has to get there. A picker, a
    /// process of its own, takes seconds to go on a busy device.
    var arrival: TimeInterval = 10
    /// How long a picker has to come up.
    var start: TimeInterval = 15

    /// A picker the App has up, or what the user picked coming in.
    private final class Picking {
        let controller: UIViewController
        let directory: URL
        let answer: CheckedContinuation<[PickedCopy], Error>
        /// It came up, and may be gone again while the copies come in.
        var wasUp = false
        /// Copies from the photo library under way.
        var loads: [Progress] = []
        /// Those that are there, in the order the user picked them.
        var copies: [Int: PickedCopy] = [:]
        init(_ controller: UIViewController, _ directory: URL, _ answer: CheckedContinuation<[PickedCopy], Error>) {
            self.controller = controller
            self.directory = directory
            self.answer = answer
        }
    }

    private weak var engine: NshAppView?
    private let origin: String
    private let downloads: Downloads
    private let refused: @MainActor () -> Void
    private var picking: Picking?
    /// The share sheet the App has up.
    private weak var sharing: UIViewController?
    /// Set from the call until the picker or the share sheet is up.
    private var opening = false
    private var ended = false

    init(engine: NshAppView, origin: String, downloads: Downloads, unauthorized: @escaping @MainActor () -> Void) {
        self.engine = engine
        self.origin = origin
        self.downloads = downloads
        refused = unauthorized
    }

    var isOnScreen: Bool {
        engine?.isOnScreen == true && UIApplication.shared.applicationState != .background
    }

    func send(_ event: String, _ data: [String: Any]) { engine?.send(event, data) }
    func unauthorized() { refused() }

    func open(_ url: URL) async -> Bool { await UIApplication.shared.open(url) }
    func copy(_ text: String) { UIPasteboard.general.string = text }

    func keepRunning(_ expired: @escaping @MainActor () -> Void) -> @MainActor () -> Void {
        var id = UIBackgroundTaskIdentifier.invalid
        let end = {
            guard id != .invalid else { return }
            UIApplication.shared.endBackgroundTask(id)
            id = .invalid
        }
        id = UIApplication.shared.beginBackgroundTask(withName: "app.hatch.files") {
            MainActor.assumeIsolated {
                expired()
                end()
            }
        }
        return end
    }

    // MARK: - What the user shares

    func beginShare() throws -> URL {
        let place = Self.places[origin] ?? Self.shared.appendingPathComponent(UUID().uuidString, isDirectory: true)
        Self.places[origin] = place
        let directory = place.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        return directory
    }

    func share(_ share: DeviceShare, wanted: @MainActor () -> Bool) async throws {
        guard picking == nil, !opening else { throw Unpicked.busy }
        opening = true
        defer { opening = false }
        let top = try await free()
        guard wanted() else { throw CancellationError() }
        let items: [Any]
        switch share {
        case .words(let text, let url): items = [text, url].compactMap { $0 }
        case .file(let file): items = [file]
        }
        let controller = UIActivityViewController(activityItems: items, applicationActivities: nil)
        // On a wide screen the sheet hangs on something: here on the middle
        // of the App, as nobody says which of its buttons was pressed.
        if let popover = controller.popoverPresentationController, let engine {
            popover.sourceView = engine
            popover.sourceRect = CGRect(x: engine.bounds.midX, y: engine.bounds.midY, width: 0, height: 0)
            popover.permittedArrowDirections = []
        }
        sharing = controller
        let shows = await withCheckedContinuation { (answer: CheckedContinuation<Bool, Never>) in
            var waits: CheckedContinuation<Bool, Never>? = answer
            let tell = { (shows: Bool) in
                waits?.resume(returning: shows)
                waits = nil
            }
            top.present(controller, animated: true) { tell(true) }
            Task {
                // UIKit drops without a word what it cannot show now.
                try? await Task.sleep(nanoseconds: UInt64(start * 1e9))
                tell(controller.presentingViewController != nil)
            }
        }
        guard shows else { throw Unpicked.busy }
        if case .file(let file) = share {
            Task.detached { [sharedFor] in
                try? await Task.sleep(nanoseconds: UInt64(sharedFor * 1e9))
                try? FileManager.default.removeItem(at: file.deletingLastPathComponent())
            }
        }
        // The App left meanwhile.
        if ended { Self.takeAway(controller) }
    }

    // MARK: - Files the App saves

    func beginSave(stop: @escaping @MainActor () -> Void) -> (any OutgoingFile)? {
        downloads.hand(from: origin, for: self, stop: stop)
    }
    func save(_ outgoing: any OutgoingFile, _ file: URL) async -> Bool { await downloads.save(outgoing, file) }
    func endSave(_ outgoing: any OutgoingFile) { downloads.drop(outgoing) }

    // MARK: - Files the user picks

    func pick(_ pick: DevicePick, into directory: URL) async throws -> [PickedCopy] {
        guard picking == nil, !opening else { throw Unpicked.busy }
        opening = true
        defer { opening = false }
        let top = try await free()
        let controller = pick.photos ? photos(pick) : documents(pick)
        // A sheet the user swipes away says so to no other.
        controller.presentationController?.delegate = self
        return try await withCheckedThrowingContinuation { answer in
            picking = Picking(controller, directory, answer)
            opening = false
            top.present(controller, animated: true) { [weak self] in
                if let picking = self?.picking, picking.controller === controller {
                    picking.wasUp = true
                } else {
                    // The App left meanwhile, or gave up on it.
                    Self.takeAway(controller)
                }
            }
            Task {
                // UIKit drops without a word what it cannot show now, and a
                // picker is a process of its own, which can take its time.
                try? await Task.sleep(nanoseconds: UInt64(start * 1e9))
                guard let picking, picking.controller === controller, !picking.wasUp,
                    controller.presentingViewController == nil
                else { return }
                finish(.failure(Unpicked.busy))
            }
        }
    }

    /// With whatever stands above it. UIKit takes none away that is still on
    /// its way up: that one goes once it is there (`pick`).
    private static func takeAway(_ controller: UIViewController) {
        if !controller.isBeingPresented { controller.presentingViewController?.dismiss(animated: false) }
    }

    /// What a picker shows over. An App picks from a sheet of its own too, but
    /// not from under a dialog.
    private func free() async throws -> UIViewController {
        for _ in 0..<Int(arrival * 10) {
            guard !ended, let top = engine?.window?.topmost else { break }
            if !top.isBeingPresented, !top.isBeingDismissed {
                let isDialog =
                    top is UIAlertController || top is UIDocumentPickerViewController || top is PHPickerViewController
                    || top is UIImagePickerController || top is UIActivityViewController
                    || top is SFSafariViewController
                if isDialog { break }
                guard isOnScreen else { throw Unpicked.notInFront }
                return top
            }
            try await Task.sleep(nanoseconds: 100_000_000)
        }
        throw Unpicked.busy
    }

    func endPick() {
        ended = true
        if let sharing { Self.takeAway(sharing) }
        guard let picking else { return }
        let controller = picking.controller
        finish(.success([]))
        Self.takeAway(controller)
    }

    private func finish(_ outcome: Result<[PickedCopy], Error>) {
        guard let picking else { return }
        self.picking = nil
        for load in picking.loads { load.cancel() }
        picking.answer.resume(with: outcome)
    }

    private func documents(_ pick: DevicePick) -> UIViewController {
        // A copy of the app's own: the file may be in a cloud, or change.
        let picker = UIDocumentPickerViewController(
            forOpeningContentTypes: PickedTypes.types(pick.types), asCopy: true)
        picker.allowsMultipleSelection = pick.multiple
        picker.shouldShowFileExtensions = true
        picker.delegate = self
        return picker
    }

    private func photos(_ pick: DevicePick) -> UIViewController {
        // Without the photo library's permission: the app sees what the user
        // picks and nothing else.
        var configuration = PHPickerConfiguration()
        configuration.filter = pick.types.contains("video/*") ? .any(of: [.images, .videos]) : .images
        configuration.selectionLimit = pick.multiple ? AppDevice.maxPicked : 1
        // A photo the camera keeps as HEIC comes as JPEG, which a backend and
        // every browser read.
        configuration.preferredAssetRepresentationMode = .compatible
        let picker = PHPickerViewController(configuration: configuration)
        picker.delegate = self
        return picker
    }

    /// A place for the file at `index`, which keeps its own name. Nothing
    /// comes back where the App ended and its files are gone.
    nonisolated static func take(_ file: URL, _ index: Int, _ directory: URL) throws -> PickedCopy {
        let place = directory.appendingPathComponent("\(index)", isDirectory: true)
        try FileManager.default.createDirectory(at: place, withIntermediateDirectories: false)
        let copy = place.appendingPathComponent(file.lastPathComponent)
        try FileManager.default.moveItem(at: file, to: copy)
        return PickedCopy(url: copy, type: PickedTypes.type(of: copy))
    }
}

extension NativeDevice: UIDocumentPickerDelegate, PHPickerViewControllerDelegate,
    UIAdaptivePresentationControllerDelegate
{
    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        guard let picking, picking.controller === controller else { return }
        do {
            finish(.success(try urls.enumerated().map { try Self.take($1, $0, picking.directory) }))
        } catch {
            finish(.failure(Unpicked.failed(error.localizedDescription)))
        }
    }

    func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) { gone(controller) }

    func presentationControllerDidDismiss(_ presentationController: UIPresentationController) {
        gone(presentationController.presentedViewController)
    }

    private func gone(_ controller: UIViewController) {
        guard let picking, picking.controller === controller, picking.loads.isEmpty else { return }
        finish(.success([]))
    }

    func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
        picker.dismiss(animated: true)
        guard let picking, picking.controller === picker, picking.loads.isEmpty else { return }
        guard !results.isEmpty else { return finish(.success([])) }
        let directory = picking.directory
        let count = results.count
        for (index, result) in results.enumerated() {
            let provider = result.itemProvider
            guard let type = PickedTypes.representation(provider.registeredTypeIdentifiers) else {
                return finish(.failure(Unpicked.failed("A picked item is neither a picture nor a video.")))
            }
            let load = provider.loadFileRepresentation(forTypeIdentifier: type) { file, error in
                // The file is gone once this returns.
                let copy = Result {
                    guard let file else { throw error ?? CocoaError(.fileReadUnknown) }
                    return try Self.take(file, index, directory)
                }
                Task { @MainActor in self.came(copy, index, of: count, on: picker) }
            }
            picking.loads.append(load)
        }
    }

    private func came(_ copy: Result<PickedCopy, Error>, _ index: Int, of count: Int, on picker: PHPickerViewController) {
        guard let picking, picking.controller === picker else {
            // It came in as the App ended: `AppDevice` deletes no more.
            if case .success(let copy) = copy {
                try? FileManager.default.removeItem(at: copy.url.deletingLastPathComponent().deletingLastPathComponent())
            }
            return
        }
        switch copy {
        case .success(let copy): picking.copies[index] = copy
        case .failure(let error): return finish(.failure(Unpicked.failed(error.localizedDescription)))
        }
        guard picking.copies.count == count else { return }
        finish(.success(picking.copies.sorted { $0.key < $1.key }.map(\.value)))
    }
}

/// The system's types for what an App asks for, and back.
enum PickedTypes {
    /// Any file when `types` is empty or names one the system does not know,
    /// whose files it would not show; none of the folders it shows as
    /// documents.
    static func types(_ types: [String]) -> [UTType] {
        let known = types.map { type -> [UTType] in
            if type.hasPrefix(".") { return [UTType(filenameExtension: String(type.dropFirst()))].compactMap { $0 } }
            switch type.lowercased() {
            case "image/*": return [.image]
            case "video/*": return [.movie, .video]
            case "audio/*": return [.audio]
            case "text/*": return [.text]
            case let type where type.hasSuffix("/*"): return []
            // One the system makes up for the occasion is no file's.
            case let type: return [UTType(mimeType: type)].compactMap { $0 }.filter { !$0.isDynamic }
            }
        }
        return known.isEmpty || known.contains([]) ? [.data] : known.flatMap { $0 }
    }

    /// The media type of a file, by its name; empty when nobody knows.
    static func type(of file: URL) -> String {
        UTType(filenameExtension: file.pathExtension)?.preferredMIMEType ?? ""
    }

    /// Which of a library item's `identifiers` to copy: one every browser
    /// shows, or else the first picture or video.
    static func representation(_ identifiers: [String]) -> String? {
        let types = identifiers.compactMap { UTType($0) }
        let shown: [UTType] = [.jpeg, .png, .gif, .webP]
        return (types.first(where: shown.contains) ?? types.first { $0.conforms(to: .image) || $0.conforms(to: .movie) })?
            .identifier
    }
}
