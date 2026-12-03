import Foundation

/// Every row the Household screen reads.
struct HouseholdRows: Codable, Sendable, Equatable {
    var households: [Household] = []
    var members: [Member] = []

    /// The households the signed-in user belongs to and their members, as the PWA reads them
    /// (RLS scopes the result).
    static var sources: [TableSource<HouseholdRows>] {
        [
            .table(Household.self) { $0.households = $1 },
            .table(Member.self) { $0.members = $1 },
        ]
    }

    /// The household shown: the first, as the PWA picks it.
    var household: Household? { households.first }

    /// Whether the signed-in member can leave: only a household with someone else in it.
    var canLeave: Bool { members.count > 1 }
}
