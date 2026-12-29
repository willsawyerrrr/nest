import Foundation

/// One held sandbox change, as the Planning screen lists it.
struct PendingChange: Equatable, Identifiable, Sendable {
    enum Kind: String, Sendable {
        case edit, new, removed

        var title: String {
            switch self {
            case .edit: "Edited"
            case .new: "New"
            case .removed: "Removed"
            }
        }
    }

    let table: PlanningTable
    let rowID: String
    let name: String
    let kind: Kind
    /// `was → now` for one edited field, a count for several; `nil` otherwise.
    let detail: String?

    var id: String { "\(table.rawValue)/\(rowID)" }
}

/// A row the Planning screen offers for a what-if amount edit.
struct EditableAmount: Equatable, Identifiable, Sendable {
    let table: PlanningTable
    let rowID: String
    let name: String
    /// The column the edit patches.
    let column: String
    let cents: Int

    var id: String { "\(table.rawValue)/\(rowID)" }
}

/// Pure functions turning the sandbox and the rows into what the Planning screen
/// shows, so they test without a screen.
enum PlanningPresentation {
    /// Every held change, tables in sandbox order, each table's edits then
    /// creations then removals.
    static func pending(_ state: PlanningState, real: SummaryRows) -> [PendingChange] {
        PlanningTable.allCases.flatMap { table -> [PendingChange] in
            let layer = state.layer(table)
            let originals = originalRows(table, real: real)
            let edits = layer.updates.keys.sorted().compactMap { id -> PendingChange? in
                guard layer.creates.allSatisfy({ $0["id"] != .string(id) }),
                    let original = originals[id]
                else { return nil }
                return PendingChange(
                    table: table, rowID: id, name: name(of: original) ?? table.title,
                    kind: .edit, detail: describe(layer.updates[id] ?? [:], from: original))
            }
            let news = layer.creates.compactMap { row -> PendingChange? in
                guard case .string(let id)? = row["id"] else { return nil }
                return PendingChange(
                    table: table, rowID: id, name: name(of: row) ?? table.title, kind: .new,
                    detail: nil)
            }
            let removals = layer.deletes.map { id in
                PendingChange(
                    table: table, rowID: id, name: originals[id].flatMap(name(of:)) ?? table.title,
                    kind: .removed, detail: nil)
            }
            return edits + news + removals
        }
    }

    /// The rows a what-if amount edit is offered on, on the local day `today`: inflows with a stated
    /// amount, open manual budget lines (a line derived from a breakdown or gifts is
    /// read-only), and savings goals' targets, bar the lines and goals Up manages. Reads the
    /// sandboxed rows, so each amount is what the plan currently holds.
    static func editable(_ rows: SummaryRows, on today: String) -> [EditableAmount] {
        rows.inflows.compactMap { row in
            row.amountCents.map {
                EditableAmount(
                    table: .inflows, rowID: row.id, name: row.name, column: "amount_cents", cents: $0)
            }
        }
            + rows.budgetLines.filter {
                $0.breakdownId == nil && !$0.isGiftLine && !$0.isManagedInUp && $0.isOpen(on: today)
            }
                .map {
                EditableAmount(
                    table: .budgetLine, rowID: $0.id, name: $0.name, column: "amount_cents",
                    cents: $0.amountCents)
            }
            + rows.savingsGoals.filter { !$0.isManagedInUp }.map {
                EditableAmount(
                    table: .savingsGoal, rowID: $0.id, name: $0.name,
                    column: "target_amount_cents", cents: $0.targetAmountCents)
            }
    }

    /// What a failed save says: the fixed copy for a goal or budget item Up took over
    /// while the plan changed it, else the failure's own.
    static func saveFailure(_ error: NestError) -> String {
        switch error.refusal {
        case "savings_goal_managed":
            "This plan changes a goal that is managed in Up. Reset that change to save the rest."
        case "budget_line_managed":
            "This plan changes a budget item that is managed in Up. Reset that change to save the rest."
        case "savings_goal_funded_by_up":
            "This plan funds a Maybuy, which Up already funds with its own instalments. Reset that change to save the rest."
        default: error.userMessage
        }
    }

    /// Dollars typed by hand (`1,234.50`, `$20`) as integer cents; `nil` when
    /// the text is not a non-negative amount with at most two decimals, or is
    /// too large to hold as cents.
    static func parseCents(_ text: String) -> Int? {
        let cleaned = text.filter { $0 != "$" && $0 != "," && !$0.isWhitespace }
        let parts = cleaned.split(separator: ".", omittingEmptySubsequences: false)
        guard parts.count <= 2, parts.contains(where: { !$0.isEmpty }),
            parts.allSatisfy({ $0.allSatisfy { ("0"..."9").contains($0) } })
        else { return nil }
        let decimals = parts.count == 2 ? parts[1] : ""
        guard decimals.count <= 2 else { return nil }
        return Int(parts[0] + decimals + String(repeating: "0", count: 2 - decimals.count))
    }

    private static func originalRows(_ table: PlanningTable, real: SummaryRows) -> [String: JSONRow] {
        func index<T: NestRow>(_ rows: [T]) -> [String: JSONRow] where T.ID == String {
            Dictionary(
                uniqueKeysWithValues: rows.compactMap { row in
                    PlanningLayer.json(of: row).map { (row.id, $0) }
                })
        }
        switch table {
        case .inflows: return index(real.inflows)
        case .budgetLine: return index(real.budgetLines)
        case .savingsGoal: return index(real.savingsGoals)
        }
    }

    private static func name(of row: JSONRow) -> String? {
        if case .string(let name)? = row["name"] { name } else { nil }
    }

    private static func describe(_ patch: JSONRow, from original: JSONRow) -> String? {
        guard patch.count == 1, let (column, value) = patch.first else {
            return patch.isEmpty ? nil : "\(patch.count) fields changed"
        }
        return "\(label(column)) \(show(original[column], column)) → \(show(value, column))"
    }

    private static func label(_ column: String) -> String {
        if column == "retired_on" { return "Ends" }
        let words = column.replacingOccurrences(of: "_cents", with: "").split(separator: "_")
        return words.joined(separator: " ").capitalized
    }

    private static func show(_ value: JSONValue?, _ column: String) -> String {
        switch value {
        case .int(let cents)? where column.hasSuffix("_cents"): MoneyFormat.cents(cents)
        case .int(let number)?: String(number)
        case .double(let number)?: String(number)
        case .string(let day)? where column == "retired_on":
            BudgetPresentation.date(SpendDates.adding(-1, to: day))
        case .string(let text)?: text
        case .bool(let flag)?: flag ? "yes" : "no"
        default: "none"
        }
    }
}
