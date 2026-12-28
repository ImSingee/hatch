import Foundation
import XCTest

@testable import HatchAppCore

/// The shared cases (`clients/phone-core/fixtures/app-actions`), which every
/// client's core runs.
final class AppActionsTests: XCTestCase {
    private func fixture(_ name: String) throws -> [String: Any] {
        let file = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().appendingPathComponent("../../../../fixtures/app-actions/\(name).json")
        return try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: file)) as? [String: Any])
    }

    func testInputsAreFilled() throws {
        let file = try fixture("values")
        let now = try XCTUnwrap(file["now"] as? String)
        var actions: [String: AppAction] = [:]
        for (name, value) in try XCTUnwrap(file["actions"] as? [String: [[String: Any]]]) {
            // The file writes `default` for the list's `defaultValue`.
            let inputs = value.map { input in
                input.merging(input["default"].map { ["defaultValue": $0] } ?? [:]) { $1 }
            }
            actions[name] = AppAction.read(["name": name, "title": name, "inputs": inputs])
        }
        let cases = try XCTUnwrap(file["cases"] as? [[String: Any]])
        XCTAssertGreaterThan(cases.count, 10)
        for item in cases {
            let name = try XCTUnwrap(item["name"] as? String)
            let given = try XCTUnwrap(item["given"] as? [String: Any])
            let expected = try XCTUnwrap(item["expected"] as? [String: Any])
            let filled = try XCTUnwrap(actions[try XCTUnwrap(item["action"] as? String)]).fill(
                AppAction.Fields(
                    text: given["text"] as? String, number: (given["number"] as? NSNumber)?.doubleValue,
                    date: given["date"] as? String, choice: given["choice"] as? String), now: now)
            XCTAssertEqual(
                filled.values, (expected["values"] as? [String: Any])?.compactMapValues(AppAction.Value.read), name)
            XCTAssertEqual(filled.ask.map(\.name), expected["ask"] as? [String], name)
            XCTAssertEqual(filled.unused.map(\.rawValue), expected["unused"] as? [String], name)
        }
    }

    /// An App compares by code points: it gets the option as it wrote it,
    /// however the value was put together.
    func testAChoiceIsTheAppsOwnOption() throws {
        let action = try XCTUnwrap(
            AppAction.read([
                "name": "order", "title": "Order",
                "inputs": [["name": "drink", "type": "choice", "title": "Drink", "options": ["Caf\u{E9}"]]],
            ]))
        let filled = action.fill(.init(choice: "Cafe\u{301}"), now: "")
        guard case .text(let drink) = filled.values["drink"] else { return XCTFail("not filled") }
        XCTAssertEqual(Array(drink.unicodeScalars), Array("Caf\u{E9}".unicodeScalars))
    }

    func testAnswersAreRead() throws {
        /// `{ repeat: { of, times } }` stands for a long text.
        func text(_ value: Any?) -> Any? {
            guard let one = (value as? [String: Any])?["repeat"] as? [String: Any], let of = one["of"] as? String,
                let times = one["times"] as? Int
            else { return value }
            return String(repeating: of, count: times)
        }
        func words(_ failure: AppActionFailure) -> String {
            switch failure {
            case .said(let message): return message
            case .couldNot: return "Garden could not do this."
            case .tooMuch: return "Garden returned too much."
            case .reopen: return "Reopen Garden to use this action."
            default: return "\(failure)"
            }
        }
        let cases = try XCTUnwrap(try fixture("answers")["cases"] as? [[String: Any]])
        XCTAssertGreaterThan(cases.count, 10)
        for item in cases {
            let name = try XCTUnwrap(item["name"] as? String)
            let done = try XCTUnwrap(item["done"] as? [String: Any])
            let expected = try XCTUnwrap(item["expected"] as? [String: Any])
            var args = done
            args["requestId"] = "r1"
            for key in ["say", "value"] where done[key] != nil { args[key] = text(done[key]) }
            if var error = done["error"] as? [String: Any] {
                error["message"] = text(error["message"])
                args["error"] = error
            }
            let answer = try XCTUnwrap(AppAnswer.read(args, strict: false)).answer
            switch AppActionResult(answer, open: item["open"] as? Bool ?? false) {
            case .done(let say, let value):
                XCTAssertNil(expected["error"], name)
                XCTAssertEqual(say, text(expected["say"]) as? String, name)
                XCTAssertEqual(value, text(expected["value"]) as? String, name)
            case .failed(let failure): XCTAssertEqual(words(failure), text(expected["error"]) as? String, name)
            }
        }
    }

    /// An answer with no `ok` ends an action's run at once, and is none to
    /// a tap's.
    func testAnActionTakesAnyAnswerToItsRequest() async {
        let action = AppAction(name: "log", title: "Log", inputs: [])
        let request = action.request("app1", on: "https://one.example", values: ["amount": .number(250)])
        let launcher = GlanceActionTests.FakeLauncher { params, handlers, _ in
            let sent = params["appAction"] as? [String: Any]
            XCTAssertEqual(params["surface"] as? String, "app-action")
            XCTAssertEqual(sent?["name"] as? String, "log")
            XCTAssertEqual(sent?["source"] as? String, "shortcuts")
            XCTAssertEqual((sent?["values"] as? [String: Any])?["amount"] as? Double, 250)
            let answer = await handlers["hatch.native.actions.actionDone"]?(
                ["requestId": sent?["requestId"] ?? "", "say": "Logged."])
            XCTAssertEqual(answer?["ok"] as? Bool, true)
        }
        let outcome = await GlanceActionDispatcher(launcher: launcher, timeout: 5, drain: 0).run(request)
        guard case .answered(let answer, open: false) = outcome else { return XCTFail("\(outcome)") }
        XCTAssertFalse(answer.ok)
        XCTAssertEqual(answer.fields["say"] as? String, "Logged.")
        XCTAssertNil(AppAnswer.read(["requestId": "r1", "say": "Logged."], strict: true))
    }

    /// What it kept is read again as it was, also a whole number.
    func testAListIsKeptAsItIs() throws {
        let read = try XCTUnwrap(
            AppActions.read([
                "appId": "app1", "slug": "garden", "name": "Garden",
                "actions": [
                    [
                        "name": "log", "title": "Log",
                        "inputs": [
                            ["name": "amount", "type": "number", "title": "Amount", "defaultValue": 250],
                            [
                                "name": "drink", "type": "choice", "title": "Drink", "options": ["1", "2"],
                                "defaultValue": "1",
                            ],
                        ],
                    ],
                    // From a newer instance.
                    ["name": "paint", "title": "Paint", "inputs": [["name": "c", "type": "color", "title": "Color"]]],
                ],
            ]))
        XCTAssertEqual(read.actions.map(\.name), ["log"])
        XCTAssertEqual(try JSONDecoder().decode(AppActions.self, from: JSONEncoder().encode(read)), read)
    }
}
