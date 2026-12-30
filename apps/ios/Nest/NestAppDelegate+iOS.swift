import SwiftUI
import UIKit
import OpenTelemetryApi
import UserNotifications

/// Receives the APNs device token and the member's taps on notifications, which
/// SwiftUI's `App` lifecycle has no hook for.
final class NestAppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
    ) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        UNUserNotificationCenter.current().setNotificationCategories(NotificationActions.categories)
        return true
    }

    func application(
        _ application: UIApplication,
        didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data
    ) {
        let token = DeviceToken.hex(deviceToken)
        Task { await PushRegistrar.shared.didReceive(token: token) }
    }

    func application(
        _ application: UIApplication,
        didFailToRegisterForRemoteNotificationsWithError error: any Error
    ) {
        Log.notifications.failure("Remote notification registration failed", error)
    }

    /// Shows a notification that arrives while the app is open.
    ///
    /// The completion-handler form is used throughout: UserNotifications calls
    /// these on a background queue, and an `async` method would complete from a
    /// background executor, which makes UIKit assert off the main thread.
    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification,
        withCompletionHandler completionHandler: @escaping @Sendable (UNNotificationPresentationOptions) -> Void
    ) {
        Log.notifications.info(
            "Notification presented",
            attributes: ["notification.category": .string(notification.request.content.categoryIdentifier)])
        Task { @MainActor in completionHandler([.banner, .sound]) }
    }

    /// Acts on the member's response: opens the screen a tapped notification (or
    /// its link action) names, sets a gift candidate aside from its dismiss
    /// action, or marks a transaction reviewed, flags its category wrong or sets
    /// a suggested one from its review actions, then completes on the main thread.
    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse,
        withCompletionHandler completionHandler: @escaping @Sendable () -> Void
    ) {
        let outcome = NotificationResponse(
            actionIdentifier: response.actionIdentifier,
            userInfo: response.notification.request.content.userInfo)
        let attributes: Log.Attributes = [
            "notification.category": .string(response.notification.request.content.categoryIdentifier),
            "notification.action": .string(response.actionIdentifier),
            "notification.outcome": .string(outcome.name),
        ]
        Log.notifications.info("Notification response", attributes: attributes)
        Task { @MainActor in
            if case .open(let destination) = outcome { NotificationRouter.shared.open(destination) }
            do {
                try await Telemetry.withSpan("notification.response", attributes: attributes) { _ in
                    try await Self.answer(outcome)
                }
            } catch {
                Log.notifications.failure("Notification action failed", error, attributes: attributes)
            }
            completionHandler()
        }
    }

    /// Writes what a notification action asks for without opening the app.
    private nonisolated static func answer(_ outcome: NotificationResponse) async throws {
        switch outcome {
        case .dismissGiftCandidate(let id):
            try await GiftCandidateDismisser().dismiss(transactionID: id)
        case .markReviewed(let id):
            try await TransactionReviewMarker().markReviewed(transactionID: id)
        case .flagWrongCategory(let id):
            try await TransactionReviewMarker().flagWrongCategory(transactionID: id)
        case .setCategory(let id, let categoryID):
            try await TransactionReviewMarker().setCategory(transactionID: id, categoryID: categoryID)
        case .open, .ignore: break
        }
    }
}

/// The platform's `UIApplicationDelegateAdaptor` / `NSApplicationDelegateAdaptor`,
/// specialised to `NestAppDelegate` so `NestApp` attaches it with no
/// platform-specific syntax.
typealias PlatformAppDelegateAdaptor = UIApplicationDelegateAdaptor<NestAppDelegate>
