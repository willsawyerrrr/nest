import SwiftUI

/// One portion of a split purchase: where it counts and how much of the whole it is.
struct GiftSplitPortion: Equatable, Sendable, Identifiable {
    enum Destination: Hashable, Sendable { case gift, adHoc, unassigned }

    let id: String
    /// The purchase this portion already is; nil for a new one.
    var purchaseID: String?
    var destination: Destination
    var recipientID: String?
    var budgetID: String?
    /// The ad hoc recipient tag.
    var tag: String?
    var amount: String
    var description: String

    init(
        id: String = UUID().uuidString, purchaseID: String? = nil,
        destination: Destination = .gift, recipientID: String? = nil, budgetID: String? = nil,
        tag: String? = nil, amountCents: Int? = nil, description: String = ""
    ) {
        self.id = id
        self.purchaseID = purchaseID
        self.destination = destination
        self.recipientID = recipientID
        self.budgetID = budgetID
        self.tag = tag
        amount = GiftMoneyInput.text(cents: amountCents)
        self.description = description
    }

    /// The portion an existing purchase is, its recipient read off its budget.
    init(purchase: GiftPurchase, budgets: [GiftBudget]) {
        self.init(
            id: purchase.id, purchaseID: purchase.id,
            destination: purchase.giftBudgetId != nil
                ? .gift : purchase.giftDiscretionaryBudgetId != nil ? .adHoc : .unassigned,
            recipientID: budgets.first { $0.id == purchase.giftBudgetId }?.recipientId,
            budgetID: purchase.giftBudgetId, tag: purchase.recipientId,
            amountCents: purchase.amountCents, description: purchase.description)
    }
}

/// A split being edited: portions that must add up to `totalCents`. A lone
/// portion is the whole amount, whatever its field says.
struct GiftSplitDraft: Equatable, Sendable {
    let totalCents: Int
    var portions: [GiftSplitPortion]
    let discretionaryID: String?

    /// Each portion's cents, nil where its field is not a number.
    var amounts: [Int?] {
        portions.count == 1 ? [totalCents] : portions.map { GiftMoneyInput.cents($0.amount) }
    }

    var leftCents: Int { totalCents - amounts.reduce(0) { $0 + ($1 ?? 0) } }

    var canSubmit: Bool {
        !portions.isEmpty && leftCents == 0 && amounts.allSatisfy { $0 != nil }
            && portions.allSatisfy { portion in
                switch portion.destination {
                case .gift: portion.budgetID != nil
                case .adHoc: discretionaryID != nil
                case .unassigned: true
                }
            }
    }

    /// The destination columns of a portion, every one stated so a multi-row
    /// insert's rows share their keys.
    private func destination(_ portion: GiftSplitPortion) -> GiftValues {
        let budget = portion.destination == .gift ? portion.budgetID : nil
        let buffer = portion.destination == .adHoc ? discretionaryID : nil
        let tag = portion.destination == .adHoc ? portion.tag : nil
        return GiftValues(fields: [
            "gift_budget_id": budget.map { .text($0) } ?? .null,
            "gift_discretionary_budget_id": buffer.map { .text($0) } ?? .null,
            "recipient_id": tag.map { .text($0) } ?? .null,
        ])
    }

    /// The purchases linking a card transaction as this split, one per portion.
    func linkValues(transactionID: String, purchasedOn: String) -> [GiftValues] {
        zip(portions, amounts).map { portion, cents in
            GiftValues.details(
                amountCents: cents ?? 0, description: portion.description, purchasedOn: purchasedOn
            )
            .merging(destination(portion))
            .with("transaction_id", .text(transactionID))
        }
    }

    /// The `p_portions` argument of `split_gift_purchase`.
    var rpcPortions: [GiftValues] {
        zip(portions, amounts).map { portion, cents in
            var values = destination(portion)
                .with("amount_cents", .cents(cents ?? 0))
                .with("description", .text(portion.description.trimmingCharacters(in: .whitespaces)))
            if let id = portion.purchaseID { values = values.with("id", .text(id)) }
            return values
        }
    }
}

extension GiftValues {
    func merging(_ other: GiftValues) -> Self {
        Self(fields: fields.merging(other.fields) { _, new in new })
    }
}

