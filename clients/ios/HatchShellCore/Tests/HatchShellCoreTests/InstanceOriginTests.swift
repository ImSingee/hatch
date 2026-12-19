import Foundation
import XCTest

@testable import HatchShellCore

final class InstanceOriginTests: XCTestCase {
    /// `packages/hatch-platform-ui/origin-vectors.json`, which the platform
    /// UI's own `instanceOrigin` runs too: the host and the UI must agree on
    /// which instance an address names.
    func testWritesEveryVectorAsThePlatformUiDoes() throws {
        let file = try Repo.file("packages/hatch-platform-ui/origin-vectors.json")
        let json = try JSONSerialization.jsonObject(with: Data(contentsOf: file)) as! [String: Any]
        let vectors = json["vectors"] as! [[String: Any]]
        XCTAssertGreaterThan(vectors.count, 50)
        for vector in vectors {
            let input = vector["input"] as! String
            let expected = vector["origin"] as? String
            XCTAssertEqual(InstanceOrigin.normalize(input), expected, "\(input)")
        }
    }
}

/// Files of the repository this package lives in.
enum Repo {
    static func file(_ path: String) throws -> URL {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        while dir.path != "/" {
            let file = dir.appendingPathComponent(path)
            if FileManager.default.fileExists(atPath: file.path) { return file }
            dir.deleteLastPathComponent()
        }
        throw CocoaError(.fileNoSuchFile)
    }
}
