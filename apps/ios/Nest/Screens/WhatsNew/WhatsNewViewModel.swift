import Foundation
import Observation

/// Loads the changelog.
@MainActor @Observable
final class WhatsNewViewModel {
    private(set) var state: ScreenState<Changelog> = .loading

    private let changelog: ChangelogSource

    init(changelog: ChangelogSource = .live) {
        self.changelog = changelog
    }

    /// Loads the changelog; a failed refresh keeps the shown one. Call from `.task`.
    func load() async {
        do {
            let loaded = try await changelog.load()
            state = .loaded(loaded, isRefreshing: false, refreshError: nil)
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

    /// Discards the shown state and loads again.
    func retry() async {
        if state.value == nil { state = .loading }
        await load()
    }
}
