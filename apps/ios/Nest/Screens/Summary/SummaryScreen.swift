import Charts
import SwiftUI

/// The native Summary route: the prompt to review new Up transactions, the setup
/// checklist, the reconciliation ledger, allocation donut, allowance progress, cash-flow
/// Sankey and one-off money, computed by the shared engine.
struct SummaryScreen: View {
    @State private var model: SummaryViewModel
    private let planning = PlanningStore.shared
    private let reviews = TransactionReviewRevision.shared

    init(model: SummaryViewModel = SummaryViewModel()) {
        _model = State(initialValue: model)
    }

    var body: some View {
        ScreenStateView(state: model.state, retry: { Task { await model.retry() } }) { content in
            SummaryContentView(
                content: content, basis: $model.basis, toReview: model.toReview,
                getStarted: model.getStarted)
        }
        .task(id: planning.revision) { await model.load() }
        .onChange(of: reviews.value) { Task { await model.loadReviewCount() } }
    }
}

struct SummaryContentView: View {
    let content: SummaryContent
    @Binding var basis: IncomeBasis
    /// How many transactions await the member's review; nil hides the prompt.
    var toReview: Int?
    /// The setup checklist; nil hides it.
    var getStarted: GetStarted?

    private let periods = ViewPeriodStore.shared

    private var period: PlanPeriod { periods.period }
    private var presentation: SummaryPresentation { .init(summary: content.summary, period: period) }

    var body: some View {
        NestPageSection(title: "Summary") {
            if let toReview { TransactionReviewCard(count: toReview) }
            if let getStarted { GetStartedCard(progress: getStarted) }
            PlanningBanner()
            if presentation.hasData {
                PeriodSwitch()
                AllocationCard(presentation: presentation, basis: $basis)
                AllowanceCard(summary: content.summary, members: content.members, period: period)
                if let graphs = content.cashFlow[period] {
                    CashFlowSankeyCard(graphs: graphs, basis: basis, period: period)
                }
                LedgerCard(
                    presentation: presentation, baseline: content.baseline.map {
                        SummaryPresentation(summary: $0, period: period)
                    },
                    basis: basis)
                if content.summary.oneOffCents != 0 {
                    Text(
                        "\(MoneyFormat.cents(Int(content.summary.oneOffCents))) of one-off money lands this financial year — severance, a bonus, a gift. It is left out of every figure above, because money that arrives once has no \(period.adjective) share to plan against."
                    )
                    .font(NestFont.caption)
                    .foregroundStyle(NestColor.dimmedText)
                    .accessibilityIdentifier("one-off-note")
                }
            } else if getStarted == nil {
                NestEmptyState(
                    text:
                        "Nothing to reconcile yet. Add inflows and budget items to see how your money is allocated."
                )
            }
        }
    }
}

/// The prompt to review new Up transactions, linking to the review screen.
/// Renders nothing when there are none.
struct TransactionReviewCard: View {
    let count: Int

    var body: some View {
        if count > 0 {
            NestCard(padding: NestSpacing.sm) {
                HStack(spacing: NestSpacing.sm) {
                    VStack(alignment: .leading, spacing: 0) {
                        Text("\(count) to review").font(NestFont.body.weight(.semibold))
                            .foregroundStyle(NestColor.text)
                        Text(SummaryPresentation.reviewDetail(count)).font(NestFont.small)
                            .foregroundStyle(NestColor.dimmedText)
                    }
                    Spacer(minLength: NestSpacing.xs)
                    NavigationLink(value: Route.transactionReview) {
                        Text("Review").font(NestFont.small.weight(.semibold))
                            .foregroundStyle(NestColor.brand)
                            .padding(.horizontal, NestSpacing.sm)
                            .frame(minHeight: 26)
                            .background(
                                NestColor.brand.opacity(0.16),
                                in: RoundedRectangle(cornerRadius: NestRadius.md, style: .continuous))
                    }
                    .buttonStyle(.plain)
                }
            }
            .accessibilityIdentifier("transaction-review-card")
        }
    }
}

