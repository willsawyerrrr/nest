import AppKit

/// Tells `ViewPeriodStore` when the member leaves the Mac app and comes back:
/// another app in front, whichever of Nest's windows are open, the Mac asleep, or
/// its screen locked.
@MainActor
final class AbsenceObserver: NSObject {
    private let store: ViewPeriodStore
    private let now: () -> Date

    init(store: ViewPeriodStore = .shared, now: @escaping () -> Date = Date.init) {
        self.store = store
        self.now = now
    }

    /// Observes the app, the workspace and the login window. The lock notifications
    /// are delivered immediately, since macOS otherwise holds them back while the
    /// app is inactive.
    func start(
        app: NotificationCenter = .default, workspace: NotificationCenter = NSWorkspace.shared.notificationCenter
    ) {
        app.addObserver(
            self, selector: #selector(resignedActive), name: NSApplication.didResignActiveNotification, object: nil)
        app.addObserver(
            self, selector: #selector(becameActive), name: NSApplication.didBecomeActiveNotification, object: nil)
        workspace.addObserver(
            self, selector: #selector(fellAsleep), name: NSWorkspace.willSleepNotification, object: nil)
        workspace.addObserver(self, selector: #selector(woke), name: NSWorkspace.didWakeNotification, object: nil)
        let login = DistributedNotificationCenter.default()
        login.addObserver(
            self, selector: #selector(locked), name: Notification.Name("com.apple.screenIsLocked"), object: nil,
            suspensionBehavior: .deliverImmediately)
        login.addObserver(
            self, selector: #selector(unlocked), name: Notification.Name("com.apple.screenIsUnlocked"), object: nil,
            suspensionBehavior: .deliverImmediately)
    }

    @objc func resignedActive() { store.left(.inactive, at: now()) }
    @objc func becameActive() { store.returned(from: .inactive, at: now()) }
    @objc func fellAsleep() { store.left(.asleep, at: now()) }
    @objc func woke() { store.returned(from: .asleep, at: now()) }
    @objc func locked() { store.left(.locked, at: now()) }
    @objc func unlocked() { store.returned(from: .locked, at: now()) }
}
