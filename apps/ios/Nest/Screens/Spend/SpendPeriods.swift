import Foundation

/// The period an item's actual spend is compared over: the shortest of the
/// household's pay cycle, the calendar month, quarter and financial year holding
/// a whole turn of its cadence.
enum SpendWindow: Equatable, Sendable {
    case payCycle, month, quarter, year

    /// The window for a cadence in a household paid every `payCycle`.
    init(_ frequency: Frequency, interval: Int?, payCycle: PlanPeriod) {
        let turns = max(1, interval ?? 1)
        /// The shortest pay cycle holding a whole turn; `nil` past a month.
        let shortest: PlanPeriod? =
            switch frequency {
            case .weekly: .weekly
            case .fortnightly: .fortnightly
            case .monthly: .monthly
            case .quarterly, .biannual, .annual: nil
            case .everyNWeeks:
                turns == 1 ? .weekly : turns == 2 ? .fortnightly : turns <= 4 ? .monthly : nil
            case .everyNMonths: turns == 1 ? .monthly : nil
            }
        if let shortest {
            self = shortest.perYear >= payCycle.perYear ? .payCycle : .month
        } else {
            switch frequency {
            case .quarterly: self = .quarter
            case .everyNWeeks: self = turns <= 13 ? .quarter : .year
            case .everyNMonths: self = turns <= 3 ? .quarter : .year
            default: self = .year
            }
        }
    }

    /// The window over `range`: the items compared over a pay cycle are compared
    /// over the month when Spending shows a calendar month.
    func within(_ range: SpendingRange) -> SpendWindow {
        self == .payCycle ? range.window : self
    }

    /// What an item planned at `amounts` expects over its window of `periods`.
    func plannedCents(_ amounts: BudgetSummary.Amounts, over periods: BudgetSpendPeriods) -> Int64 {
        switch self {
        case .payCycle: periods.ofTurn(amounts.cents(in: periods.cadence))
        case .month: Self.share(amounts.annualCents, of: 12)
        case .quarter: Self.share(amounts.annualCents, of: 4)
        case .year: amounts.annualCents
        }
    }

    private static func share(_ cents: Int64, of parts: Int64) -> Int64 {
        Int64((Double(cents) / Double(parts)).rounded())
    }
}

/// The periods the Spending screen reads spend over for the pay cycle or calendar
/// month shown. The month, quarter and financial year are the ones holding
/// `reference`: the shown span's last day, or today within the current one.
struct BudgetSpendPeriods: Equatable, Hashable, Sendable {
    let range: SpendingRange
    /// The pay-cycle period or calendar month being reconciled.
    let shown: SpendPeriod
    /// The pay cycle's cadence over `shown`.
    let cadence: PlanPeriod
    /// The whole turn of the pay cycle `shown` belongs to, longer than it where a
    /// change of cycle cut it short.
    let turn: SpendPeriod
    let reference: String
    let month: SpendPeriod
    let quarter: SpendPeriod
    let year: SpendPeriod
    /// The financial year from its first day through `reference`.
    let yearToDate: SpendPeriod

    init(
        _ range: SpendingRange, shown: SpendPeriod, today: String,
        cadence: PlanPeriod = .fortnightly, turn: SpendPeriod? = nil
    ) {
        self.range = range
        self.shown = shown
        self.cadence = cadence
        self.turn = turn ?? shown
        reference = min(shown.periodEnd, today)
        let (y, m, _) = SpendDates.parts(reference)
        month = SpendPeriod(
            periodStart: SpendDates.iso(y, m, 1), periodEnd: SpendDates.lastDay(y, m))
        let firstMonth = (m - 1) / 3 * 3 + 1
        quarter = SpendPeriod(
            periodStart: SpendDates.iso(y, firstMonth, 1),
            periodEnd: SpendDates.lastDay(y, firstMonth + 2))
        let fyStart = Self.financialYearStart(of: reference)
        year = SpendPeriod(
            periodStart: fyStart, periodEnd: SpendDates.iso(SpendDates.parts(fyStart).0 + 1, 6, 30))
        yearToDate = SpendPeriod(periodStart: year.periodStart, periodEnd: reference)
    }

    /// Whether a change of pay cycle cut the period shown short.
    var isCut: Bool { shown != turn }

    /// The part of `cents`, planned over a whole turn, that the period shown covers.
    func ofTurn(_ cents: Int64) -> Int64 {
        isCut ? Int64((Double(cents) * Double(shown.days) / Double(turn.days)).rounded()) : cents
    }

    func period(_ window: SpendWindow) -> SpendPeriod {
        switch window.within(range) {
        case .payCycle: shown
        case .month: month
        case .quarter: quarter
        case .year: year
        }
    }

    /// Every distinct period read, the one shown first.
    var all: [SpendPeriod] {
        [shown, month, quarter, year, yearToDate].reduce(into: []) { periods, period in
            if !periods.contains(period) { periods.append(period) }
        }
    }

    /// The calendar month `offset` months from the one holding local day `today`.
    static func calendarMonth(today: String, offset: Int) -> SpendPeriod {
        let (year, month, _) = SpendDates.parts(SpendDates.adding(months: offset, to: today))
        return SpendPeriod(
            periodStart: SpendDates.iso(year, month, 1), periodEnd: SpendDates.lastDay(year, month))
    }

