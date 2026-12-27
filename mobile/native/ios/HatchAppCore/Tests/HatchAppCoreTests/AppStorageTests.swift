import Foundation
import XCTest

@testable import HatchAppCore

final class AppStorageTests: XCTestCase {
    private var instance: URL!

    override func setUpWithError() throws {
        instance = FileManager.default.temporaryDirectory.appendingPathComponent("instance-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: instance, withIntermediateDirectories: true)
    }

    @discardableResult
    private func save(_ account: String) throws -> URL {
        let storage = AppStorage.accountDirectory(instance, accountKey: account).appendingPathComponent("storage/app-1")
        try FileManager.default.createDirectory(at: storage, withIntermediateDirectories: true)
        try Data("an unsent form".utf8).write(to: storage.appendingPathComponent("draft"))
        return storage
    }

    func testAnAccountNeverOpensWhatAnotherSaved() throws {
        let first = try save("account-a")
        // Whatever happens to the first account's data, the next account's
        // Apps look elsewhere.
        let next = AppStorage.accountDirectory(instance, accountKey: "account-b").appendingPathComponent("storage/app-1")
        XCTAssertNotEqual(first.standardizedFileURL.path, next.standardizedFileURL.path)
    }

    /// A sign-out ends what each of them plays by these: they are the URLs
    /// the accounts were opened with.
    func testTheAccountsOfAnInstance() throws {
        XCTAssertEqual(try AppStorage.accountDirectories(instance), [])
        try save("account-a")
        try save("account-b")
        XCTAssertEqual(
            Set(try AppStorage.accountDirectories(instance)),
            Set(["account-a", "account-b"].map { AppStorage.accountDirectory(instance, accountKey: $0) }))
    }

    func testADeletionThatFailedLeavesNothingTheNextAccountOpens() throws {
        // Permissions are how the deletion is made to fail; root ignores them.
        try XCTSkipIf(getuid() == 0, "root ignores file permissions")
        let first = try save("account-a")
        let files = FileManager.default
        try files.setAttributes([.posixPermissions: 0o500], ofItemAtPath: first.path)
        try files.setAttributes([.posixPermissions: 0o500], ofItemAtPath: instance.path)
        defer {
            try? files.setAttributes([.posixPermissions: 0o700], ofItemAtPath: instance.path)
            try? files.setAttributes([.posixPermissions: 0o700], ofItemAtPath: first.path)
        }
        XCTAssertFalse(AppStorage.forget(instance))
        XCTAssertTrue(files.fileExists(atPath: first.appendingPathComponent("draft").path))
        // After a restart (AppStorage keeps nothing in memory) another account
        // signs in: its Apps open their own, empty storage.
        let next = AppStorage.accountDirectory(instance, accountKey: "account-b").appendingPathComponent("storage/app-1")
        XCTAssertFalse(files.fileExists(atPath: next.path))
        XCTAssertFalse(next.standardizedFileURL.path.hasPrefix(first.standardizedFileURL.path))
    }

    func testSigningOutDeletesWhatAppsSaved() throws {
        try save("account-a")
        try save("account-b")
        XCTAssertTrue(AppStorage.forget(instance))
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: instance.path), [])
        // Nothing saved: nothing to delete.
        XCTAssertTrue(AppStorage.forget(instance))
    }

    func testWhatASignOutMovedAsideGoesAtLaunchAndNothingElse() throws {
        let kept = try save("account-a")
        // A sign-out stopped after moving the accounts aside.
        let files = FileManager.default
        let forgotten = instance.appendingPathComponent("accounts-forgotten-\(UUID().uuidString)")
        try files.createDirectory(at: forgotten, withIntermediateDirectories: true)
        try Data("draft".utf8).write(to: forgotten.appendingPathComponent("draft"))
        AppStorage.deleteForgotten(instance)
        XCTAssertFalse(files.fileExists(atPath: forgotten.path))
        XCTAssertTrue(files.fileExists(atPath: kept.appendingPathComponent("draft").path))
        // An instance with nothing kept yet.
        AppStorage.deleteForgotten(instance.appendingPathComponent("missing"))
    }

    func testASignOutMovesEveryAccountAsideAtOnceAndDeletesItLater() throws {
        let first = try save("account-a")
        try save("account-b")
        XCTAssertTrue(AppStorage.moveAside(instance))
        let files = FileManager.default
        // No account opens it any more, but it is still there until deleted.
        XCTAssertFalse(files.fileExists(atPath: first.path))
        let names = try files.contentsOfDirectory(atPath: instance.path)
        XCTAssertEqual(names.count, 1)
        XCTAssertTrue(names[0].hasPrefix("accounts-forgotten-"))
        XCTAssertTrue(AppStorage.deleteForgotten(instance))
        XCTAssertEqual(try files.contentsOfDirectory(atPath: instance.path), [])
        // Nothing saved: nothing to move.
        XCTAssertTrue(AppStorage.moveAside(instance))
    }
}
