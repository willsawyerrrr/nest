import Foundation

/// The engine's projections for one set of rows: each goal's funding, each
/// active goal's own projection and each queued goal's place in the queue.
struct GoalsFigures: Equatable, Sendable {
    var contributions: [String: Int]
    var active: [String: GoalProjection]
    var queued: [String: QueuedGoalProjection]
}

/// The real rows a planning-mode comparison reads, with the figures from them.
struct GoalsBaseline: Equatable, Sendable {
    var rows: GoalsRows
    var figures: GoalsFigures
    /// Every real goal projected as if it were drawing its real funding now.
    var asActive: [String: GoalProjection]
}

/// One run of an ETA or figure; a comparison reads `real → proposed (±change)`.
enum GoalSegment: Equatable, Sendable {
    case plain(String)
    case struck(String)
    case proposed(String)
    case delta(String, MoneySign)
}

extension [GoalSegment] {
    /// The text with no styling.
    var text: String {
        map {
            switch $0 {
            case .plain(let value), .struck(let value), .proposed(let value), .delta(let value, _): value
            }
        }.joined()
    }
}

/// A goal's status flag.
struct GoalStatus: Equatable, Sendable {
    let label: String
    let tone: NestPill.Tone
}

/// A goal as listed: progress, status flag and ETA line.
struct GoalRow: Equatable, Identifiable, Sendable {
    let id: String
    let name: String
    let balanceCents: Int
    let targetCents: Int
    let percent: Double
    let status: GoalStatus
    let eta: [GoalSegment]
    let contribution: [GoalSegment]
    let contributionCents: Int
    let saverName: String?
    /// Whether the linked saver is gone and the goal wants another. Never for a goal
    /// Up manages, which goes with its saver.
    let saverDeleted: Bool
    let isManagedInUp: Bool
    /// Whether the goal is an Up Maybuy, which no budget item can fund.
    let isMaybuy: Bool

    var roundedPercent: Int { Int(percent.rounded()) }
}

/// What the Goals screen renders once loaded.
struct GoalsContent: Equatable, Sendable {
    let rows: GoalsRows
    let figures: GoalsFigures
    let baseline: GoalsBaseline?
    let householdID: String?
    let now: Date
}

/// The Goals screen's rows and copy, mirroring the PWA's `goalProjection` and
/// `GoalList` so both surfaces label and divide identically.
struct GoalsPresentation: Equatable, Sendable {
    static let managedLabel = "Managed in Up"
    static let addLineLabel = "Add budget item"
    static let managedNote =
        "Up sets this goal’s name, target, date and balance. Nest picks up changes when it next syncs."
    static let maybuyManagedNote =
        "Up sets this Maybuy’s name, price, instalments and balance. Nest picks up changes when it next syncs."
    static let maybuySettingsNote =
        "Only Nest uses this. The Maybuy’s own instalments fund it."
    static let settingsNote =
        "Only Nest uses these. Fund the goal with a Savings or Investments budget line; until then, drag it under Upcoming to set its place."
    static let noGoalsMessage =
        "No goals yet. A new goal waits under Upcoming until a Savings or Investments budget line funds it."
    static let noFundedGoalsMessage = "No goal has a budget line funding it."
    static let upcomingNote =
        "Saved towards once the goals above finish. Drag to reorder. A new goal waits here until a Savings or Investments budget line funds it."

    static let reachedNote =
        "At their target with no budget line funding them. One whose balance drops below its target returns to its place under Upcoming."

    let active: [GoalRow]
    /// The queued goals still to save for, listed under Upcoming.
    let queued: [GoalRow]
    /// The queued goals already at their target.
    let reached: [GoalRow]
    /// Every queued goal's id in queue order, reached ones included.
    let queueOrder: [String]
    /// What the funded list says when it is empty.
    let emptyMessage: String

