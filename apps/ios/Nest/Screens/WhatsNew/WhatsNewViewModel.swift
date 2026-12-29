import Foundation
import Observation

/// Loads the changelog, for the What's new screen and the dot on the shell's button.
@MainActor @Observable
final class WhatsNewViewModel {
    static let shared = WhatsNewViewModel()

    private(set) var state: ScreenState<Changelog> = .loading

    /// Whether the shell's What's new button carries its dot.
    var hasNewFeature: Bool { state.value?.hasNewFeature ?? false }

    /// How long `check` trusts a loaded changelog, as the PWA's query does.
    private static let staleAfter: TimeInterval = 10 * 60

    @ObservationIgnored private var loadedAt: Date?
    @ObservationIgnored private let changelog: ChangelogSource
    @ObservationIgnored private let now: @Sendable () -> Date

    init(changelog: ChangelogSource = .live, now: @escaping @Sendable () -> Date = Date.init) {
        self.changelog = changelog
        self.now = now
    }

    /// Loads the changelog; a failed refresh keeps the shown one. Call from `.task`.
    func load() async {
        do {
            let loaded = try await changelog.load()
            state = .loaded(loaded, isRefreshing: false, refreshError: nil)
            loadedAt = now()
        } catch is CancellationError {
            return
        } catch {
            let failure = (NestError.from(error) as? NestError) ?? NestError(.unknown)
            if let shown = state.value {
                state = .loaded(shown, isRefreshing: false, refreshError: failure)
            } else {
                state = .failed(failure)
            }
        }
    }

    /// Loads the changelog unless it loaded in the last ten minutes, for the
    /// shell's dot at launch and on returning to the foreground.
    func check() async {
        if let loadedAt, now().timeIntervalSince(loadedAt) < Self.staleAfter { return }
        await load()
    }

    /// Discards the shown state and loads again.
    func retry() async {
        if state.value == nil { state = .loading }
        await load()
    }
}
