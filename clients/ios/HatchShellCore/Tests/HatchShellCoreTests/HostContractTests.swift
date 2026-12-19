import Foundation
import XCTest

@testable import HatchShellCore

/// The host's view of the contract stays the UI's, and the picker's calls
/// reach only the picker.
final class HostContractTests: XCTestCase {
    /// The string literals of one `export const NAME = …;` block of
    /// `app/host/contract.ts`.
    private func literals(_ source: String, _ start: String, _ end: String) throws -> [String] {
        let from = try XCTUnwrap(source.range(of: start), start)
        let to = try XCTUnwrap(source.range(of: end, range: from.upperBound..<source.endIndex))
        // Comments may hold apostrophes: drop them before reading literals.
        let comments = try NSRegularExpression(pattern: "/\\*[\\s\\S]*?\\*/|//[^\\n]*")
        let raw = String(source[from.upperBound..<to.lowerBound])
        let block = comments.stringByReplacingMatches(
            in: raw, range: NSRange(raw.startIndex..., in: raw), withTemplate: "")
        let regex = try NSRegularExpression(pattern: "'([^']+)'")
        return regex.matches(in: block, range: NSRange(block.startIndex..., in: block)).map {
            String(block[Range($0.range(at: 1), in: block)!])
        }
    }

    func testKnowsEveryCallAndCapabilityTheUiDefines() throws {
        let source = try String(
            contentsOf: Repo.file("packages/hatch-platform-ui/app/host/contract.ts"), encoding: .utf8)
        let calls =
            try literals(source, "export const HOST_CALLS = {", "} as const;")
            + literals(source, "export const LIBRARY_HOST_CALLS = [", "] as const;")
        XCTAssertEqual(Set(calls), Set(HostContract.Call.allCases.map(\.rawValue)))
        let capabilities = try literals(source, "const CAPABILITIES: readonly HostCapability[] = [", "];")
        XCTAssertEqual(capabilities, HostContract.Capability.allCases.map(\.rawValue))
        let major = try XCTUnwrap(source.range(of: "export const HOST_CONTRACT_MAJOR = "))
        XCTAssertTrue(source[major.upperBound...].hasPrefix("\(HostContract.major);"))
    }

    func testOnlyThePickerGetsThePickersCalls() {
        let all = Set(HostContract.Capability.allCases)
        let picker = HostContract.capabilities(for: .picker, implemented: all)
        let signedIn = HostContract.capabilities(for: .signedIn(origin: "https://a.test"), implemented: all)
        XCTAssertTrue(picker.contains("instances"))
        XCTAssertFalse(picker.contains("instances.choose"))
        XCTAssertFalse(picker.contains("session.signOut"))
        XCTAssertFalse(signedIn.contains("instances"))
        XCTAssertTrue(signedIn.contains("instances.choose"))
        // A link opens a page of an instance: only a signed-in engine gets it.
        XCTAssertFalse(picker.contains("links"))
        XCTAssertTrue(signedIn.contains("links"))
        for call in HostContract.Call.allCases where call.pickerOnly {
            XCTAssertTrue(HostContract.allows(call, role: .picker, implemented: all), call.rawValue)
            XCTAssertFalse(
                HostContract.allows(call, role: .signedIn(origin: "https://a.test"), implemented: all), call.rawValue)
        }
        // A capability the host does not implement is neither listed nor answered.
        XCTAssertFalse(HostContract.allows(.urlOpen, role: .picker, implemented: []))
        XCTAssertTrue(HostContract.allows(.hello, role: .picker, implemented: []))
        // The grant of a signed-in engine leaves the picker's calls out.
        let grant = HostContract.Call.allCases.map(\.rawValue)
        XCTAssertEqual(HostContract.grantedCalls(grant, role: .picker), grant)
        let narrowed = HostContract.grantedCalls(grant, role: .signedIn(origin: "https://a.test"))
        XCTAssertFalse(narrowed.contains("hatch.host.instances.list"))
        XCTAssertTrue(narrowed.contains("hatch.host.instances.choose"))
    }

    func testHelloAnswersTheMajorItServesAndTheRolesCapabilities() {
        let hello = HostContract.hello(
            role: .picker, implemented: [.urlOpen, .instances, .language], hostName: "Hatch", hostVersion: "1.0")
        XCTAssertEqual(hello["contract"] as? [String: Int], ["min": 1, "max": 1])
        XCTAssertEqual((hello["host"] as? [String: String])?["platform"], "ios")
        XCTAssertEqual(hello["capabilities"] as? [String], ["url.open", "language", "instances"])
    }

    func testTokensAndSignInPages() {
        XCTAssertTrue(SessionToken.isValid(String(repeating: "a", count: 8192)))
        XCTAssertFalse(SessionToken.isValid(String(repeating: "a", count: 8193)))
        XCTAssertFalse(SessionToken.isValid(""))
        XCTAssertFalse(SessionToken.isValid("a b"))
        XCTAssertFalse(SessionToken.isValid("é"))
        let origin = "https://hatch.example.test"
        XCTAssertNotNil(SignInPage.check(origin: origin, page: "\(origin)/cli/authorize?user_code=AB-1", userCode: "AB-1"))
        // The instance's own origin however it is spelled, and nothing else.
        XCTAssertNotNil(
            SignInPage.check(
                origin: origin, page: "HTTPS://Hatch.Example.test:443/cli/authorize?user_code=AB-1", userCode: "AB-1"))
        for page in [
            "\(origin)/cli/authorize?user_code=AB-1 ", "\(origin)/cli/authorize?user_code=AB%2D1",
            "\(origin)\\cli/authorize?user_code=AB-1", "\(origin):8443/cli/authorize?user_code=AB-1",
            "http://hatch.example.test/cli/authorize?user_code=AB-1",
        ] {
            XCTAssertNil(SignInPage.check(origin: origin, page: page, userCode: "AB-1"), page)
        }
        XCTAssertNil(SignInPage.check(origin: origin, page: "\(origin)/cli/authorize?user_code=a%20b", userCode: "a b"))
        // An internationalized name, as the origin writes it.
        let idn = "https://xn--bcher-kva.example"
        XCTAssertNotNil(SignInPage.check(origin: idn, page: "\(idn)/cli/authorize?user_code=AB-1", userCode: "AB-1"))
    }
}
