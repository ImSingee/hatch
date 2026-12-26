import Foundation
import NativeShell
import UIKit

#if canImport(HatchAppCore)
    import HatchAppCore
#endif

/// An empty native view: what a capability's component renders in an App
/// that does not hold the capability, or in a shell that does not offer it.
@MainActor
final class EmptyComponent: NshComponent {
    let view = UIView()
    func setProp(_ name: String, _ value: Any?) {}
}

extension NshAppView {
    /// Registers a native capability's component on this App's view: the
    /// factory runs only while `bridge`'s App holds the capability and the
    /// shell offers it, and renders an empty view otherwise. Every
    /// capability's components register through this, never directly.
    public func register(
        component name: String, capability: String, bridge: HostBridge,
        _ make: @escaping @MainActor (NshComponentContext) -> any NshComponent
    ) {
        register(component: name) { context in
            NativeComponentGate.make(
                capability: capability, grants: bridge.scope.nativeGrants, offered: bridge.offered,
                make: { make(context) }, placeholder: { EmptyComponent() })
        }
    }
}
