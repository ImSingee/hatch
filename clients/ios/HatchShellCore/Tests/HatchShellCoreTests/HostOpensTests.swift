import Foundation
import XCTest

@testable import HatchShellCore

/// Where a link or an opened push goes (`deliveryPlan` in
/// `mobile/src/core/deep-link.ts`), and the one open that waits for a
/// signed-in engine to listen.
@MainActor
final class HostOpensTests: XCTestCase {
    let a = "https://a.example"
    let b = "https://b.example"

    func testPlansAnOpenByTheInstanceItNames() {
        let held: (String) -> Bool = { [a, b] in [a, b].contains($0) }
        XCTAssertEqual(OpenPlan.of(instance: nil, trusted: false, shown: a, signedIn: held), .deliver(a))
        XCTAssertEqual(OpenPlan.of(instance: nil, trusted: false, shown: nil, signedIn: held), .hold)
        XCTAssertEqual(OpenPlan.of(instance: a, trusted: false, shown: a, signedIn: held), .deliver(a))
        // Leaving the instance shown: a link asks first, the instance's own
        // push does not.
        XCTAssertEqual(OpenPlan.of(instance: b, trusted: false, shown: a, signedIn: held), .switchTo(b, confirm: true))
        XCTAssertEqual(OpenPlan.of(instance: b, trusted: true, shown: a, signedIn: held), .switchTo(b, confirm: false))
        XCTAssertEqual(OpenPlan.of(instance: b, trusted: false, shown: nil, signedIn: held), .switchTo(b, confirm: true))
        // An instance this device holds no session for opens nothing.
        let c = "https://c.example"
        XCTAssertEqual(OpenPlan.of(instance: c, trusted: true, shown: a, signedIn: held), .unavailable(c))
    }

    func testOneOpenWaitsForItsInstanceAndNotForever() {
        var now = Date(timeIntervalSince1970: 1_000)
        let pending = PendingOpens(now: { now })
        pending.put(.link(path: "/agent/c1"), for: b)
        XCTAssertNil(pending.take(for: a))
        XCTAssertEqual(pending.take(for: b), .link(path: "/agent/c1"))
        XCTAssertNil(pending.take(for: b))

        // Nil waits for the next signed-in engine, whichever it is.
        pending.put(.push(notificationId: "n1"), for: nil)
        XCTAssertEqual(pending.take(for: a), .push(notificationId: "n1"))

        // A newer open replaces it.
        pending.put(.link(path: "/one"), for: a)
        pending.put(.link(path: "/two"), for: a)
        XCTAssertEqual(pending.take(for: a), .link(path: "/two"))

        pending.put(.link(path: "/late"), for: a)
        now = now.addingTimeInterval(PendingOpens.lifetime + 1)
        XCTAssertNil(pending.take(for: a))

        pending.put(.link(path: "/declined"), for: b)
        pending.drop(for: b)
        XCTAssertNil(pending.take(for: b))
    }

    func testEachOpenGoesAsItsOwnEventUnderItsCapability() {
        let link = HostOpen.link(path: "/agent").event
        XCTAssertEqual(link.name, "hatch.host.link.open")
        XCTAssertEqual(link.data["path"] as? String, "/agent")
        XCTAssertEqual(link.capability, .links)
        let push = HostOpen.push(notificationId: "n1").event
        XCTAssertEqual(push.name, "hatch.host.push.opened")
        XCTAssertEqual(push.data["notificationId"] as? String, "n1")
        XCTAssertEqual(push.capability, .push)
    }
}
