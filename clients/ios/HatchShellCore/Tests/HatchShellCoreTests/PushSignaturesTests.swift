import CryptoKit
import Foundation
import XCTest

@testable import HatchShellCore

final class PushSignaturesTests: XCTestCase {
    /// The instance checks an answer sent from a notification with
    /// `deviceResponseSignature` (src/server/notifications/responses.ts);
    /// this value is what that function gives for the same inputs.
    func testSignsAnAnswerAsTheInstanceChecksIt() {
        let key = SymmetricKey(data: Data((0..<32).map { UInt8($0) }))
        let body = Data(#"{"answers":{"f":"yes"},"notificationId":"n1"}"#.utf8)
        XCTAssertEqual(
            PushSignatures.response(timestamp: "1700000000000", body: body, key: key),
            "r+wBSlKZ3uqQpVRS48H5abn4drCVgoV0B+NP2Ktac40=")
    }
}