    init(content: GoalsContent) {
        let rows = content.rows
        let figures = content.figures
        let (active, queued) = rows.partition(contributions: figures.contributions)
        let baseline = content.baseline

        self.active = active.compactMap { goal in
            guard let projection = figures.active[goal.id] else { return nil }
            let contribution = figures.contributions[goal.id] ?? 0
            let real = baseline?.asActive[goal.id]
            let realContribution = baseline.map { $0.figures.contributions[goal.id] ?? 0 }
            return Self.row(
                goal, saver: rows.saver(for: goal),
                balance: rows.balanceCents(of: goal),
                display: Self.activeDisplay(
                    goal, balance: rows.balanceCents(of: goal), contributionCents: contribution,
                    projection: projection, baseline: real),
                contributionCents: contribution, baselineContributionCents: realContribution)
        }
        queueOrder = queued.map(\.id)
        emptyMessage = rows.savingsGoals.isEmpty ? Self.noGoalsMessage : Self.noFundedGoalsMessage
        let queuedRow = { (goal: SavingsGoal) -> GoalRow? in
            guard let projection = figures.queued[goal.id] else { return nil }
            return Self.row(
                goal, saver: rows.saver(for: goal), balance: rows.balanceCents(of: goal),
                display: Self.queuedDisplay(
                    goal, balance: rows.balanceCents(of: goal), projection: projection,
                    baseline: baseline?.figures.queued[goal.id]),
                contributionCents: 0, baselineContributionCents: nil)
        }
        let isReached = { (goal: SavingsGoal) in figures.queued[goal.id]?.alreadyMet ?? false }
        self.queued = queued.filter { !isReached($0) }.compactMap(queuedRow)
        reached = queued.filter(isReached).compactMap(queuedRow)
    }

    private static func row(
        _ goal: SavingsGoal, saver: GoalSaver?, balance: Int,
        display: (status: GoalStatus, eta: [GoalSegment]), contributionCents: Int,
        baselineContributionCents: Int?
    ) -> GoalRow {
        GoalRow(
            id: goal.id, name: goal.name, balanceCents: balance, targetCents: goal.targetAmountCents,
            percent: percent(target: goal.targetAmountCents, balance: balance),
            status: display.status, eta: display.eta,
            contribution: compare(
                baseline: baselineContributionCents ?? contributionCents, proposed: contributionCents),
            contributionCents: contributionCents,
            saverName: saver.map(\.name),
            saverDeleted: !goal.isManagedInUp && saver?.isDeletedAtSource ?? false,
            isManagedInUp: goal.isManagedInUp, isMaybuy: goal.isMaybuy)
    }

    /// What Up set on a goal it manages, as its form lists it.
    static func managedDetails(_ goal: SavingsGoal, row: GoalRow) -> [(label: String, value: String)] {
        let date = goal.targetDate.map(BudgetPresentation.date) ?? "None"
        let target = MoneyFormat.cents(row.targetCents)
        let balance = ("Balance", MoneyFormat.cents(row.balanceCents))
        guard let status = goal.maybuyStatus else {
            return [("Name", row.name), ("Target", target), ("Target date", date), balance]
        }
        let progress =
            switch status {
            case .active: ("Last instalment", date)
            case .paused: ("Status", "Paused")
            case .saved: ("Status", "Saved")
            }
        return [
            ("Name", row.name), ("Price", target), ("Instalment", goal.instalment ?? "None"),
            progress, balance,
        ]
    }

    /// The percent of a target a balance covers, 100 for a zero target.
    static func percent(target: Int, balance: Int) -> Double {
        target > 0 ? min(100, Double(balance) / Double(target) * 100) : 100
    }

    static func fortnights(_ count: Int) -> String {
        "\(count) \(count == 1 ? "fortnight" : "fortnights")"
    }

    /// `4.50% p.a. assumed`, or `nil` when the goal models no interest.
    static func rateNote(bps: Int?) -> String? {
        guard let bps, bps > 0 else { return nil }
        return String(format: "%.2f%% p.a. assumed", Double(bps) / 100)
    }

    private static func withRate(
        _ goal: SavingsGoal, alreadyMet: Bool, _ status: GoalStatus, _ eta: [GoalSegment]
    ) -> (status: GoalStatus, eta: [GoalSegment]) {
        guard !alreadyMet, let note = rateNote(bps: goal.annualInterestBps) else { return (status, eta) }
        return (status, eta + [.plain(" · \(note)")])
    }

    // MARK: Comparisons

