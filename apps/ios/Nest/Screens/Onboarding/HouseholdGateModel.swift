import Foundation
import Observation

/// Decides whether the signed-in user has a household to open, and creates or joins one.
@MainActor @Observable
final class HouseholdGateModel {
    enum State: Equatable {
        case loading
        /// The user belongs to no household.
        case onboarding
        case ready
        case failed(NestError.Code)
    }

    private(set) var state: State = .loading

    private let data: NestData
    private let signOutAction: @Sendable () async -> Void

    init(
        data: NestData = .live,
        signOut: @escaping @Sendable () async -> Void = {
            await PushRegistrar.shared.unregister()
            try? await supabaseAuth.signOut()
        }
    ) {
        self.data = data
        signOutAction = signOut
    }

    /// Reads the user's households. A cached household opens the app at once, and a
    /// failed refresh keeps it open; only a fresh, empty read asks for onboarding.
    func load() async {
        do {
            for try await snapshot in data.rows(Household.self) {
                if !snapshot.rows.isEmpty {
                    state = .ready
                } else if !snapshot.isCached {
                    state = .onboarding
                }
            }
        } catch {
            guard !Task.isCancelled, state != .ready else { return }
            state = .failed((NestError.from(error) as? NestError)?.code ?? .unknown)
        }
    }

    func retry() async {
        state = .loading
        await load()
    }

    /// Creates or joins a household, then empties the row cache, whose rows were read
    /// without one. A call that fails but took effect (its response was lost) counts as
    /// a success, so trying again never makes a second household.
    func submit(_ request: OnboardingRequest) async throws {
        do {
            try await data.call(
                request.function, params: request.params,
                invalidating: [Household.table, Member.table])
        } catch {
            guard let households = try? await data.api.select(Household.self),
                !households.isEmpty
            else { throw error }
        }
        await data.clearCache()
    }

    func signOut() async { await signOutAction() }
}
