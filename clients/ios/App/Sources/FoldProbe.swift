import HatchShellCore
import QuartzCore
import UIKit
import os

/// Reads where the display folds across the platform UI (contract 1.7,
/// `window.changed`): a view laid out over the same frame as the engine's,
/// behind it, whose division reserved regions are the engine's.
///
/// UIKit sends no notice when reserved regions change, and they are in this
/// view's coordinates, so they also move when layout moves the view. The
/// probe reads them again after layout, after the scene's geometry changes
/// (folding or unfolding moves the app to the other display's window, and
/// rotation), and on every hinge update, for a short while until the
/// change has settled, and reports only a change.
@MainActor
final class FoldProbe: UIView {
    private static let log = Logger(subsystem: "app.hatch.mobile", category: "window")

    /// Called with `window.changed`'s payload when the folds change.
    var onChange: (([String: Any]) -> Void)?
    /// The folds reported last, for an engine that starts listening.
    var payload: [String: Any] { reported.payload }

    private var reported = WindowFolds.Reported()
    private var geometry: NSKeyValueObservation?
    private var timer: Timer?
    private var watchUntil: CFTimeInterval = 0

    override init(frame: CGRect) {
        super.init(frame: frame)
        isUserInteractionEnabled = false
        backgroundColor = .clear
        isAccessibilityElement = false
        if #available(iOS 27.1, *) {
            // The hinge bends and opens without any layout: flat and half
            // open fold at the same place.
            addInteraction(
                UIHingeInteraction { [weak self] _, _ in
                    self?.read()
                    self?.watch(for: 0.5)
                })
        }
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    override func layoutSubviews() {
        super.layoutSubviews()
        read()
        watch(for: 0.5)
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        geometry = window?.windowScene?.observe(\.effectiveGeometry) { [weak self] _, _ in
            DispatchQueue.main.async { self?.watch(for: 1.5) }
        }
        guard window != nil else {
            timer?.invalidate()
            timer = nil
            return
        }
        read()
        watch(for: 1.5)
    }

    /// Reads the regions every frame for `seconds`, while layout settles.
    private func watch(for seconds: CFTimeInterval) {
        guard window != nil else { return }
        watchUntil = max(watchUntil, CACurrentMediaTime() + seconds)
        guard timer == nil else { return }
        let timer = Timer(timeInterval: 1.0 / 30, repeats: true) { [weak self] timer in
            MainActor.assumeIsolated {
                guard let self, self.window != nil, CACurrentMediaTime() < self.watchUntil else {
                    timer.invalidate()
                    self?.timer = nil
                    return
                }
                self.read()
            }
        }
        RunLoop.main.add(timer, forMode: .common)
        self.timer = timer
    }

    private func read() {
        guard window != nil else { return }
        let regions = Self.divisions(of: self)
        guard reported.update(regions) else { return }
        // What a device reports, for telling a layout problem from a probe
        // problem without a debugger.
        let size = "\(Int(bounds.width))x\(Int(bounds.height))"
        let folds = regions.map {
            "\($0.x),\($0.y) \($0.width)x\($0.height)\($0.active ? " active" : "")"
        }.joined(separator: "; ")
        Self.log.notice("folds in \(size, privacy: .public): \(folds, privacy: .public)")
        onChange?(reported.payload)
    }

    /// The view's division reserved regions, active or not: a display open
    /// flat folds at the same place as a bent one, and laying out there
    /// keeps the layout from jumping as the hinge moves. None before iOS
    /// 27.1, which has no reserved regions.
    private static func divisions(of view: UIView) -> [WindowFolds.Region] {
        guard #available(iOS 27.1, *) else { return [] }
        return view.reservedRegions(kind: .division, options: .includeInactive).map { region in
            WindowFolds.Region(
                x: region.frame.origin.x, y: region.frame.origin.y, width: region.frame.width,
                height: region.frame.height, active: region.isActive)
        }
    }
}
