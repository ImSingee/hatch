import UIKit

/// The open source notices of what the app bundles
/// (`hatch.host.licenses.show`). Each is a text file in the bundle's Notices
/// folder, written by scripts/build.sh.
final class NoticesController: UIViewController {
    private let text: String

    private init(text: String) {
        self.text = text
        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    static func load() -> NoticesController? {
        guard let files = Bundle.main.urls(forResourcesWithExtension: "txt", subdirectory: "Notices"), !files.isEmpty
        else { return nil }
        let sections = files.sorted { $0.lastPathComponent < $1.lastPathComponent }.compactMap { file -> String? in
            guard let body = try? String(contentsOf: file, encoding: .utf8) else { return nil }
            return body.trimmingCharacters(in: .whitespacesAndNewlines)
        }
        guard !sections.isEmpty else { return nil }
        return NoticesController(text: sections.joined(separator: "\n\n\n"))
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        title = HostText.noticesTitle.text()
        view.backgroundColor = .systemBackground
        navigationItem.rightBarButtonItem = UIBarButtonItem(
            systemItem: .close, primaryAction: UIAction { [weak self] _ in self?.dismiss(animated: true) })
        let body = UITextView()
        body.isEditable = false
        body.font = .monospacedSystemFont(ofSize: 12, weight: .regular)
        body.adjustsFontForContentSizeCategory = true
        body.text = text
        body.textContainerInset = UIEdgeInsets(top: 16, left: 12, bottom: 24, right: 12)
        body.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(body)
        NSLayoutConstraint.activate([
            body.topAnchor.constraint(equalTo: view.topAnchor),
            body.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            body.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            body.trailingAnchor.constraint(equalTo: view.trailingAnchor),
        ])
    }
}
