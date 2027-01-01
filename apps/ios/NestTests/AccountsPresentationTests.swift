import Foundation
import Testing

@testable import Nest

struct AccountsPresentationTests {
    private func account(
        _ id: String, _ name: String, _ type: String, cents: Int, owner: String? = nil,
        source: String = "up", deleted: Bool = false, excluded: Bool = false,
        bankName: String? = nil, institution: String? = nil
    ) -> String {
        """
        {"id":"\(id)","household_id":"h","name":"\(name)","type":"\(type)","source":"\(source)",\
        "balance_cents":\(cents),"owner_member_id":\(owner.map { "\"\($0)\"" } ?? "null"),\
        "exclude_from_net_worth":\(excluded),"deleted_from_source_at":\(deleted ? "\"2026-10-01\"" : "null"),\
        "source_name":\(bankName.map { "\"\($0)\"" } ?? "null"),"institution_name":\(institution.map { "\"\($0)\"" } ?? "null"),\
        "external_id":null,"currency":"AUD","created_at":"","updated_at":""}
        """
    }

    private func rows(_ accounts: [String]) throws -> AccountsRows {
        let members = """
            [{"id":"m1","household_id":"h","user_id":"u","name":"Alex","email":null,\
            "date_of_birth":null,"up_connected_at":null,"up_sync_failed_at":null,\
            "created_at":"","updated_at":""}]
            """
        let decoder = JSONDecoder()
        return AccountsRows(
            accounts: try decoder.decode(
                [AccountWithBalance].self, from: Data("[\(accounts.joined(separator: ","))]".utf8)),
            members: try decoder.decode([Member].self, from: Data(members.utf8)))
    }

    @Test func labelsEveryType() {
        #expect(
            AccountType.displayOrder.map(\.label)
                == ["Spending", "Savings", "Offset", "Credit", "Home loan", "Other"])
    }

    @Test func groupsByTypeInDisplayOrderWithTotals() throws {
        let presentation = AccountsPresentation(
            rows: try rows([
                account("l", "Home loan", "home_loan", cents: -400_000_00, source: "openfeed"),
                account("b", "Bills", "savings", cents: 2_000_00),
                account("a", "Holiday", "savings", cents: 500_00, excluded: true),
                account("s", "💳 Alex's Spending", "transaction", cents: 120_00, owner: "m1"),
            ]))
        #expect(presentation.groups.map(\.label) == ["Spending", "Savings", "Home loan"])
        #expect(presentation.groups.map { $0.rows.map(\.id) } == [["s"], ["b", "a"], ["l"]])
        #expect(presentation.groups.map(\.totalCents) == [120_00, 2_500_00, -400_000_00])
    }

    @Test func describesEachAccount() throws {
        let presentation = AccountsPresentation(
            rows: try rows([
                account("s", "💳 Alex's Spending", "transaction", cents: 120_00, owner: "m1"),
                account(
                    "o", "Old", "other", cents: 0, owner: "gone", source: "manual", deleted: true,
                    excluded: true),
                account("j", "Joint", "savings", cents: 0),
                account(
                    "c", "Offset", "offset", cents: 0, source: "openfeed", institution: "CommBank"),
                account("n", "New", "savings", cents: 0, source: "openfeed"),
            ]))
        let byID = Dictionary(
            uniqueKeysWithValues: presentation.groups.flatMap(\.rows).map { ($0.id, $0) })
        #expect(byID["s"]?.label == "Alex's Spending")
        #expect(byID["s"]?.emoji == "💳")
        #expect(byID["s"]?.owner == "Alex")
        #expect(byID["s"]?.source == "Up")
        #expect(byID["j"]?.owner == "Joint")
        #expect(byID["c"]?.source == "CommBank")
        #expect(byID["n"]?.source == "Bank")
        #expect(byID["o"]?.owner == "Unknown")
        #expect(byID["o"]?.source == "Manual")
        #expect(byID["o"]?.isDeleted == true && byID["o"]?.isExcluded == true)
        #expect(byID["s"]?.isDeleted == false && byID["s"]?.isExcluded == false)
    }

    @Test func onlyTheMembersOwnOpenfeedAccountsCanBeRenamed() throws {
        let rows = try rows([
            account(
                "own", "Bills", "offset", cents: 0, owner: "m1", source: "openfeed",
                bankName: "CommBank Everyday Offset"),
            account(
                "theirs", "Theirs", "transaction", cents: 0, owner: "m2", source: "openfeed",
                bankName: "ANZ Plus"),
            account(
                "joint", "Joint", "savings", cents: 0, source: "openfeed", bankName: "ANZ Save"),
            account("unnamed", "ANZ", "savings", cents: 0, owner: "m1", source: "openfeed"),
            account("up", "Saver", "savings", cents: 0, owner: "m1"),
        ])
        let renamable = { (userID: String?) in
            AccountsPresentation(rows: rows, userID: userID).groups.flatMap(\.rows)
                .filter { $0.rename != nil }
        }
        #expect(renamable("u").map(\.id) == ["own"])
        #expect(
            renamable("u").first?.rename
                == AccountNaming(current: "Bills", bankName: "CommBank Everyday Offset"))
        #expect(renamable("someone else").isEmpty)
        #expect(renamable(nil).isEmpty)
    }

    @Test func anEntryIsTrimmedAndBlankRestoresTheBanksName() {
        let rename = AccountNaming(current: "Bills", bankName: "ANZ Plus")
        #expect(rename.name(from: "  Holiday fund \n") == "Holiday fund")
        #expect(rename.name(from: "") == "ANZ Plus")
        #expect(rename.name(from: "   ") == "ANZ Plus")
    }

    @Test func anEntryIsLimitedWithoutSplittingAnEmoji() {
        let long = String(repeating: "a", count: 70)
        let rename = AccountNaming(current: "Bills", bankName: long)
        #expect(rename.name(from: String(repeating: "b", count: 61)).count == 60)
        #expect(rename.name(from: long) == long)
        let fiftyNine = String(repeating: "a", count: 59)
        #expect(AccountNaming.limited(fiftyNine + "👩‍👧") == fiftyNine)
        #expect(AccountNaming.limited(fiftyNine + "b") == fiftyNine + "b")
    }

    @Test func noAccountsIsNoGroups() throws {
        #expect(AccountsPresentation(rows: try rows([])).groups.isEmpty)
    }
}
