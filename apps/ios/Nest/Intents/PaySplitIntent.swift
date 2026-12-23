import AppIntents
import OpenTelemetryApi

/// One account's recommended pay split, as the intent's account
/// parameter and as a result other shortcuts can use. Resolved by id from the
/// live `pay-split` response through `PaySplitEntityQuery`.
struct PaySplitEntity: AppEntity {
    static let typeDisplayRepresentation = TypeDisplayRepresentation(name: "Account")
    static let defaultQuery = PaySplitEntityQuery()

    let id: String
    let listing: SpotlightListing

    @Property(title: "Account")
    var name: String

    @Property(title: "Fortnightly amount")
    var fortnightlyAmount: Double

    @Property(title: "Amount each pay cycle")
    var amount: Double

    @Property(title: "Pay cycle")
    var payCycle: String

    init(_ account: PaySplitAccount, cadence: PlanPeriod?) {
        let cycle = account.amount(on: cadence)
        id = account.accountId
        listing = SpotlightListing.paySplit(account, cadence: cadence)
        name = account.name
        fortnightlyAmount = Double(account.fortnightlyCents) / 100
        amount = Double(cycle.cents) / 100
        payCycle = cycle.cadence.title
    }

    var displayRepresentation: DisplayRepresentation {
        DisplayRepresentation(
            title: "\(name)",
            subtitle: "\(listing.summary)"
        )
    }
}

/// Offers and resolves the household's accounts that pay is split into, from the
/// live `pay-split` response. Signed out or unreachable, it offers none.
struct PaySplitEntityQuery: EntityQuery {
    private func splits() async -> [PaySplitEntity] {
        let load = await paySplitLoad(
            accessToken: { try await supabaseAuth.session.accessToken },
            service: .live
        )
        guard case .summary(let summary) = load else { return [] }
        return summary.splits.map { PaySplitEntity($0, cadence: summary.cadence) }
    }

    func entities(for identifiers: [String]) async throws -> [PaySplitEntity] {
        await splits().filter { identifiers.contains($0.id) }
    }

    func suggestedEntities() async throws -> [PaySplitEntity] {
        await splits()
    }
}

/// Speaks how much of the household's pay goes to one account, from
/// the `pay-split` edge function, and returns that account's split for use in
/// other shortcuts. Runs in-process and reads the Keychain session, so it works
/// with the app closed and never opens the app.
struct PaySplitIntent: AppIntent {
    static let title: LocalizedStringResource = "Check Pay Split"
    static let description = IntentDescription(
        "Ask how much of your pay goes to one account each pay cycle."
    )

    @Parameter(title: "Account", requestValueDialog: "Which account?")
    var account: PaySplitEntity

    static var parameterSummary: some ParameterSummary {
        Summary("Check the pay split for \(\.$account)")
    }

    func perform() async throws -> some IntentResult & ReturnsValue<PaySplitEntity?> & ProvidesDialog {
        Log.intents.info("Intent run", attributes: ["intent": .string("pay_split")])
        let outcome = await Telemetry.withSpan("intent.pay_split") { _ in
            await paySplitResponse(
                accountId: account.id,
                name: account.name,
                accessToken: { try await supabaseAuth.session.accessToken },
                service: .live
            )
        }
        return .result(
            value: outcome.split.map { PaySplitEntity($0, cadence: outcome.cadence) },
            dialog: IntentDialog(stringLiteral: outcome.sentence)
        )
    }
}