    /// The first day of the financial year holding local day `day`.
    static func financialYearStart(of day: String) -> String {
        let (year, month, _) = SpendDates.parts(day)
        return SpendDates.iso(month >= 7 ? year : year - 1, 7, 1)
    }

    /// The financial year's label: `FY2027`.
    var yearLabel: String { "FY\(year.periodEnd.prefix(4))" }

    /// What an item planned at `annualCents` should have accrued by `reference`:
    /// its annual amount's share of the financial year's days it was active
    /// through `reference`, from its start (`startsOn`) up to the day before it
    /// retired (`retiredOn`, exclusive).
    func accruedCents(annualCents: Int64, startsOn: String?, retiredOn: String?) -> Int64 {
        let from = max(year.periodStart, startsOn ?? year.periodStart)
        let through = retiredOn.map { min(reference, SpendDates.adding(-1, to: $0)) } ?? reference
        let total = SpendDates.days(from: year.periodStart, through: year.periodEnd)
        let run = from > through ? 0 : SpendDates.days(from: from, through: through)
        guard total > 0 else { return 0 }
        return Int64((Double(annualCents) * Double(run) / Double(total)).rounded())
    }
}

extension SpendingRange {
    /// The window as long as the range.
    var window: SpendWindow {
        switch self {
        case .payCycle: .payCycle
        case .calendarMonth: .month
        }
    }
}

/// Plain-date arithmetic on ISO `YYYY-MM-DD` local dates.
enum SpendDates {
    private static let calendar: Calendar = {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "UTC")!
        return calendar
    }()

    static func parts(_ iso: String) -> (Int, Int, Int) {
        let parts = iso.split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3 else { return (1970, 1, 1) }
        return (parts[0], parts[1], parts[2])
    }

    static func iso(_ year: Int, _ month: Int, _ day: Int) -> String {
        String(format: "%04d-%02d-%02d", year, month, day)
    }

    /// The last day of `month` in `year`.
    static func lastDay(_ year: Int, _ month: Int) -> String {
        let first = calendar.date(from: DateComponents(year: year, month: month, day: 1))!
        let days = calendar.range(of: .day, in: .month, for: first)!.count
        return iso(year, month, days)
    }

    /// How many days `from` through `through` span, both included.
    static func days(from: String, through: String) -> Int {
        guard let start = date(from), let end = date(through) else { return 0 }
        return (calendar.dateComponents([.day], from: start, to: end).day ?? -1) + 1
    }

    /// `iso` moved by `days`.
    static func adding(_ days: Int, to iso: String) -> String {
        guard let start = date(iso), let moved = calendar.date(byAdding: .day, value: days, to: start)
        else { return iso }
        let parts = calendar.dateComponents([.year, .month, .day], from: moved)
        return Self.iso(parts.year!, parts.month!, parts.day!)
    }

    /// `iso` moved by `months` calendar months, its day clamped to the month's last.
    static func adding(months: Int, to iso: String) -> String {
        let (y, m, d) = parts(iso)
        let index = y * 12 + (m - 1) + months
        let (year, month) = (index / 12, index % 12 + 1)
        let (_, _, last) = parts(lastDay(year, month))
        return Self.iso(year, month, min(d, last))
    }

    private static func date(_ iso: String) -> Date? {
        let (y, m, d) = parts(iso)
        return calendar.date(from: DateComponents(year: y, month: m, day: d))
    }
}

extension SpendPeriod {
    /// How many days the period spans, both ends included.
    var days: Int { SpendDates.days(from: periodStart, through: periodEnd) }
}

extension BudgetLine {
    /// The last local day the line applies, the day before `retiredOn`; `nil` when open-ended.
    var lastActiveDay: String? { retiredOn.map { SpendDates.adding(-1, to: $0) } }

    /// `lastActiveDay` of a Temporary line; `nil` in every other group.
    var endsOn: String? { lineGroup == .temporary ? lastActiveDay : nil }

    /// Whether the line is in the plan on any day of `period`.
    func overlaps(_ period: SpendPeriod) -> Bool {
        (startsOn.map { $0 <= period.periodEnd } ?? true)
            && (retiredOn.map { $0 > period.periodStart } ?? true)
    }

    /// The share of `period`'s days the line is in the plan, from its start up
    /// to the day before it retired.
    func activeShare(of period: SpendPeriod) -> Double {
        let from = max(period.periodStart, startsOn ?? period.periodStart)
        let through = retiredOn.map { min(period.periodEnd, SpendDates.adding(-1, to: $0)) } ?? period.periodEnd
        let total = period.days
        guard total > 0, from <= through else { return 0 }
        return Double(SpendDates.days(from: from, through: through)) / Double(total)
    }

    /// `cents` over `period`, scaled to the share of it the line is in the plan.
    func prorated(_ cents: Int64, over period: SpendPeriod) -> Int64 {
        Int64((Double(cents) * activeShare(of: period)).rounded())
    }
}

extension [BudgetLine] {
    /// The lines in the plan on any day of `period`.
    func active(in period: SpendPeriod) -> [BudgetLine] { filter { $0.overlaps(period) } }
}
