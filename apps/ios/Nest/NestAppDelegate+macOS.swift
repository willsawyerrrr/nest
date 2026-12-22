import AppKit
import SwiftUI
import OpenTelemetryApi
import UserNotifications

/// Receives the member's taps on notifications and the app's own activation,
/// which SwiftUI's `App` lifecycle has no hooks for. No push is registered on macOS.
final class NestAppDelegate: NSObject, NSApplicationDelegate, UNUserNotificationCenterDelegate {
    func applicationDidFinishLaunching(_ notification: Notification) {
        UNUserNotificationCenter.current().delegate = self
    }

    /// Starts timing the member's absence: another app is in front, whichever of
    /// Nest's windows are open.
    func applicationDidResignActive(_ notification: Notification) {
        ViewPeriodStore.shared.left(at: Date())
    }

    func applicationDidBecomeActive(_ notification: Notification) {
        ViewPeriodStore.shared.returned(at: Date())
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
