import Foundation
import XCTest

@testable import HatchShellCore

final class HatchLinkTests: XCTestCase {
    /// `packages/hatch-platform-api/deep-link-vectors.json`, which the
    /// grammar's own TypeScript runs too: the path this host sends with
    /// `link.open` is the one the Web and the Mobile app would open, and
    /// the platform UI has a screen for the paths it says.
    func testReadsEveryVectorAsTheSharedGrammarDoes() throws {
        let file = try Repo.file("packages/hatch-platform-api/deep-link-vectors.json")
        let json = try JSONSerialization.jsonObject(with: Data(contentsOf: file)) as! [String: Any]
        let vectors = json["vectors"] as! [[String: Any]]
        XCTAssertGreaterThan(vectors.count, 50)
        for vector in vectors {
            let input = vector["input"] as! String
            let loopback = vector["allowLoopbackHttp"] as? Bool ?? false
            let link = vector["link"] as? [String: Any]
            let expected = link.map { HatchLink(instance: $0["instance"] as? String, path: $0["path"] as! String) }
            XCTAssertEqual(HatchLinks.parse(input, allowLoopbackHTTP: loopback), expected, "\(input.prefix(80))")
            if let link, let path = link["path"] as? String {
                XCTAssertEqual(HatchLinks.hasScreen(path), link["screen"] as? Bool, "\(input.prefix(80))")
            }
        }
    }

    /// A notification's address on the instance that sent it opens that
    /// page; one elsewhere, with credentials or out of a link's grammar
    /// opens nothing in the app.
    func testReadsAnAddressOnlyOnTheInstanceItself() {
        let origin = "https://hatch.example"
        XCTAssertEqual(
            HatchLinks.instanceAddress("https://Hatch.Example:443/agent/c1?x=1#top", origin: origin),
            HatchLink(instance: origin, path: "/agent/c1?x=1#top"))
        XCTAssertEqual(
            HatchLinks.instanceAddress("https://hatch.example", origin: origin), HatchLink(instance: origin, path: "/"))
        for address in [
            "https://other.example/agent", "http://hatch.example/agent", "https://u@hatch.example/agent",
            "https://hatch.example.evil/agent", "https://hatch.example/app/%2e%2e/api", "https://hatch.example/API/x",
            "https://hatch.example/a b", "hatch://agent",
        ] {
            XCTAssertNil(HatchLinks.instanceAddress(address, origin: origin), address)
        }
    }
}
