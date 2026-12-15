import UIKit
import UserNotifications
import OpenTelemetryApi
import UniformTypeIdentifiers

/// The share sheet's "Nest" destination. It copies each shared PDF or image
/// into the App Group inbox and says so; the app hands the files to the
/// deduction review the next time it is opened. An extension cannot open its
/// containing app, so it posts a notification that opens Nest when tapped.
final class ShareViewController: UIViewController {
    private let log = Log(category: "share")
    private let label = UILabel()
    private let spinner = UIActivityIndicatorView(style: .large)
    private let doneButton = UIButton(type: .system)

    override func viewDidLoad() {
        super.viewDidLoad()
        Telemetry.bootstrapExtension(
            appGroup: ShareInbox.appGroupIdentifier, namespace: "nest", service: "ios-share")
        view.backgroundColor = .systemBackground

        label.numberOfLines = 0
        label.textAlignment = .center
        label.font = .preferredFont(forTextStyle: .headline)
        label.text = "Saving to Nest…"

        doneButton.setTitle("Done", for: .normal)
        doneButton.titleLabel?.font = .preferredFont(forTextStyle: .headline)
        doneButton.isHidden = true
        doneButton.addTarget(self, action: #selector(finish), for: .touchUpInside)

        spinner.startAnimating()

        let stack = UIStackView(arrangedSubviews: [spinner, label, doneButton])
        stack.axis = .vertical
        stack.alignment = .center
        stack.spacing = 16
        stack.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.centerYAnchor.constraint(equalTo: view.centerYAnchor),
            stack.leadingAnchor.constraint(equalTo: view.layoutMarginsGuide.leadingAnchor),
            stack.trailingAnchor.constraint(equalTo: view.layoutMarginsGuide.trailingAnchor),
        ])

        Task { await save() }
    }

    private func save() async {
        let providers =
            (extensionContext?.inputItems as? [NSExtensionItem] ?? [])
            .flatMap { $0.attachments ?? [] }
        var summary = ShareSummary()

        if let inbox = ShareInbox.shared() {
            try? FileManager.default.createDirectory(
                at: inbox.root, withIntermediateDirectories: true)
            for provider in providers {
                summary.record(await store(provider, in: inbox))
            }
        } else {
            summary.storageUnavailable = true
        }

        if summary.saved > 0, await notifyReadyToReview(summary.saved) {
            summary.reviewPrompt = "Tap the notification to review."
        }

        let attributes: Log.Attributes = [
            "files.offered": .int(providers.count),
            "files.saved": .int(summary.saved),
            "files.unsupported": .int(summary.unsupported),
            "files.too_large": .int(summary.tooLarge),
            "files.failed": .int(summary.failed),
        ]
        if summary.storageUnavailable {
            log.error("Shared files inbox unavailable", attributes: attributes)
        } else if summary.failed > 0 {
            log.error("Some shared files could not be saved", attributes: attributes)
        } else {
            log.info("Shared files saved", attributes: attributes)
        }

        spinner.stopAnimating()
        spinner.isHidden = true
        label.text = summary.message
        doneButton.isHidden = false
    }

    /// Posts a notification that opens Nest, and reports whether it was posted.
    /// It is skipped until the member has allowed notifications in the app.
    private func notifyReadyToReview(_ count: Int) async -> Bool {
        let center = UNUserNotificationCenter.current()
        let status = await center.notificationSettings().authorizationStatus
        guard status == .authorized || status == .provisional else { return false }

        let content = UNMutableNotificationContent()
        content.title = "Nest"
        content.body = count == 1 ? "1 file is ready to review." : "\(count) files are ready to review."
        content.sound = .default
        let request = UNNotificationRequest(
            identifier: UUID().uuidString, content: content, trigger: nil)
        do {
            try await center.add(request)
            return true
        } catch {
            let bridged = error as NSError
            log.error(
                "Review notification failed",
                attributes: ["error.domain": .string(bridged.domain), "error.code": .int(bridged.code)])
            return false
        }
    }

    /// Copies one attachment into the inbox. `loadFileRepresentation` hands
    /// over a file on disk, so nothing is read into the extension's memory.
    private func store(_ provider: NSItemProvider, in inbox: ShareInbox) async -> ShareInbox.StoreResult {
        guard
            let typeIdentifier = [UTType.pdf, UTType.image]
                .compactMap({ type in
                    provider.registeredTypeIdentifiers.first {
                        UTType($0)?.conforms(to: type) == true
                    }
                })
                .first
        else {
            return .unsupported
        }
        let suggestedName = provider.suggestedName
        return await withCheckedContinuation { continuation in
            _ = provider.loadFileRepresentation(forTypeIdentifier: typeIdentifier) { url, _ in
                guard let url else {
                    continuation.resume(returning: .failed)
                    return
                }
                // The URL is removed when this closure returns, so the copy
                // happens here.
                let name = suggestedName.map { name in
                    (name as NSString).pathExtension.isEmpty
                        ? name + "." + url.pathExtension : name
                } ?? url.lastPathComponent
                continuation.resume(
                    returning: inbox.store(fileAt: url, name: name, typeIdentifier: typeIdentifier)
                )
            }
        }
    }

    @objc private func finish() {
        extensionContext?.completeRequest(returningItems: nil)
    }
}
