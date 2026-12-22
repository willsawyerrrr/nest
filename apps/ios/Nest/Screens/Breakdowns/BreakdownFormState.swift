import Foundation

/// A breakdown's mutable columns: its rolled-up line's name and group.
struct BreakdownInput: Codable, Equatable, Sendable {
    var name: String
    var lineGroup: BudgetGroup

    enum CodingKeys: String, CodingKey {
        case name
        case lineGroup = "line_group"
    }

    /// The row a create writes: the columns plus the household and the `generic` kind.
    func insertValues(householdID: String) -> InsertValues {
        InsertValues(input: self, householdId: householdID)
    }

    struct InsertValues: Encodable, Sendable {
        let input: BreakdownInput
        let householdId: String

        func encode(to encoder: Encoder) throws {
            try input.encode(to: encoder)
            var c = encoder.container(keyedBy: ExtraKey.self)
            try c.encode(householdId, forKey: .householdId)
            try c.encode(BreakdownKind.generic, forKey: .kind)
        }

        private enum ExtraKey: String, CodingKey {
            case householdId = "household_id"
            case kind
        }
    }
}

/// The breakdown add form and settings editor's fields and rules, mirroring the
/// PWA's `NewBreakdownForm` and `BreakdownSettings`: a name and a group, a new
/// breakdown starting in Needs.
struct BreakdownFormState: Equatable, Sendable {
    var name: String
    var group: BudgetGroup
    /// The breakdown under edit, `nil` when adding.
    let initial: BreakdownInput?

    init(initial: Breakdown? = nil) {
        name = initial?.name ?? ""
        group = initial?.lineGroup ?? .needs
        self.initial = initial.map { BreakdownInput(name: $0.name, lineGroup: $0.lineGroup) }
    }

    private var trimmedName: String { name.trimmingCharacters(in: .whitespacesAndNewlines) }

    /// Whether the form differs from the breakdown under edit; always true when adding.
    var isDirty: Bool { initial != BreakdownInput(name: trimmedName, lineGroup: group) }

    /// A non-blank name, and for an edit, a change to save.
    var canSubmit: Bool { !trimmedName.isEmpty && isDirty }

    /// The columns the save writes, or `nil` while the draft cannot be saved.
    var input: BreakdownInput? {
        canSubmit ? BreakdownInput(name: trimmedName, lineGroup: group) : nil
    }
}

/// A breakdown item's form-supplied columns, every one stated so an edit clears
/// the interval a fixed cadence does not take.
struct BreakdownItemInput: Codable, Equatable, Sendable {
    var name: String
    var amountCents: Int
    var frequency: Frequency
    var intervalCount: Int?

    enum CodingKeys: String, CodingKey {
        case name
        case amountCents = "amount_cents"
        case frequency
        case intervalCount = "interval_count"
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(name, forKey: .name)
        try c.encode(amountCents, forKey: .amountCents)
        try c.encode(frequency, forKey: .frequency)
        try c.encode(intervalCount, forKey: .intervalCount)
    }

    /// The row a create writes: the columns plus the breakdown and its household.
    func insertValues(breakdownID: String, householdID: String) -> InsertValues {
        InsertValues(input: self, breakdownId: breakdownID, householdId: householdID)
    }

    struct InsertValues: Encodable, Sendable {
        let input: BreakdownItemInput
        let breakdownId: String
        let householdId: String

        func encode(to encoder: Encoder) throws {
            try input.encode(to: encoder)
            var c = encoder.container(keyedBy: ExtraKey.self)
            try c.encode(breakdownId, forKey: .breakdownId)
            try c.encode(householdId, forKey: .householdId)
        }

        private enum ExtraKey: String, CodingKey {
            case breakdownId = "breakdown_id"
            case householdId = "household_id"
        }
    }
}

/// The breakdown item add/edit form's fields and rules, mirroring the PWA's
/// `BreakdownItemForm`: a new item is fortnightly, an every-N cadence needs a
/// whole interval of at least 1, and the amount is a number of at least zero.
/// Text fields hold what was typed, as the PWA's inputs do.
struct BreakdownItemFormState: Equatable, Sendable {
    var name: String
    var frequency: Frequency
    var interval: String
    var amount: String
    let isEditing: Bool

    init(initial: BreakdownItem? = nil) {
        name = initial?.name ?? ""
        frequency = initial?.frequency ?? .fortnightly
        interval = initial?.intervalCount.map(String.init) ?? ""
        amount = InflowFormState.dollars(initial?.amountCents)
        isEditing = initial != nil
    }

    private var trimmedName: String { name.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var cents: Int? { InflowFormState.cents(amount).flatMap { $0 >= 0 ? $0 : nil } }

    var canSubmit: Bool {
        !trimmedName.isEmpty && cents != nil
            && (!frequency.isEveryN || InflowFormState.isIntervalValid(interval))
    }

    /// The columns the save writes, or `nil` while the draft cannot be saved.
    var input: BreakdownItemInput? {
        guard canSubmit, let cents else { return nil }
        return BreakdownItemInput(
            name: trimmedName, amountCents: cents, frequency: frequency,
            intervalCount: frequency.isEveryN ? Int(Double(interval) ?? 0) : nil)
    }
}

/// The Breakdowns screens' fixed copy, as the PWA words it.
enum BreakdownCopy {
    static let createFailed = "Could not create this breakdown. Please try again."
    static let saveFailed = "Could not save this breakdown. Please try again."
    static let itemSaveFailed = "Could not save this item. Please try again."
    static let deleteFailed = "Could not delete. Please try again."
    static let groupDescription = "The budget group the rolled-up item belongs to."
    static let frequencyDescription = "Enter it however you pay it. Nest works out the other periods."
    static let deleteBreakdownDescription =
        "This removes its items and the budget item they roll up into. This cannot be undone."
}
