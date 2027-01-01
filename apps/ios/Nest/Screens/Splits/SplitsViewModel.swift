import Foundation
import Observation

/// What the Pay splits screen renders once loaded.
struct SplitsContent: Equatable, Sendable {
    let rows: SplitsRows
    let routes: PaySplitRoutes
    /// The pay cycle in force for the pay the routes are for.
    var cadence = PlanPeriod.fortnightly
    /// The payday the routes are for; nil while the household has confirmed none.
    var payday: String?
    /// The lines in today's plan that end before that pay, so no split covers them.
    var ending: [BudgetLine] = []
}

/// Loads the household's routing rows through the cache, routes the plan its next
/// pay funds in the engine and publishes the result. Also performs the screen's writes: setting
/// the pay account, confirming a split and clearing one.
@MainActor @Observable
final class SplitsViewModel {
    private(set) var state: ScreenState<SplitsContent> = .loading
    /// The fixed message of the last write that failed; nil once a write succeeds.
    private(set) var actionError: NestError?

    private let data: NestData
    private let route: @Sendable (PaySplitRoutesInput) async throws -> PaySplitRoutes
    private let nextPay: @Sendable (NextPayInput) async throws -> NextPay
    private let now: @Sendable () -> Date

    init(
        data: NestData = .live,
        route: @escaping @Sendable (PaySplitRoutesInput) async throws -> PaySplitRoutes =
            ScreenEngine.paySplitRoutes,
        nextPay: @escaping @Sendable (NextPayInput) async throws -> NextPay = ScreenEngine.nextPay,
        now: @escaping @Sendable () -> Date = Date.init
    ) {
        self.data = data
        self.route = route
        self.nextPay = nextPay
        self.now = now
    }

    /// Streams the screen's rows until the fresh fetch lands. Call from `.task`.
    func load() async {
        let year = await data.financialYear(containing: now())
        let stream = RowsCombiner.stream(
            initial: SplitsRows(),
            sources: SplitsRows.sources(financialYear: year),
            data: data)
        do {
            for try await snapshot in stream {
                let rows = snapshot.rows
                let today = rows.today(at: now())
                let pay = try await nextPay(
                    NextPayInput(cycles: rows.payCycles, inflows: rows.inflows, today: today))
                let routes = try await route(rows.input(on: pay.day))
                state = .loaded(
                    SplitsContent(
                        rows: rows, routes: routes, cadence: pay.cadence, payday: pay.payday,
                        ending: rows.ending(before: pay.day, today: today)),
                    isRefreshing: snapshot.isCached, refreshError: nil)
            }
        } catch is CancellationError {
            return
        } catch {
            let failure = (NestError.from(error) as? NestError) ?? NestError(.unknown)
            if let content = state.value {
                state = .loaded(content, isRefreshing: false, refreshError: failure)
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

    /// Designates the household's pay account, or clears it with `nil`.
    func setPayAccount(_ accountID: String?) async {
        await write {
            try await data.call(
                "set_household_pay_account", params: PayAccountParams(accountID: accountID),
                invalidating: [Household.table])
        }
    }

    /// Records `split` as what the household has set for the account.
    func confirm(accountID: String, _ split: ConfirmedSplit) async {
        await write {
            try await data.call(
                "confirm_pay_split", params: ConfirmSplitParams(accountID: accountID, split: split),
                invalidating: [PaySplit.table])
        }
    }

    /// Deletes the account's confirmed split.
    func clear(accountID: String) async {
        await write {
            try await data.delete(PaySplit.self, filters: [.eq("account_id", accountID)])
        }
    }

    private func write<R>(_ operation: () async throws -> R) async {
        do {
            _ = try await operation()
            actionError = nil
        } catch {
            actionError = (NestError.from(error) as? NestError) ?? NestError(.unknown)
        }
        await load()
    }
}

/// `set_household_pay_account`'s argument; a cleared account is sent as an
/// explicit `null`, as the RPC reads it.
struct PayAccountParams: Encodable, Sendable, Equatable {
    let accountID: String?

    enum CodingKeys: String, CodingKey { case accountID = "p_account_id" }

    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(accountID, forKey: .accountID)
    }
}

/// `confirm_pay_split`'s arguments.
struct ConfirmSplitParams: Encodable, Sendable, Equatable {
    let accountID: String
    let split: ConfirmedSplit

    enum CodingKeys: String, CodingKey {
        case accountID = "p_account_id"
        case cents = "p_cents"
        case cadence = "p_cadence"
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(accountID, forKey: .accountID)
        try container.encode(split.cents, forKey: .cents)
        try container.encode(split.cadence, forKey: .cadence)
    }
}