    /// A money figure, or `real → proposed (±change)` where the sandbox moved it.
    static func compare(baseline: Int, proposed: Int) -> [GoalSegment] {
        guard baseline != proposed else { return [.plain(MoneyFormat.cents(proposed))] }
        let change = proposed - baseline
        let sign = change > 0 ? "+" : "\u{2212}"
        return [
            .struck(MoneyFormat.cents(baseline)), .plain(" \u{2192} "),
            .proposed(MoneyFormat.cents(proposed)), .plain(" "),
            .delta("(\(sign)\(MoneyFormat.cents(abs(change))))", MoneySign(cents: change)),
        ]
    }

    /// A date, or `real → proposed (N days sooner|later)` where the sandbox moved it.
    static func compareDate(baseline: String?, proposed: String?) -> [GoalSegment] {
        func show(_ iso: String?) -> String { iso.map(BudgetPresentation.date) ?? "no ETA" }
        guard baseline != proposed else { return [.plain(show(proposed))] }
        var segments: [GoalSegment] = [
            .struck(show(baseline)), .plain(" \u{2192} "), .proposed(show(proposed)),
        ]
        if let baseline, let proposed, let days = dayDelta(from: baseline, to: proposed) {
            let magnitude = "\(abs(days)) day\(abs(days) == 1 ? "" : "s")"
            segments += [
                .plain(" "),
                .delta(days < 0 ? "(\(magnitude) sooner)" : "(\(magnitude) later)", days < 0 ? .positive : .negative),
            ]
        }
        return segments
    }

    private static func dayDelta(from: String, to: String) -> Int? {
        func parse(_ iso: String) -> Date? {
            let parts = iso.split(separator: "-").compactMap { Int($0) }
            guard parts.count == 3 else { return nil }
            return Calendar(identifier: .gregorian).date(
                from: DateComponents(year: parts[0], month: parts[1], day: parts[2]))
        }
        guard let a = parse(from), let b = parse(to) else { return nil }
        return Calendar(identifier: .gregorian).dateComponents([.day], from: a, to: b).day
    }

    // MARK: Displays

    private static let reached = GoalStatus(label: "Reached", tone: .positive)
    private static let onTrack = GoalStatus(label: "On track", tone: .positive)
    private static let behind = GoalStatus(label: "Behind", tone: .warning)
    private static let paused = GoalStatus(label: "Paused", tone: .neutral)
    private static let noETA = GoalStatus(label: "No ETA", tone: .neutral)

    /// A Maybuy's status flag and ETA line, from where Up says its instalments are up to.
    private static func maybuyDisplay(
        _ goal: SavingsGoal, _ status: MaybuyStatus, alreadyMet: Bool
    ) -> (status: GoalStatus, eta: [GoalSegment]) {
        let instalment = goal.instalment ?? ""
        switch status {
        case .saved: return (reached, [.plain("Saved. Buy it or keep the money in Up.")])
        case .paused: return (paused, [.plain("\(instalment) · paused in Up")])
        case .active:
            let last = goal.targetDate.map { " · last on \(BudgetPresentation.date($0))" } ?? ""
            return (alreadyMet ? reached : onTrack, [.plain(instalment + last)])
        }
    }

    /// An active goal's status flag and ETA line; a Maybuy's comes from its instalments.
    static func activeDisplay(
        _ goal: SavingsGoal, balance: Int, contributionCents: Int, projection: GoalProjection,
        baseline: GoalProjection?
    ) -> (status: GoalStatus, eta: [GoalSegment]) {
        if let status = goal.maybuyStatus {
            return maybuyDisplay(goal, status, alreadyMet: projection.alreadyMet)
        }
        if projection.alreadyMet {
            return withRate(goal, alreadyMet: true, reached, [.plain("Goal reached.")])
        }
        if let targetDate = goal.targetDate {
            let required = Int(projection.requiredFortnightlyContributionCents ?? 0)
            let isOnTrack = contributionCents >= required
            let suffix = isOnTrack ? "" : " (contributing \(MoneyFormat.perFortnight(contributionCents)))"
            let baselineRequired = Int(baseline?.requiredFortnightlyContributionCents ?? Int64(required))
            let lead = "By \(BudgetPresentation.date(targetDate)) needs "
            let eta: [GoalSegment] =
                baselineRequired == required
                ? [.plain("\(lead)\(MoneyFormat.perFortnight(required))\(suffix)")]
                : [.plain(lead)] + compare(baseline: baselineRequired, proposed: required)
                    + [.plain(" / fn\(suffix)")]
            return withRate(goal, alreadyMet: false, isOnTrack ? onTrack : behind, eta)
        }
        if let count = projection.fortnightsToTarget, let completion = projection.projectedCompletionDate {
            let lead = "\(fortnights(count)) \u{2014} "
            let baselineISO = baseline?.projectedCompletionDate ?? completion
            let eta: [GoalSegment] =
                baselineISO == completion
                ? [.plain("\(lead)\(BudgetPresentation.date(completion))")]
                : [.plain(lead)] + compareDate(baseline: baselineISO, proposed: completion)
            return withRate(goal, alreadyMet: false, onTrack, eta)
        }
        return withRate(goal, alreadyMet: false, noETA, [.plain("Link a savings item to project an ETA.")])
    }