private struct AllocationCard: View {
    let presentation: SummaryPresentation
    @Binding var basis: IncomeBasis

    var body: some View {
        let segments = presentation.segments(basis)
        let summary = presentation.summary
        let period = presentation.period
        if !segments.isEmpty {
            NestCard(padding: NestSpacing.md) {
                VStack(spacing: NestSpacing.md) {
                    HStack {
                        Text("\(presentation.period.title) allocation").font(NestFont.heading)
                            .foregroundStyle(NestColor.text)
                        Spacer()
                        Picker("Income basis", selection: $basis) {
                            ForEach(IncomeBasis.allCases) { Text($0.title).tag($0) }
                        }
                        .pickerStyle(.segmented)
                        .labelsHidden()
                        .frame(maxWidth: 200)
                    }
                    Chart(segments) { segment in
                        SectorMark(
                            angle: .value("Amount", Double(segment.cents)),
                            innerRadius: .ratio(0.62), angularInset: 1
                        )
                        .foregroundStyle(segment.color.color)
                    }
                    .chartLegend(.hidden)
                    .frame(width: 180, height: 180)
                    .overlay {
                        VStack(spacing: 0) {
                            MoneyText(cents: Int(summary.afterSaving.cents(in: period)))
                                .font(NestFont.heading)
                            Text("buffer").font(NestFont.caption)
                                .foregroundStyle(NestColor.dimmedText)
                        }
                    }
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel(
                        "\(period.title) allocation, \(MoneyFormat.cents(Int(summary.afterSaving.cents(in: period)))) buffer")

                    LazyVGrid(columns: Array(repeating: GridItem(.flexible()), count: 3), spacing: NestSpacing.xs) {
                        if basis == .gross {
                            tile("Gross", presentation.gross.cents(in: period))
                            tile("Tax", summary.tax.cents(in: period))
                            tile("Salary sacrifice", summary.salarySacrifice.cents(in: period))
                        }
                        tile("Income", summary.available.cents(in: period))
                        tile("Outgoing", summary.outgoings.cents(in: period))
                        tile("Remaining", summary.afterSaving.cents(in: period), signed: true)
                    }

                    VStack(spacing: NestSpacing.xxs) {
                        ForEach(segments) { segment in
                            HStack(spacing: NestSpacing.xs) {
                                Circle().fill(segment.color.color).frame(width: 12, height: 12)
                                Text(segment.name).font(NestFont.small)
                                    .foregroundStyle(NestColor.text)
                                Spacer()
                                Text(SummaryPresentation.percent(segment.portion))
                                    .font(NestFont.small).monospacedDigit()
                                    .foregroundStyle(NestColor.dimmedText)
                            }
                        }
                    }
                }
            }
        }
    }

    private func tile(_ label: String, _ cents: Int64, signed: Bool = false) -> some View {
        VStack(spacing: 0) {
            Text(label).font(NestFont.caption).foregroundStyle(NestColor.dimmedText)
            MoneyText(cents: Int(cents), colouring: signed).font(NestFont.small.weight(.bold))
        }
    }
}

private struct AllowanceCard: View {
    let summary: BudgetSummary
    let members: [Member]
    let period: PlanPeriod

