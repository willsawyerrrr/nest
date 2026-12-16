import Foundation

/// Every row the Breakdowns screens read.
struct BreakdownsRows: Codable, Sendable, Equatable {
    var breakdowns: [Breakdown] = []
    var items: [BreakdownItem] = []
    /// The household's members, whose household a new breakdown joins.
    var members: [Member] = []

    /// The tables, breakdowns and items each ordered by name as the PWA reads them.
    static var sources: [TableSource<BreakdownsRows>] {
        [
            .table(Breakdown.self, order: [Order(column: "name")]) { $0.breakdowns = $1 },
            .table(BreakdownItem.self, order: [Order(column: "name")]) { $0.items = $1 },
            .table(Member.self) { $0.members = $1 },
        ]
    }

    /// The engine input: the breakdowns' ids and every item, in the shape
    /// `summariseBreakdowns` reads.
    var input: BreakdownsInput {
        BreakdownsInput(breakdownIds: breakdowns.map(\.id), items: items)
    }

    init(breakdowns: [Breakdown] = [], items: [BreakdownItem] = [], members: [Member] = []) {
        self.breakdowns = breakdowns
        self.items = items
        self.members = members
    }

    /// Decodes the rows, `members` optional so the parity fixtures need not carry it.
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        breakdowns = try c.decode([Breakdown].self, forKey: .breakdowns)
        items = try c.decode([BreakdownItem].self, forKey: .items)
        members = try c.decodeIfPresent([Member].self, forKey: .members) ?? []
    }
}

/// The engine's `BreakdownsInput`. Items encode with their column names.
struct BreakdownsInput: Encodable, Sendable {
    let breakdownIds: [String]
    let items: [BreakdownItem]
}
