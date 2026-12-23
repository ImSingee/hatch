import Foundation

/// How long a test waits for what the app does before it fails. CI's
/// Simulator takes a minute for what a Mac does in two seconds, so this is
/// far more than any test needs; it only ends one whose app is stuck, soon
/// enough for the job to still say so.
let patience: TimeInterval = 300

/// Waits until `done`, or until `patience` ran out: the assertions after it
/// say what is missing.
@MainActor
func waitUntil(_ done: () -> Bool) async throws {
    let end = Date().addingTimeInterval(patience)
    while !done(), Date() < end {
        try await Task.sleep(nanoseconds: 100_000_000)
    }
}
