import ScreenTime
import XCTest

/// The Simulator's Screen Time service, which has to answer before a test
/// opens web views.
///
/// Every WKWebView asks it for the device's settings, and the call keeps a
/// thread of Swift's concurrency pool, which has one per core, until the
/// answer comes. On a Simulator that never ran before the first answer takes
/// minutes, on a fast Mac too. With as many views as the machine has cores (3
/// on CI) no thread is left meanwhile: WebKit starts no load.
@MainActor
enum ScreenTimeService {
    /// Waits for the first answer, and prints how long it took: a moment on a
    /// Simulator that ran before.
    static func awaitAnswer() {
        let start = Date()
        // Nothing public says that a call was answered. So the pool is filled
        // with the calls a web view makes: a task runs after them once they are.
        let calls = (0..<2 * ProcessInfo.processInfo.activeProcessorCount).map { _ in
            STScreenTimeConfigurationObserver(updateQueue: .main)
        }
        calls.forEach { $0.startObserving() }
        // The calls take their threads first.
        RunLoop.main.run(until: Date().addingTimeInterval(1))
        let answered = XCTestExpectation(description: "Screen Time answered")
        Task.detached(priority: .userInitiated) { answered.fulfill() }
        let result = XCTWaiter().wait(for: [answered], timeout: 600)
        calls.forEach { $0.stopObserving() }
        let seconds = Int(Date().timeIntervalSince(start).rounded())
        print("Screen Time \(result == .completed ? "answered after" : "did not answer in") \(seconds) s")
    }
}
