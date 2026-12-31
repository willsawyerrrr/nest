import Foundation
import Observation

/// Loads the household's members and calendar feed through the cache, and drives
/// connecting and disconnecting Up and minting the feed.
/// Secrets (the Up token, the feed token) are held only for the call that uses them
/// and are never logged or cached.
@MainActor @Observable
final class ConnectionsViewModel {
    /// The subscription URLs of a feed minted this session, shown once.
    struct FeedLinks: Equatable {
        let https: String
        let webcal: String
    }

    private(set) var state: ScreenState<ConnectionsRows> = .loading
    private(set) var upBusy = false
    private(set) var upError: NestError?
    private(set) var feedBusy = false
    private(set) var feedError: NestError?
    private(set) var feedLinks: FeedLinks?
    /// The signed-in user's id, resolved on `load()`.
    private(set) var userID: String?

    private let data: NestData
    private let feedBase: URL

    init(data: NestData = .live, feedBase: URL = SupabaseConfig.url) {
        self.data = data
        self.feedBase = feedBase
    }

    /// Streams the screen's rows until the fresh fetch lands. Call from `.task`.
    func load() async {
        userID = try? await data.userID()
        let stream = RowsCombiner.stream(
            initial: ConnectionsRows(), sources: ConnectionsRows.sources, data: data)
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

    // MARK: Up

    /// Sends the token and how far back to sync to `up-connect`, then reloads the members.
    func connectUp(token: String, history: UpHistoryRange) async {
        upBusy = true
        upError = nil
        defer { upBusy = false }
        do {
            let _: IgnoredResponse = try await data.api.invoke(
                "up-connect", body: UpConnectBody(token: token, history: history))
            Log.sync.info("Up connected")
            await refresh([Member.table])
        } catch {
            Log.sync.failure("Up connection failed", error)
            upError = Self.failure(error)
        }
    }

    /// Calls `up-disconnect`, then reloads the members.
    func disconnectUp() async {
        upBusy = true
        upError = nil
        defer { upBusy = false }
        do {
            let _: IgnoredResponse = try await data.api.invoke("up-disconnect")
            Log.sync.info("Up disconnected")
            await refresh([Member.table])
        } catch {
            Log.sync.failure("Up disconnection failed", error)
            upError = Self.failure(error)
        }
    }

    // MARK: Calendar feed

    /// Mints (or replaces) the household's feed token, keeping its URLs to show once.
    func createFeed() async {
        feedBusy = true
        feedError = nil
        defer { feedBusy = false }
        do {
            let token: String = try await data.api.rpc("create_calendar_feed_token")
            let urls = ConnectionsPresentation.feedURLs(token: token, base: feedBase)
            feedLinks = FeedLinks(https: urls.https, webcal: urls.webcal)
            await refresh([CalendarFeed.table])
        } catch {
            feedError = Self.failure(error)
        }
    }

    /// Revokes the household's feed token.
    func revokeFeed() async {
        feedBusy = true
        feedError = nil
        defer { feedBusy = false }
        do {
            try await data.api.call("revoke_calendar_feed_token")
            feedLinks = nil
            await refresh([CalendarFeed.table])
        } catch {
            feedError = Self.failure(error)
        }
    }

    // MARK: Plumbing

    /// Drops the cached rows of `tables` and reloads.
    private func refresh(_ tables: Set<String>) async {
        if let user = try? await data.userID() {
            await data.cache.invalidate(tables: tables, user: user)
        }
        await load()
    }

    private static func failure(_ error: Error) -> NestError {
        (NestError.from(error) as? NestError) ?? NestError(.unknown)
    }
}
