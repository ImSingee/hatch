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

    /// The words of the intents too, which the system looks up itself.
    func testBothLanguagesHaveTheSameTexts() throws {
        for table in ["Localizable", "AppShortcuts"] {
            func texts(_ language: String) throws -> [String: String] {
                let file = try XCTUnwrap(
                    Bundle.main.path(forResource: table, ofType: "strings", inDirectory: nil, forLocalization: language))
                return try XCTUnwrap(NSDictionary(contentsOfFile: file) as? [String: String])
            }
            /// In any order: a language may name them in another.
            func names(_ text: String) -> [String] {
                let found = try! NSRegularExpression(pattern: #"\$\{\w+\}|%(\d\$)?[@d]"#)
                    .matches(in: text, range: NSRange(text.startIndex..., in: text))
                return found.map { String(text[Range($0.range, in: text)!]) }.sorted()
            }
            let english = try texts("en")
            let chinese = try texts("zh-Hans")
            XCTAssertGreaterThan(english.count, 2)
            XCTAssertEqual(Set(english.keys), Set(chinese.keys))
            for (key, text) in english { XCTAssertEqual(names(text), chinese[key].map(names), key) }
        }
    }

    /// The system shows an empty box for an answer without words.
    func testAnActionAlwaysEndsWithWords() {
        XCTAssertEqual(AppActionText.answer("Logged.", of: "Log water", unused: []), "Logged.")
        for say in [nil, "", " \n"] {
            XCTAssertEqual(
                AppActionText.answer(say, of: "Log water", unused: []), AppActionText.done("Log water"))
        }
        XCTAssertEqual(
            AppActionText.answer("Logged.", of: "Log water", unused: [.text, .date]),
            ["Logged.", AppActionText.unused(.text, by: "Log water"), AppActionText.unused(.date, by: "Log water")]
                .joined(separator: "\n"))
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
