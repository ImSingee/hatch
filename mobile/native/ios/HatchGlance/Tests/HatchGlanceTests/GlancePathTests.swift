import Foundation
import XCTest

@testable import HatchGlance

/// Icon path data as drawing commands: every generated icon parses and stays
/// on its 24-point grid, and arcs become Béziers that follow the ellipse.
final class GlancePathTests: XCTestCase {
    private func points(_ commands: [GlancePathCommand]) -> [GlancePoint] {
        commands.flatMap { command -> [GlancePoint] in
            switch command {
            case .move(let p), .line(let p): return [p]
            case .cubic(let c1, let c2, let to): return [c1, c2, to]
            case .close: return []
            }
        }
    }

    func testEveryIconParsesAndStaysOnItsGrid() throws {
        XCTAssertFalse(GlanceIcons.paths.isEmpty)
        for (name, data) in GlanceIcons.paths {
            let commands = try GlancePath.parse(data)
            XCTAssertFalse(commands.isEmpty, name)
            guard case .move = commands.first else { return XCTFail("\(name) starts with a move") }
            for point in points(commands) {
                XCTAssertTrue((-1...25).contains(point.x) && (-1...25).contains(point.y), "\(name): \(point)")
            }
            XCTAssertEqual(GlancePath.icon(name), commands)
        }
        XCTAssertNil(GlancePath.icon("not-an-icon"))
    }

    func testRelativeCommandsResolveAgainstTheCurrentPoint() throws {
        XCTAssertEqual(
            try GlancePath.parse("M5 12l14 0 M13 18l6 -6h-2v-3z"),
            [
                .move(.init(x: 5, y: 12)), .line(.init(x: 19, y: 12)), .move(.init(x: 13, y: 18)),
                .line(.init(x: 19, y: 12)), .line(.init(x: 17, y: 12)), .line(.init(x: 17, y: 9)), .close,
            ])
        // Implicit repeats (a move's extra pairs are lines), packed numbers,
        // and `z` returning to the subpath's start.
        XCTAssertEqual(
            try GlancePath.parse("m1 1 2 2-.5.5 1e1,0zl1 0"),
            [
                .move(.init(x: 1, y: 1)), .line(.init(x: 3, y: 3)), .line(.init(x: 2.5, y: 3.5)),
                .line(.init(x: 12.5, y: 3.5)), .close, .line(.init(x: 2, y: 1)),
            ])
    }

    func testSmoothCurvesReflectOnlyACurvesControlPoint() throws {
        let commands = try GlancePath.parse("M0 0c1 1 2 1 3 0s2 -1 3 0 M0 0l1 0s1 1 2 0")
        XCTAssertEqual(
            commands[2],
            .cubic(control1: .init(x: 4, y: -1), control2: .init(x: 5, y: -1), to: .init(x: 6, y: 0)))
        // After a line, the first control point is the current point.
        XCTAssertEqual(
            commands[5],
            .cubic(control1: .init(x: 1, y: 0), control2: .init(x: 2, y: 1), to: .init(x: 3, y: 0)))
    }

    func testArcsFollowTheEllipse() throws {
        // A full circle of radius 9 around (12, 12), as Tabler writes one.
        let commands = try GlancePath.parse("M3 12a9 9 0 1 0 18 0a9 9 0 1 0 -18 0")
        XCTAssertEqual(commands.count, 5, "two half circles of two quarters each")
        for command in commands.dropFirst() {
            guard case .cubic(_, _, let to) = command else { return XCTFail("arcs become cubics") }
            XCTAssertEqual(hypot(to.x - 12, to.y - 12), 9, accuracy: 1e-9)
        }
        guard case .cubic(_, _, let end) = commands.last else { return XCTFail() }
        XCTAssertEqual(end, GlancePoint(x: 3, y: 12))
        // The curve's midpoint stays on the circle (within a Bézier's error).
        guard case .cubic(let c1, let c2, let to) = commands[1] else { return XCTFail() }
        let from = GlancePoint(x: 3, y: 12)
        let mid = GlancePoint(
            x: (from.x + 3 * c1.x + 3 * c2.x + to.x) / 8, y: (from.y + 3 * c1.y + 3 * c2.y + to.y) / 8)
        XCTAssertEqual(hypot(mid.x - 12, mid.y - 12), 9, accuracy: 0.01)
        // Sweep 0 from (3, 12) to (21, 12) runs counter-clockwise on screen: through the bottom.
        XCTAssertGreaterThan(mid.y, 12)
    }

    func testArcRadiiTooSmallForTheEndpointsScaleUpAndZeroRadiiDrawALine() throws {
        let scaled = try GlancePath.parse("M0 0a1 1 0 0 1 10 0")
        for command in scaled.dropFirst() {
            guard case .cubic(_, _, let to) = command else { return XCTFail() }
            XCTAssertEqual(hypot(to.x - 5, to.y), 5, accuracy: 1e-9)
        }
        XCTAssertEqual(try GlancePath.parse("M0 0a0 4 0 0 1 10 0"), [.move(.init(x: 0, y: 0)), .line(.init(x: 10, y: 0))])
        // Flags may touch the next number.
        XCTAssertEqual(try GlancePath.parse("M0 0a5 5 0 0110 0"), try GlancePath.parse("M0 0a5 5 0 0 1 10 0"))
    }

    /// Path data is read from finite numbers, but what an arc computes from
    /// them can still overflow a `Double`; it never brings the drawing down.
    func testArcsWhoseMathOverflowsStayDrawable() throws {
        // A huge rotation is the same turn as its remainder by 360°.
        let turned = try GlancePath.parse("M0 0 A1 2 1e308 0 1 1 1")
        let remainder = 1e308.truncatingRemainder(dividingBy: 360)
        XCTAssertEqual(turned.count, try GlancePath.parse("M0 0 A1 2 \(remainder) 0 1 1 1").count)
        guard case .cubic(_, _, let to)? = turned.last else { return XCTFail("a turned arc is still an arc") }
        XCTAssertEqual(to, GlancePoint(x: 1, y: 1))
        // Radii and coordinates whose squares or sums overflow draw a line.
        XCTAssertEqual(
            try GlancePath.parse("M0 0 A1e-200 1e-200 0 0 1 1e200 1"),
            [.move(.init(x: 0, y: 0)), .line(.init(x: 1e200, y: 1))])
        let far = try GlancePath.parse("M-1e308 0 A1 1 0 0 1 1e308 0")
        XCTAssertEqual(far.last, .line(.init(x: 1e308, y: 0)))
    }

    /// Relative steps can add up past a `Double`: such data is refused, so
    /// every point the parser returns is finite.
    func testPointsThatOverflowAreRefused() {
        for data in [
            "M1e308 0 l1e308 0", "M1e308 0 a1 1 0 0 1 1e308 0", "M0 1e308 c0 0 0 1e308 0 1e308",
            "M1e308 1 h1e308", "M1e308 0 q1e308 0 1 1",
        ] {
            XCTAssertThrowsError(try GlancePath.parse(data), data)
        }
    }

    func testMalformedDataThrows() {
        for data in ["12 12", "M1", "M1 2 X3 4", "M1 2z3 4", "M0 0a1 1 0 2 1 3 3"] {
            XCTAssertThrowsError(try GlancePath.parse(data), data)
        }
    }
}
