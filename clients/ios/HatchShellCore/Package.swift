// swift-tools-version:5.9
// The iOS client's host logic that needs no UIKit and no NSH: the saved
// instances and their sessions, the native sign-in, the `hatch.host.*`
// contract (which calls each engine may make) and the checks the platform
// UI's host owes it (`docs/platform-ui-host.md`). Foundation and CryptoKit
// only, so `swift test` runs it on any Mac. The app target
// (`clients/ios/App`) wires it to NSH and the Keychain.
import PackageDescription

let package = Package(
    name: "HatchShellCore",
    platforms: [.iOS("16.4"), .macOS(.v13)],
    products: [
        .library(name: "HatchShellCore", targets: ["HatchShellCore"]),
        // What the app shares with its widget extension: all of this package
        // the extension links.
        .library(name: "HatchGlanceStore", targets: ["HatchGlanceStore"]),
    ],
    dependencies: [
        .package(path: "../../../mobile/native/ios/HatchAppCore"),
        .package(path: "../../../mobile/native/ios/HatchGlance"),
    ],
    targets: [
        .target(
            name: "HatchGlanceStore",
            dependencies: [.product(name: "HatchGlance", package: "HatchGlance")]
        ),
        // Reads the requests to an App's server; a release's files, unchanged.
        .target(name: "CLLHTTP", exclude: ["LICENSE", "README.md", "checksums.txt"]),
        .target(
            name: "HatchShellCore",
            dependencies: [
                "CLLHTTP", "HatchGlanceStore", .product(name: "HatchAppCore", package: "HatchAppCore"),
            ]
        ),
        .testTarget(name: "HatchShellCoreTests", dependencies: ["HatchShellCore", "HatchGlanceStore"]),
        // The Notification Service Extension's own source
        // (`clients/ios/NotificationService`, linked here), against what the
        // app checks of the fields it writes.
        .testTarget(name: "NotificationServiceTests", dependencies: ["HatchShellCore"]),
    ],
    swiftLanguageVersions: [.v5]
)
