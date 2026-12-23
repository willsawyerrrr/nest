import Foundation
import Observation

/// How a period is worded and picked from on screen.
extension PlanPeriod {
    /// `Week`, as the switch offers it.
    var label: String { noun.prefix(1).uppercased() + noun.dropFirst() }

    /// `Weekly`, leading a heading.
    var title: String { rawValue.prefix(1).uppercased() + rawValue.dropFirst() }

    /// `weekly`, within a sentence.
    var adjective: String { rawValue }

    /// `week`, as in "$10.00 a week".
    var noun: String { pick(weekly: "week", fortnightly: "fortnight", monthly: "month") }

    /// `/ wk`, after a figure.
    var suffix: String { pick(weekly: "/ wk", fortnightly: "/ fn", monthly: "/ mo") }

    /// How many of the period make a year.
    var perYear: Int { pick(weekly: 52, fortnightly: 26, monthly: 12) }

    func pick<Value>(weekly: Value, fortnightly: Value, monthly: Value) -> Value {
        switch self {
        case .weekly: weekly
        case .fortnightly: fortnightly
        case .monthly: monthly
        }
    }
}

/// The span the Spending screen reconciles: the household's pay cycle, payday to
/// payday, or a calendar month, first day to last.
enum SpendingRange: CaseIterable, Identifiable, Sendable {
    case payCycle, calendarMonth

    var id: Self { self }

    /// `Pay cycle`, as the switch offers it.
    var label: String {
        switch self {
        case .payCycle: "Pay cycle"
        case .calendarMonth: "Calendar month"
        }
    }

    /// One of the spans, as in "Spent this fortnight", for a pay cycle of `payCycle`.
    /// A monthly one runs payday to payday, so it is never called just a month.
    func noun(payCycle: PlanPeriod) -> String {
        switch self {
        case .payCycle: payCycle.pick(weekly: "week", fortnightly: "fortnight", monthly: "pay month")
        case .calendarMonth: "calendar month"
        }
    }

    /// The period plans are compared over, for a household paid every `payCycle`.
    func planPeriod(payCycle: PlanPeriod) -> PlanPeriod {
        switch self {
        case .payCycle: payCycle
        case .calendarMonth: .monthly
        }
    }
}

/// The period this member is viewing the plan by, and the range they are viewing
/// Spending over. Both live in memory only: every launch starts on the
/// household's pay cycle, as does signing out or a long enough absence.
@MainActor @Observable
final class ViewPeriodStore {
    static let shared = ViewPeriodStore(payCycle: { PayCycleStore.shared.cadence })

    /// A way the member can be away from the app; several can overlap.
    enum Absence {
        /// The app is in the background on iOS, or another app is in front on the Mac.
        case inactive
        case asleep
        case locked
    }

    /// How long an absence returns the member to the pay cycle.
    static let awayLimit: TimeInterval = 30 * 60

    /// The range the Spending and Allowance screens compare actual spend over.
    var spendingRange = SpendingRange.payCycle

    @ObservationIgnored private let payCyclePeriod: @MainActor () -> PlanPeriod
    @ObservationIgnored private var leftAt: Date?
    @ObservationIgnored private var absences: Set<Absence> = []
    private var chosen: PlanPeriod?

    /// `payCycle` supplies the household's pay cycle, read each time it is needed.
    init(payCycle: @escaping @MainActor () -> PlanPeriod = { .fortnightly }) {
        payCyclePeriod = payCycle
    }

    /// The household's pay cycle, the period shown until the member picks another.
    var payCycle: PlanPeriod { payCyclePeriod() }

    /// The period the plan's figures are shown in.
    var period: PlanPeriod {
        get { chosen ?? payCycle }
        set { chosen = newValue }
    }

    /// Returns both choices to the pay cycle.
    func reset() {
        chosen = nil
        spendingRange = .payCycle
        leftAt = nil
    }

    /// Notes that `absence` began at `instant`. Overlapping absences are one, timed
    /// from the first.
    func left(_ absence: Absence, at instant: Date) {
        absences.insert(absence)
        leftAt = leftAt ?? instant
    }

    /// Notes that `absence` ended at `instant`. The member is back once no other is
    /// under way, which resets after `awayLimit` or longer.
    func returned(from absence: Absence, at instant: Date) {
        absences.remove(absence)
        guard absences.isEmpty, let leftAt else { return }
        self.leftAt = nil
        if instant.timeIntervalSince(leftAt) >= Self.awayLimit { reset() }
    }
}

extension BudgetSummary.Amounts {
    func cents(in period: PlanPeriod) -> Int64 {
        period.pick(weekly: weeklyCents, fortnightly: fortnightlyCents, monthly: monthlyCents)
    }

    /// An amount stored per fortnight, in every period.
    init(perFortnight cents: Int64) {
        func share(_ period: PlanPeriod) -> Int64 {
            Int64((Double(cents * 26) / Double(period.perYear)).rounded())
        }
        self.init(
            weeklyCents: share(.weekly), fortnightlyCents: cents, monthlyCents: share(.monthly),
            annualCents: cents * 26)
    }
}

extension BudgetSummary.Group {
    /// The group's totals without its share of cash.
    var amounts: BudgetSummary.Amounts {
        .init(
            weeklyCents: weeklyCents, fortnightlyCents: fortnightlyCents,
            monthlyCents: monthlyCents, annualCents: annualCents)
    }
}

extension BudgetOverview.GroupAmounts {
    subscript(group: BudgetGroup) -> BudgetSummary.Amounts {
        switch group {
        case .needs: needs
        case .wants: wants
        case .discretionary: discretionary
        case .savings: savings
        case .investments: investments
        }
    }
}

extension BreakdownRollups.Total {
    func cents(in period: PlanPeriod) -> Int64 {
        period.pick(weekly: weeklyCents, fortnightly: fortnightlyCents, monthly: monthlyCents)
    }
}

extension BreakdownRollups.ItemAmounts {
    func cents(in period: PlanPeriod) -> Int64 {
        period.pick(weekly: weeklyCents, fortnightly: fortnightlyCents, monthly: monthlyCents)
    }
}

extension InflowFortnightlies.Item {
    func cents(in period: PlanPeriod) -> Int64? {
        period.pick(weekly: weeklyCents, fortnightly: fortnightlyCents, monthly: monthlyCents)
    }
}

extension PaySplitRoutes.Line {
    func cents(in period: PlanPeriod) -> Int {
        period.pick(weekly: weeklyCents, fortnightly: fortnightlyCents, monthly: monthlyCents)
    }
}

extension PaySplitRoutes.Account {
    func cents(in period: PlanPeriod) -> Int {
        period.pick(weekly: weeklyCents, fortnightly: fortnightlyCents, monthly: monthlyCents)
    }
}

extension PaySplitRoutes.Unassigned {
    func cents(in period: PlanPeriod) -> Int {
        period.pick(weekly: weeklyCents, fortnightly: fortnightlyCents, monthly: monthlyCents)
    }
}
