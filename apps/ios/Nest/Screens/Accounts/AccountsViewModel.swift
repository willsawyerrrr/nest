import Foundation
import Observation

/// Loads the accounts the member can see, with the household's members, through
/// the cache; also saves a new name for an account.
@MainActor @Observable
final class AccountsViewModel {
    private(set) var state: ScreenState<AccountsRows> = .loading
    private(set) var userID: String?

    private let data: NestData

    init(data: NestData = .live) {
        self.data = data
    }

    /// Streams the screen's rows until the fresh fetch lands. Call from `.task`.
    func load() async {
        userID = try? await data.userID()
        let stream = RowsCombiner.stream(
            initial: AccountsRows(), sources: AccountsRows.sources, data: data)
        do {
            for try await snapshot in stream {
                state = .loaded(snapshot.rows, isRefreshing: snapshot.isCached, refreshError: nil)
            }
        } catch is CancellationError {
            return
        } catch {
            let failure = (NestError.from(error) as? NestError) ?? NestError(.unknown)
            if let rows = state.value {
                state = .loaded(rows, isRefreshing: false, refreshError: failure)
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

    /// Names an account, wherever it is listed.
    func rename(accountID: String, to name: String) async throws {
        let saved = try await data.update(
            Account.self, values: AccountRename(name: name), filters: [.eq("id", accountID)],
            also: [AccountWithBalance.table, AccountDirectoryEntry.table])
        guard !saved.isEmpty else { throw NestError(.unknown) }
        await load()
    }
}
