import Foundation
import Observation

/// Loads the household and the signed-in email, renames it, creates, regenerates and revokes its
/// invite code, and leaves it.
@MainActor @Observable
final class HouseholdViewModel {
    private(set) var state: ScreenState<HouseholdRows> = .loading
    private(set) var email = ""

    private let data: NestData
    private let currentEmail: @Sendable () async -> String?
    private let signOutAction: @Sendable () async -> Void

    init(
        data: NestData = .live,
        currentEmail: @escaping @Sendable () async -> String? = {
            try? await supabaseAuth.session.user.email
        },
        signOut: @escaping @Sendable () async -> Void = {
            await PushRegistrar.shared.unregister()
            try? await supabaseAuth.signOut()
        }
    ) {
        self.data = data
        self.currentEmail = currentEmail
        signOutAction = signOut
    }

    /// Streams the screen's rows until the fresh fetch lands. Call from `.task`.
    func load() async {
        email = await currentEmail() ?? ""
        let stream = RowsCombiner.stream(
            initial: HouseholdRows(), sources: HouseholdRows.sources, data: data)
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

    /// Renames household `id` to `name`, trimmed, then reloads. A blank or overlong name is refused
    /// with `invalidRequest` before any request, and a household the member cannot see with
    /// `notFound`.
    func renameHousehold(id: String, to name: String) async throws {
        guard let name = HouseholdPresentation.validName(name) else {
            throw NestError(.invalidRequest)
        }
        let updated = try await data.update(
            Household.self, values: ["name": name], filters: [.eq("id", id)])
        if updated.isEmpty { throw NestError(.notFound) }
        await load()
    }

    /// Creates an invite code, replacing any active one, then reloads.
    func createInviteCode() async throws {
        try await data.call("create_invite_code", invalidating: [Household.table])
        await load()
    }

    /// Revokes the active invite code, then reloads.
    func revokeInviteCode() async throws {
        try await data.call("revoke_invite_code", invalidating: [Household.table])
        await load()
    }

    /// Leaves the household through `leave-household`, moving the member's own data into a new
    /// household of their own, then empties the row cache so nothing of the old one is shown.
    func leaveHousehold() async throws {
        let _: SupabaseAPI.Ignored = try await data.api.invoke("leave-household")
        await data.clearCache()
    }

    func signOut() async { await signOutAction() }
}