    /// A queued goal's status flag and ETA line.
    static func queuedDisplay(
        _ goal: SavingsGoal, balance: Int, projection: QueuedGoalProjection,
        baseline: QueuedGoalProjection?
    ) -> (status: GoalStatus, eta: [GoalSegment]) {
        if projection.alreadyMet {
            return withRate(goal, alreadyMet: true, reached, [.plain("Goal reached.")])
        }
        guard let start = projection.projectedStartDate else {
            return withRate(
                goal, alreadyMet: false, noETA, [.plain("No projected start \u{2014} fund a goal above.")])
        }
        let startsLead = "Starts \(BudgetPresentation.date(start)) · "
        if let targetDate = goal.targetDate {
            let required = Int(projection.requiredFortnightlyContributionCents ?? 0)
            let completion = projection.projectedCompletionDate
            let isOnTrack = completion.map { $0 <= targetDate } ?? false
            let baselineRequired = Int(baseline?.requiredFortnightlyContributionCents ?? Int64(required))
            let lead = "\(startsLead)By \(BudgetPresentation.date(targetDate)) needs "
            let eta: [GoalSegment] =
                baselineRequired == required
                ? [.plain("\(lead)\(MoneyFormat.perFortnight(required))")]
                : [.plain(lead)] + compare(baseline: baselineRequired, proposed: required)
                    + [.plain(" / fn")]
            return withRate(goal, alreadyMet: false, isOnTrack ? onTrack : behind, eta)
        }
        let upcoming = GoalStatus(label: "Upcoming", tone: .info)
        guard let completion = projection.projectedCompletionDate else {
            return withRate(goal, alreadyMet: false, upcoming, [.plain("\(startsLead)no completion projected")])
        }
        let lead =
            projection.fortnightsToTarget.map { "\(startsLead)\(fortnights($0)) \u{2014} " } ?? startsLead
        let baselineISO = baseline?.projectedCompletionDate ?? completion
        let eta: [GoalSegment] =
            baselineISO == completion
            ? [.plain("\(lead)\(BudgetPresentation.date(completion))")]
            : [.plain(lead)] + compareDate(baseline: baselineISO, proposed: completion)
        return withRate(goal, alreadyMet: false, upcoming, eta)
    }

    // MARK: Queue order

    /// The queued ids after dropping `dragged` onto `over`, or `nil` for a no-op.
    static func nextQueueOrder(_ ids: [String], dragged: String, over: String) -> [String]? {
        guard dragged != over, let from = ids.firstIndex(of: dragged), let to = ids.firstIndex(of: over)
        else { return nil }
        var reordered = ids
        reordered.move(fromOffsets: IndexSet(integer: from), toOffset: to > from ? to + 1 : to)
        return reordered
    }

    /// The whole queue's order after dropping the upcoming goal `dragged` onto `over`, or
    /// `nil` for a no-op. Reached goals keep their slots.
    func reordered(dragging dragged: String, over: String) -> [String]? {
        guard let order = Self.nextQueueOrder(queued.map(\.id), dragged: dragged, over: over) else { return nil }
        let moving = Set(order)
        var next = order.makeIterator()
        return queueOrder.map { moving.contains($0) ? next.next() ?? $0 : $0 }
    }

    /// The queued goal whose row is at `y`, or the nearest to it.
    static func dropTarget(at y: CGFloat, ids: [String], frames: [String: CGRect]) -> String? {
        func distance(_ id: String) -> CGFloat {
            guard let frame = frames[id] else { return .infinity }
            return max(frame.minY - y, y - frame.maxY, 0)
        }
        return ids.min { distance($0) < distance($1) }
    }
}