/// Divides a whole amount into portions, each counting against a gift, the ad
/// hoc buffer, or nothing yet. Persistence is the caller's.
struct GiftSplitForm: View {
    let choices: [GiftLinkRecipient]
    let tagChoices: [GiftLinkOption]
    let submitLabel: String
    let caption: String?
    let onSubmit: (GiftSplitDraft) async -> Bool
    let onCancel: () -> Void

    @State private var draft: GiftSplitDraft
    @State private var failed = false
    @State private var submitting = false

    init(
        draft: GiftSplitDraft, choices: [GiftLinkRecipient], tagChoices: [GiftLinkOption],
        submitLabel: String, caption: String? = nil,
        onSubmit: @escaping (GiftSplitDraft) async -> Bool, onCancel: @escaping () -> Void
    ) {
        _draft = State(initialValue: draft)
        self.choices = choices
        self.tagChoices = tagChoices
        self.submitLabel = submitLabel
        self.caption = caption
        self.onSubmit = onSubmit
        self.onCancel = onCancel
    }

    private var destinations: [(GiftSplitPortion.Destination, String)] {
        [(.gift, "A gift"), (.adHoc, "Ad hoc"), (.unassigned, "Unassigned")]
    }

    var body: some View {
        GiftFormShell(
            submitLabel: submitLabel,
            error: failed ? "Could not save this purchase. Please try again." : nil,
            canSubmit: draft.canSubmit, isSubmitting: submitting,
            onSubmit: submit, onCancel: onCancel
        ) {
            ForEach($draft.portions) { $portion in
                portionFields($portion)
                if portion.id != draft.portions.last?.id { Divider() }
            }
            HStack {
                Button("Add portion") {
                    let first = draft.portions.count == 1 ? draft.portions[0] : nil
                    if let first, GiftMoneyInput.cents(first.amount) != draft.totalCents {
                        draft.portions[0].amount = GiftMoneyInput.text(cents: draft.totalCents)
                    }
                    draft.portions.append(
                        GiftSplitPortion(
                            destination: .unassigned, amountCents: max(0, draft.leftCents),
                            description: first?.description ?? draft.portions.last?.description ?? ""))
                }
                .buttonStyle(GiftButtonStyle(variant: .light, small: true))
                Spacer()
                if draft.portions.count > 1 {
                    Text(
                        draft.leftCents < 0
                            ? "Over by \(MoneyFormat.cents(-draft.leftCents))"
                            : "Left to split \(MoneyFormat.cents(draft.leftCents))"
                    )
                    .font(.system(size: 14, weight: .semibold)).monospacedDigit()
                    .foregroundStyle(draft.leftCents == 0 ? NestColor.dimmedText : NestColor.negative)
                }
            }
            GiftCaption(
                text: caption.map { "\($0) Portions add up to \(MoneyFormat.cents(draft.totalCents))." }
                    ?? "Portions add up to \(MoneyFormat.cents(draft.totalCents)).")
        }
    }

    @ViewBuilder private func portionFields(_ portion: Binding<GiftSplitPortion>) -> some View {
        VStack(alignment: .leading, spacing: NestSpacing.xs) {
            HStack {
                GiftSegmented(
                    options: destinations, selection: portion.destination, label: "Counts against")
                if draft.portions.count > 1 {
                    GiftIconButton(systemImage: "minus.circle", label: "Remove portion", tone: NestColor.negative) {
                        draft.portions.removeAll { $0.id == portion.wrappedValue.id }
                    }
                }
            }
            switch portion.wrappedValue.destination {
            case .gift:
                GiftBudgetPicker(
                    choices: choices, recipientID: portion.recipientID, budgetID: portion.budgetID)
                if choices.isEmpty {
                    GiftCaption(text: "No gift budgets yet — add one to count a portion against a gift.")
                }
            case .adHoc:
                if draft.discretionaryID == nil {
                    GiftCaption(text: "Set the ad hoc gifts budget before counting a portion against it.")
                } else {
                    GiftSelect(
                        label: "Recipient",
                        description: "Optional. Record-keeping only — this doesn't budget for them.",
                        placeholder: "Untagged", options: tagChoices, selection: portion.tag)
                }
            case .unassigned:
                EmptyView()
            }
            NestField(label: "Description", text: portion.description)
            if draft.portions.count > 1 {
                GiftAmountField(label: "Amount", text: portion.amount)
            }
        }
    }

    private func submit() {
        guard draft.canSubmit else { return }
        Task {
            submitting = true
            failed = !(await onSubmit(draft))
            submitting = false
        }
    }
}
