import GoogleSignIn
import SwiftUI

@main
struct NestApp: App {
    @State private var auth = AuthModel()
    @Environment(\.scenePhase) private var scenePhase
    @PlatformAppDelegateAdaptor private var appDelegate

    init() {
        #if os(macOS)
            Telemetry.bootstrap(namespace: "nest", service: "macos", appGroup: ShareInbox.appGroupIdentifier)
        #else
            Telemetry.bootstrap(namespace: "nest", service: "ios", appGroup: ShareInbox.appGroupIdentifier)
        #endif
        Log.info("Launched")
    }

    var body: some Scene {
        WindowGroup {
            #if DEBUG
                if GoalsFixture.isRequested {
                    GoalsFixture.screen()
                } else if OnboardingFixture.isRequested {
                    OnboardingFixture.Screen()
                } else {
                    content
                }
            #else
                content
            #endif
        }
    }

    private var content: some View {
        ContentView()
            .environment(auth)
            .task {
                auth.start()
                requestNotificationAuthorization()
            }
            .onChange(of: auth.state) { _, state in
                refreshSystemSurfaces(for: state)
                if state == .signedOut {
                    ViewPeriodStore.shared.reset()
                    PayCycleStore.shared.clear()
                }
            }
            .onChange(of: scenePhase) { _, phase in
                #if os(iOS)
                    noteAbsence(phase)
                #endif
                if phase == .active { refreshSystemSurfaces(for: auth.state) }
            }
            .onOpenURL { url in
                _ = GIDSignIn.sharedInstance.handle(url)
            }
    }

    #if os(iOS)
        /// Times the member's absence from backgrounding to the next activation.
        private func noteAbsence(_ phase: ScenePhase) {
            switch phase {
            case .background: ViewPeriodStore.shared.left(.inactive, at: Date())
            case .active: ViewPeriodStore.shared.returned(from: .inactive, at: Date())
            default: break
            }
        }
    #endif

    /// The App Shortcut phrases and the Spotlight index name the household's
    /// budget lines and routed accounts, so they refresh once a session exists
    /// and whenever the app becomes active, and the index empties on sign-out.
    /// The pay cycle, which another member may have changed, refreshes with them, as
    /// does the check behind the What's new button's dot.
    private func refreshSystemSurfaces(for state: AuthModel.SessionState) {
        switch state {
        case .signedIn:
            NestShortcuts.updateAppShortcutParameters()
            Task { await PushRegistrar.shared.sync() }
            Task { await PayCycleStore.shared.load() }
            Task { await WhatsNewViewModel.shared.check() }
            Task { await SpotlightIndexer.shared.refresh() }
        case .signedOut:
            Task { await SpotlightIndexer.shared.clear() }
        case .unknown:
            break
        }
    }
}
