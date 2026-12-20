import HatchShellCore
import NativeShell
import UIKit

/// A running App session the host can show in a `HatchAppSurface`.
@MainActor
protocol ShownRunner: AppSessionRunner {
    var view: UIView { get }
}

extension UIView {
    /// In a window, and neither it nor a view above it hidden: what the
    /// user may see.
    var isOnScreen: Bool {
        guard window != nil else { return false }
        var view: UIView? = self
        while let current = view {
            if current.isHidden || current.alpha < 0.01 { return false }
            view = current.superview
        }
        return true
    }
}

/// The view of a `HatchAppSurface`: it tells the sessions when it enters or
/// leaves a window, so the background time follows what the user sees.
final class AppSurfaceView: UIView {
    var windowChanged: (() -> Void)?

    override init(frame: CGRect) {
        super.init(frame: frame)
        clipsToBounds = true
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        windowChanged?()
    }
}

/// `HatchAppSurface` (`APP_SURFACE_COMPONENT`), the native component the
/// platform UI renders for `apps.attach`, with its one prop `viewId`. A
/// session's view moves into it and stays there until another surface
/// takes it or this one goes away: the host never takes it out when the
/// surface leaves the window or hides, so a section shown again shows the
/// App with no new attach.
@MainActor
final class AppSurfaceComponent: NshComponent, AppSurfaceSlot {
    static let name = "HatchAppSurface"

    private let surface = AppSurfaceView()
    private weak var sessions: AppSessions?
    private var viewId: String?
    var view: UIView { surface }

    init(sessions: AppSessions?) {
        self.sessions = sessions
        surface.windowChanged = { [weak sessions] in sessions?.refreshVisibility() }
    }

    func setProp(_ name: String, _ value: Any?) {
        guard name == "viewId", let viewId = value as? String, !viewId.isEmpty, viewId.utf8.count <= 256,
            viewId != self.viewId
        else { return }
        self.viewId = viewId
        sessions?.register(self, viewId: viewId)
    }

    func show(_ runner: AppSessionRunner) {
        guard let shown = (runner as? ShownRunner)?.view else { return }
        if shown.superview !== surface {
            shown.removeFromSuperview()
            shown.frame = surface.bounds
            shown.autoresizingMask = [.flexibleWidth, .flexibleHeight]
            surface.addSubview(shown)
        }
    }
}