    var body: some View {
        if !summary.allowances.isEmpty {
            NestCard(padding: NestSpacing.md) {
                VStack(alignment: .leading, spacing: NestSpacing.sm) {
                    Text("Allowances").font(NestFont.heading).foregroundStyle(NestColor.text)
                    ForEach(summary.allowances, id: \.memberId) { allowance in
                        let name = members.first { $0.id == allowance.memberId }?.name ?? "Member"
                        let total = Double(allowance.allowance.cents(in: period))
                        let drawn = Double(allowance.drawn.cents(in: period))
                        VStack(alignment: .leading, spacing: NestSpacing.xxs) {
                            HStack {
                                Text("\(name)’s allowance").font(NestFont.body)
                                    .foregroundStyle(NestColor.text)
                                Spacer()
                                MoneyText(cents: Int(allowance.remaining.cents(in: period)))
                                    .font(NestFont.body)
                            }
                            ProgressView(value: total > 0 ? min(drawn / total, 1) : 0)
                                .tint(allowance.remaining.cents(in: period) < 0 ? NestColor.negative : NestColor.brand)
                            Text(
                                "\(MoneyFormat.per(period, Int(allowance.drawn.cents(in: period)))) drawn of \(MoneyFormat.per(period, Int(allowance.allowance.cents(in: period))))"
                            )
                            .font(NestFont.caption).foregroundStyle(NestColor.dimmedText)
                        }
                    }
                }
            }
        }
    }
}

private struct LedgerCard: View {
    let presentation: SummaryPresentation
    /// The real rows' presentation while planning mode is on.
    let baseline: SummaryPresentation?
    let basis: IncomeBasis

    private func baselineCents(_ row: LedgerRow) -> Int? {
        baseline?.ledger(basis).first { $0.id == row.id }.map {
            Int($0.amounts.cents(in: presentation.period))
        }
    }

    var body: some View {
        NestCard(padding: NestSpacing.xs) {
            VStack(spacing: 2) {
                ForEach(presentation.ledger(basis)) { row in
                    HStack(spacing: NestSpacing.sm) {
                        Text(row.label)
                            .font(NestFont.small.weight(row.running ? .bold : .regular))
                            .foregroundStyle(NestColor.text)
                        Spacer(minLength: NestSpacing.sm)
                        ComparedAmount(
                            baselineCents: baselineCents(row),
                            proposedCents: Int(row.amounts.cents(in: presentation.period)),
                            colouring: row.signed
                        )
                        .font(NestFont.small.weight(.bold))
                        Text(
                            SummaryPresentation.percent(
                                presentation.portion(of: row.amounts.fortnightlyCents, basis: basis))
                        )
                        .font(.system(size: 12, weight: .bold)).monospacedDigit()
                        .foregroundStyle(NestColor.dimmedText)
                        .lineLimit(1)
                        .frame(minWidth: 48, alignment: .trailing)
                    }
                    .padding(NestSpacing.xs)
                    .background(
                        row.running ? NestColor.brand.opacity(0.15) : .clear,
                        in: RoundedRectangle(cornerRadius: NestRadius.sm, style: .continuous))
                    .accessibilityElement(children: .combine)
                }
            }
        }
    }
}

#Preview("Summary") {
    @Previewable @State var basis = IncomeBasis.takeHome
    func amounts(_ fortnightly: Int64) -> BudgetSummary.Amounts {
        .init(
            weeklyCents: fortnightly / 2, fortnightlyCents: fortnightly,
            monthlyCents: fortnightly * 26 / 12, annualCents: fortnightly * 26)
    }
    func group(_ fortnightly: Int64) -> BudgetSummary.Group {
        .init(
            weeklyCents: fortnightly / 2, fortnightlyCents: fortnightly,
            monthlyCents: fortnightly * 26 / 12, annualCents: fortnightly * 26, portion: 0)
    }
    let summary = BudgetSummary(
        oneOffCents: 0,
        available: amounts(310_000),
        groups: .init(
            needs: group(120_000), wants: group(40_000), discretionary: group(30_000),
            temporary: group(0), savings: group(60_000), investments: group(20_000)),
        allowances: [],
        outgoings: amounts(190_000), savingsBlock: amounts(80_000),
        afterOutgoing: amounts(120_000), afterSaving: amounts(40_000),
        tax: amounts(90_000), salarySacrifice: amounts(15_000))
    return SummaryContentView(
        content: SummaryContent(summary: summary, members: []), basis: $basis, toReview: 3
    )
    .background(NestColor.background)
}
