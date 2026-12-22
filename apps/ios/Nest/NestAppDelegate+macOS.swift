import AppKit
import SwiftUI
import OpenTelemetryApi
import UserNotifications

/// Receives the member's taps on notifications and watches for their absences,
/// which SwiftUI's `App` lifecycle has no hooks for. No push is registered on macOS.
final class NestAppDelegate: NSObject, NSApplicationDelegate, UNUserNotificationCenterDelegate {
    private var absences: AbsenceObserver?

    func applicationDidFinishLaunching(_ notification: Notification) {
        let absences = AbsenceObserver()
        absences.start()
        self.absences = absences
        UNUserNotificationCenter.current().delegate = self
    }

    /// Opens the screen a tapped notification names, then completes on the main
    /// thread.
    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse,
        withCompletionHandler completionHandler: @escaping @Sendable () -> Void
    ) {
        let destination = NotificationDestination(userInfo: response.notification.request.content.userInfo)
        Log.notifications.info(
            "Notification response",
            attributes: [
                "notification.category": .string(response.notification.request.content.categoryIdentifier),
                "notification.outcome": .string(destination == nil ? "ignore" : "open"),
            ])
        Task { @MainActor in
            if let destination { NotificationRouter.shared.open(destination) }
            completionHandler()
        }
    }
}

/// The platform's `UIApplicationDelegateAdaptor` / `NSApplicationDelegateAdaptor`,
/// specialised to `NestAppDelegate` so `NestApp` attaches it with no
/// platform-specific syntax.
typealias PlatformAppDelegateAdaptor = NSApplicationDelegateAdaptor<NestAppDelegate>
