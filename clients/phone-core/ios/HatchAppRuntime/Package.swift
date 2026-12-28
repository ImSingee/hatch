// swift-tools-version:5.9
// What Hatch's native App runtime on iOS shares that needs UIKit and NSH: the
// NSH SDK itself (`NativeShell`), linked from here only, and how an engine
// registers a native capability's components. The engines are the client's
// (`clients/ios`). Needs the NSH SDK in ../vendor
// (`node ../../scripts/fetch-nsh-sdk.mjs ios`).
import PackageDescription

let package = Package(
    name: "HatchAppRuntime",
    platforms: [.iOS("16.4")],
    products: [.library(name: "HatchAppRuntime", targets: ["HatchAppRuntime"])],
    dependencies: [.package(path: "../HatchAppCore")],
    targets: [
        .binaryTarget(name: "NativeShell", path: "../vendor/NativeShell.xcframework"),
        .target(
            name: "HatchAppRuntime",
            dependencies: ["NativeShell", .product(name: "HatchAppCore", package: "HatchAppCore")]
        ),
    ],
    swiftLanguageVersions: [.v5]
)
