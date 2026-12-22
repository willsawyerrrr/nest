import Foundation
import Testing

@testable import Nest

/// A budget item priced in another currency: the form's conversion, what it
/// writes, and how the row reads.
@Suite struct BudgetForeignPriceTests {
    private let usd = ExchangeRate(currency: "USD", rateOn: "2026-12-15", unitsPerAud: 0.6485)

    @Test func aRateConvertsHundredthsOfAUnitToAustralianCents() {
        #expect(usd.audCents(27_50) == 42_41)
        let jpy = ExchangeRate(currency: "JPY", rateOn: "2026-12-15", unitsPerAud: 104.97)
        #expect(jpy.audCents(1_000_00) == 9_53)
    }

    @Test func aForeignAmountIsConvertedAndWrittenInItsCurrency() throws {
        var form = BudgetLineFormState(today: "2026-12-15", rates: [usd])
        form.name = "Supabase"
        form.frequency = .monthly
        form.amount = "27.50"
        #expect(form.amountCents == 27_50)
        #expect(form.conversionNote == nil)
        form.currency = "USD"
        #expect(form.amountCents == 42_41)
        #expect(form.conversionNote == "About $42.41, at the rate on 15 Dec 2026.")
        let input = try #require(form.input)
        #expect(input.foreignCurrency == "USD")
        #expect(input.foreignAmountCents == 27_50)
        #expect(input.amountCents == 42_41)
    }

    @Test func anAustralianAmountWritesNoForeignPrice() throws {
        var form = BudgetLineFormState(rates: [usd])
        form.name = "Rent"
        form.amount = "500"
        let input = try #require(form.input)
        #expect(input.foreignCurrency == nil && input.foreignAmountCents == nil)
    }

    @Test func theCurrenciesOfferAustralianDollarsFirst() {
        let form = BudgetLineFormState(rates: [usd])
        #expect(form.showsCurrencyPicker)
        #expect(form.currencyOptions.map(\.0) == [nil, "USD"])
        #expect(form.currencyOptions[1].1 == "USD · US Dollar")
        #expect(!BudgetLineFormState().showsCurrencyPicker)
    }

    @Test func anUpdateOfAForeignLineOmitsTheAmount() throws {
        var input = BudgetLineInput(
            lineGroup: .needs, name: "Supabase", amountCents: 42_41, frequency: .monthly,
            intervalCount: nil, goalId: nil, destinationAccountId: nil, allowanceMemberId: nil,
            managementUrl: nil, foreignCurrency: "USD", foreignAmountCents: 27_50)
        let foreign = try JSONSerialization.jsonObject(
            with: JSONEncoder().encode(input.updateValues)) as? [String: Any]
        #expect(foreign?["amount_cents"] == nil)
        #expect(foreign?["foreign_amount_cents"] as? Int == 27_50)
        input.foreignCurrency = nil
        input.foreignAmountCents = nil
        let aud = try JSONSerialization.jsonObject(
            with: JSONEncoder().encode(input.updateValues)) as? [String: Any]
        #expect(aud?["amount_cents"] as? Int == 42_41)
        #expect(aud?["foreign_currency"] is NSNull)
    }

    @Test func aForeignPriceFormatsInItsOwnCurrency() {
        #expect(MoneyFormat.foreign(27_50, currency: "USD") == "USD 27.50")
        #expect(MoneyFormat.foreign(1_000_00, currency: "JPY") == "JPY 1,000")
    }

    @Test func aForeignPriceFollowsTheCadenceAndRoute() {
        var row = BudgetLineRow(
            id: "l", name: "Claude", amountCents: 42_41, cadence: "Monthly", fortnightlyCents: 19_57,
            periodCents: 19_57,
            route: "Joint")
        row.foreignPrice = "USD 27.50"
        row.startsOn = "2026-12-20"
        #expect(row.subtitle == "Monthly · Joint · USD 27.50 · Starts 20 Dec 2026")
    }
}
