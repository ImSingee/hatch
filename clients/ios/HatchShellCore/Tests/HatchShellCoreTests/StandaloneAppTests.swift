import Foundation
import XCTest

@testable import HatchShellCore

final class StandaloneAppTests: XCTestCase {
    /// The build (`standalone-app.ts`) runs the same cases: a file it takes and
    /// the app does not would stop the app at launch.
    func testReadsTheFilesTheBuildTakes() throws {
        let file = try Repo.file("packages/hatch-platform-api/standalone-app-vectors.json")
        let json = try JSONSerialization.jsonObject(with: Data(contentsOf: file)) as! [String: Any]
        let vectors = json["vectors"] as! [[String: Any]]
        XCTAssertGreaterThan(vectors.count, 10)
        for vector in vectors {
            var config = json["base"] as! [String: Any]
            for (path, value) in vector["set"] as! [String: Any] {
                let keys = path.split(separator: ".").map(String.init)
                let value = value is NSNull ? nil : value
                if keys.count == 1 {
                    config[keys[0]] = value
                } else {
                    var object = config[keys[0]] as! [String: Any]
                    object[keys[1]] = value
                    config[keys[0]] = object
                }
            }
            let app = StandaloneApp(reading: try JSONSerialization.data(withJSONObject: config))
            XCTAssertEqual(app != nil, vector["valid"] as! Bool, "\(vector["set"]!)")
            if let app { XCTAssertEqual(app.name, (config["app"] as! [String: Any])["name"] as? String) }
        }
    }
}
