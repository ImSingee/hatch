// swift-tools-version:5.9
// Hatch's glance interpreter on iOS: the layouts an App shows in a
// home-screen widget and a Live Activity (`docs/glance.md`). `HatchGlance`
// is the model, the binding rules, the theme and the icon paths, Foundation
// only, so it builds and tests anywhere Swift runs. `HatchGlanceUI` draws
// them with SwiftUI and holds the Live Activity attributes and the tap
// intent. No NSH, no JS, no React Native: it is linked into WidgetKit and
// ActivityKit extensions, where memory is tight.
import PackageDescription

let package = Package(
    name: "HatchGlance",
    platforms: [.iOS("16.4"), .macOS(.v13)],
    products: [
        .library(name: "HatchGlance", targets: ["HatchGlance"]),
        .library(name: "HatchGlanceUI", targets: ["HatchGlanceUI"]),
    ],
    targets: [
        .target(name: "HatchGlance"),
        .target(name: "HatchGlanceUI", dependencies: ["HatchGlance"]),
        .testTarget(name: "HatchGlanceTests", dependencies: ["HatchGlance"]),
        .testTarget(name: "HatchGlanceUITests", dependencies: ["HatchGlance", "HatchGlanceUI"]),
    ],
    swiftLanguageVersions: [.v5]
)
