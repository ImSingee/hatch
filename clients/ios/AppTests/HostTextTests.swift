import XCTest

@testable import Hatch

/// The app's own words exist in each language the platform UI has, and go
/// by the one it hands over, not by the device's.
@MainActor
final class HostTextTests: XCTestCase {
    override func tearDown() async throws { HostText.language = nil }

    func testEveryTextIsInBothLanguages() {
        for text in HostText.allCases {
            HostText.language = "en"
            let english = text.text()
            HostText.language = "zh-CN"
            let chinese = text.text()
            XCTAssertNotEqual(english, text.rawValue)
            XCTAssertNotEqual(chinese, english, text.rawValue)
            XCTAssertEqual(
                chinese.components(separatedBy: "%@").count, english.components(separatedBy: "%@").count, text.rawValue)
        }
        XCTAssertEqual(HostText.openOnTitle.text("hatch.example"), "在 hatch.example 上打开？")
    }

    /// The next launch starts in the language, and by the device again once
    /// the user signed out.
    func testTheLanguageOutlivesTheApp() {
        HostText.language = "zh-CN"
        XCTAssertEqual(HostText.keptLanguage, "zh-CN")
        HostText.language = nil
        XCTAssertNil(HostText.keptLanguage)
    }
}
