import SwiftUI

/// A target's spend rules in a sheet: each rule's conditions in the order they
/// are tried, with move up and down, edit and stop, Add rule, and Rule order
/// for the household's whole order. A rule's form previews the recent spend it
/// matches, names the rules ahead that take some of it, and, backdated, what it
/// would move.
struct SpendRulesSheet: View {
    let title: String
    @State private var model: SpendRulesViewModel
    @Environment(\.dismiss) private var dismiss

    init(target: SpendTarget, title: String, data: NestData = .live) {
        self.title = title
        _model = State(initialValue: SpendRulesViewModel(target: target, data: data))
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text(title).font(NestFont.title).foregroundStyle(NestColor.text).lineLimit(1)
                Spacer()
                Button("Done") { dismiss() }
                    .font(.system(size: 15, weight: .semibold))
                    .foregroundStyle(NestColor.navActiveText)
                    .buttonStyle(.plain)
            }
            .padding(NestSpacing.lg)
            ScreenStateView(state: model.state, retry: { Task { await model.retry() } }) { content in
                SpendRulesList(model: model, content: content)
            }
        }
        .background(NestColor.background)
        .task { await model.load() }
        #if os(iOS)
            .presentationDetents([.large])
        #endif
        #if os(macOS)
            .frame(minWidth: 480, minHeight: 560)
        #endif
    }
}

private enum RuleEditing: Equatable {
    case add
    case edit(String)
    case retire(String)
}

private struct SpendRulesList: View {
    let model: SpendRulesViewModel
    let content: SpendRulesContent

    @State private var editing: RuleEditing?
    @State private var showingOrder = false

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: NestSpacing.sm) {
                Text(
                    "Spend meeting every condition of a rule counts toward \(content.targets.name(content.target)). The household’s rules are tried in order and the first match wins; a choice made on a transaction beats every rule."
                )
                .font(NestFont.small).foregroundStyle(NestColor.dimmedText)
                SpendRuleOrderButton { showingOrder = true }
                if let itemRule = content.itemRule {
                    ItemRuleView(row: itemRule)
                    Text(SpendRuleCopy.householdRulesTitle).font(.system(size: 14, weight: .medium))
                        .foregroundStyle(NestColor.text)
                }
                if let failure = model.moveFailure { FormError(message: failure) }
                let rules = content.rules
                if rules.isEmpty && editing != .add {
                    NestEmptyState(text: "No rules yet.")
                }
                ForEach(Array(rules.enumerated()), id: \.element.id) { index, row in
                    switch editing {
                    case .edit(row.id):
                        SpendRuleFormView(
                            model: model, content: content, rule: row.rule,
                            onDone: { editing = nil })
                    case .retire(row.id):
                        SpendRuleRetireView(
                            model: model, content: content, row: row, onDone: { editing = nil })
                    default:
                        SpendRuleRowView(
                            conditions: row.conditions, since: row.since, isFirst: index == 0,
                            isLast: index == rules.count - 1,
                            onMove: { step in Task { await model.move(id: row.id, by: step) } },
                            onEdit: { editing = .edit(row.id) },
                            onRetire: { editing = .retire(row.id) })
                    }
                }
                if editing == .add {
                    SpendRuleFormView(model: model, content: content, rule: nil, onDone: { editing = nil })
                } else {
                    InflowAddButton(label: "Add rule") { editing = .add }
                        .accessibilityIdentifier("add-spend-rule")
                }
            }
            .padding(.horizontal, NestSpacing.lg)
            .padding(.bottom, NestSpacing.lg)
        }
        .sheet(isPresented: $showingOrder, onDismiss: { Task { await model.load() } }) {
            SpendRuleOrderSheet()
        }
    }
}

/// The item's implicit rule, read-only, above the household's rules.
private struct ItemRuleView: View {
    let row: ItemRuleRow

    var body: some View {
        VStack(alignment: .leading, spacing: NestSpacing.xs) {
            Text(SpendRuleCopy.itemRuleTitle).font(.system(size: 14, weight: .medium))
                .foregroundStyle(NestColor.text)
            VStack(alignment: .leading, spacing: 2) {
                ForEach(row.conditions, id: \.self) { condition in
                    Text(condition).font(NestFont.small).foregroundStyle(NestColor.text)
                }
                if let lifespan = row.lifespan {
                    Text(lifespan).font(NestFont.caption).foregroundStyle(NestColor.dimmedText)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(NestSpacing.xs)
            .background(
                NestColor.surfaceRaised,
                in: RoundedRectangle(cornerRadius: NestRadius.sm, style: .continuous))
            .accessibilityElement(children: .combine)
            Text(SpendRuleCopy.itemRuleFooter).font(NestFont.caption).foregroundStyle(NestColor.dimmedText)
        }
        .padding(.bottom, NestSpacing.sm)
        .accessibilityIdentifier("item-spend-rule")
    }
}

/// A rule in a list: its target as `title` where the list spans targets, its
/// conditions, move up and down, and edit and stop where offered.
struct SpendRuleRowView: View {
    var title: String?
    let conditions: [String]
    var since: String?
    let isFirst: Bool
    let isLast: Bool
    let onMove: (Int) -> Void
    var onEdit: (() -> Void)?
    var onRetire: (() -> Void)?

    var body: some View {
        HStack(alignment: .top, spacing: NestSpacing.xs) {
            VStack(alignment: .leading, spacing: 2) {
                if let title {
                    Text(title).font(.system(size: 14, weight: .semibold)).foregroundStyle(NestColor.text)
                        .lineLimit(1)
                }
                ForEach(conditions, id: \.self) { condition in
                    Text(condition).font(NestFont.small).foregroundStyle(NestColor.text)
                }
                if let since {
                    Text(since).font(NestFont.caption).foregroundStyle(NestColor.dimmedText)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .combine)
            icon("chevron.up", label: "Move rule up", disabled: isFirst) { onMove(-1) }
            icon("chevron.down", label: "Move rule down", disabled: isLast) { onMove(1) }
            if let onEdit { EditDeleteActions(onEdit: onEdit, editLabel: "Edit rule") }
            if let onRetire {
                icon("calendar.badge.minus", label: "Stop rule", tint: NestColor.negative, action: onRetire)
            }
        }
        .padding(NestSpacing.xs)
        .background(
            NestColor.surfaceRaised,
            in: RoundedRectangle(cornerRadius: NestRadius.sm, style: .continuous))
        .accessibilityIdentifier("spend-rule-row")
    }

    private func icon(
        _ systemImage: String, label: String, disabled: Bool = false, tint: Color = NestColor.dimmedText,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            Image(systemName: systemImage).font(.system(size: 14)).foregroundStyle(tint)
                .frame(width: 28, height: 28)
        }
        .buttonStyle(.plain)
        .disabled(disabled)
        .opacity(disabled ? 0.3 : 1)
        .accessibilityLabel(label)
    }
}

/// The backdate switch and its day, shared by the rule form and the stop form.
private struct BackdateFields: View {
    @Binding var applyFrom: String?
    let today: String

    var body: some View {
        InflowSwitch(
            label: SpendRuleCopy.backdateLabel, description: SpendRuleCopy.backdateDescription,
            isOn: Binding(
                get: { applyFrom != nil },
                set: { applyFrom = $0 ? BudgetSpendPeriods.financialYearStart(of: today) : nil }))
        .accessibilityIdentifier("spend-rule-backdate")
        if applyFrom != nil {
            InflowField(label: "From") {
                InflowDateInput(iso: $applyFrom)
                if let applyFrom, applyFrom > today {
                    Text("Pick today or an earlier day.").font(.system(size: 12))
                        .foregroundStyle(NestColor.negative)
                }
            }
        }
    }
}

/// What a backdated change would move, once previewed.
private struct MovesPreview: View {
    let content: SpendRulesContent
    let moves: [SpendRuleMove]

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(
                moves.isEmpty
                    ? "No earlier transactions would move."
                    : "\(moves.count) earlier transaction\(moves.count == 1 ? "" : "s") would move:"
            )
            .font(.system(size: 14, weight: .medium)).foregroundStyle(NestColor.text)
            ForEach(moves.prefix(20)) { move in
                HStack {
                    Text(content.describe(move)).foregroundStyle(NestColor.dimmedText)
                    Spacer(minLength: NestSpacing.xs)
                    Text(MoneyFormat.cents(Int(move.amountCents))).monospacedDigit()
                        .foregroundStyle(NestColor.text)
                }
                .font(NestFont.caption)
            }
            if moves.count > 20 {
                Text("and \(moves.count - 20) more").font(NestFont.caption)
                    .foregroundStyle(NestColor.dimmedText)
            }
        }
        .accessibilityIdentifier("spend-rule-moves")
    }
}

/// Saves a change after any backdate's preview: a backdated save first shows
/// what would move, and saves on the second press.
private struct PreviewedSave<Key: Equatable> {
    var moves: [SpendRuleMove]?
    var previewedFor: Key?
    var submitting = false
    var error: String?

    func isPreviewed(_ key: Key) -> Bool { previewedFor == key && moves != nil }
}

/// A rule's add and edit form: payee, Up categories, accounts, amount and note
/// text, ANDed; the recent spend the draft matches; and the backdate.
private struct SpendRuleFormView: View {
    let model: SpendRulesViewModel
    let content: SpendRulesContent
    let rule: CurrentSpendRule?
    let onDone: () -> Void

    @State private var draft: SpendRuleDraft
    @State private var save = PreviewedSave<SpendRuleDraft>()
    @State private var putAhead = false

    init(
        model: SpendRulesViewModel, content: SpendRulesContent, rule: CurrentSpendRule?,
        onDone: @escaping () -> Void
    ) {
        self.model = model
        self.content = content
        self.rule = rule
        self.onDone = onDone
        _draft = State(initialValue: rule.map(SpendRuleDraft.init) ?? SpendRuleDraft())
    }

    private var needsPreview: Bool { draft.applyFrom != nil && !save.isPreviewed(draft) }
    private var backdateValid: Bool { draft.applyFrom.map { $0 <= content.today } ?? true }

    var body: some View {
        FormCard {
            InflowField(label: "Payee") {
                InflowSegmented(
                    options: [(SpendRuleTextMatch.contains, "Contains"), (.equals, "Is")],
                    selection: $draft.payeeMatch)
                InflowTextInput(text: $draft.payee, identifier: "spend-rule-payee")
            }
            InflowField(label: "Up category is one of") {
                MultiSelectMenu(
                    sections: content.categoryGroups.map { group in
                        (group.name, group.items.map { ($0.id, $0.name) })
                    },
                    selection: $draft.categoryIDs, placeholder: "Any category", label: "Up categories")
            }
            InflowField(label: "Account is one of") {
                MultiSelectMenu(
                    sections: [(nil, content.accountOptions)], selection: $draft.accountIDs,
                    placeholder: "Any account", label: "Accounts")
            }
            InflowField(label: "Amount") {
                InflowSegmented(
                    options: [
                        (SpendRuleDraft.AmountMode.any, "Any"), (.equals, "Exactly"), (.range, "Between"),
                    ],
                    selection: $draft.amountMode)
                switch draft.amountMode {
                case .any: EmptyView()
                case .equals:
                    InflowTextInput(
                        text: $draft.amount, prefix: "$", numeric: true, identifier: "spend-rule-amount")
                case .range:
                    HStack(spacing: NestSpacing.xs) {
                        InflowTextInput(text: $draft.minimum, prefix: "$", numeric: true)
                        Text("to").font(NestFont.small).foregroundStyle(NestColor.dimmedText)
                        InflowTextInput(text: $draft.maximum, prefix: "$", numeric: true)
                    }
                }
            }
            InflowField(label: "Up message, Up note or Nest note contains") {
                InflowTextInput(text: $draft.text, identifier: "spend-rule-text")
            }
            if let conditions = draft.conditions {
                let ahead = content.rulesAhead(conditions, editing: rule?.id)
                MatchesPreview(
                    matches: content.matches(
                        conditions, editing: rule?.id, aheadOf: putAhead ? Set(ahead.rules.map(\.id)) : []))
                if !ahead.rules.isEmpty { RulesAheadView(ahead: ahead, putAhead: $putAhead) }
            }
            BackdateFields(applyFrom: $draft.applyFrom, today: content.today)
            if let moves = save.moves, save.isPreviewed(draft) {
                MovesPreview(content: content, moves: moves)
            }
            if let message = save.error ?? draft.amountProblem { FormError(message: message) }
            FormFooter(
                submitLabel: needsPreview ? "Preview changes" : rule == nil ? "Add rule" : "Save rule",
                canSubmit: draft.conditions != nil && backdateValid, submitting: save.submitting,
                onSubmit: submit, onCancel: onDone)
        }
        .accessibilityIdentifier("spend-rule-form")
    }

    private func submit() {
        guard let conditions = draft.conditions, !save.submitting else { return }
        let aheadOf = putAhead ? Set(content.rulesAhead(conditions, editing: rule?.id).rules.map(\.id)) : []
        let key = draft
        let applyFrom = draft.applyFrom
        save.submitting = true
        save.error = nil
        Task {
            do {
                if let applyFrom, !save.isPreviewed(key) {
                    save.moves = try await model.preview(id: rule?.id, conditions, applyFrom: applyFrom)
                    save.previewedFor = key
                } else if let rule {
                    try await model.update(id: rule.id, conditions, applyFrom: applyFrom, aheadOf: aheadOf)
                    onDone()
                } else {
                    try await model.create(conditions, applyFrom: applyFrom, aheadOf: aheadOf)
                    onDone()
                }
            } catch {
                save.error = SpendRuleCopy.failure(error)
            }
            save.submitting = false
        }
    }
}

/// Stopping a rule: from now, or backdated after a preview of what would move.
private struct SpendRuleRetireView: View {
    let model: SpendRulesViewModel
    let content: SpendRulesContent
    let row: SpendRuleRow
    let onDone: () -> Void

    @State private var applyFrom: String?
    @State private var save = PreviewedSave<String?>()

    private var needsPreview: Bool { applyFrom != nil && !save.isPreviewed(applyFrom) }

    var body: some View {
        FormCard {
            Text("Stop this rule").font(.system(size: 14, weight: .semibold))
                .foregroundStyle(NestColor.text)
            ForEach(row.conditions, id: \.self) { condition in
                Text(condition).font(NestFont.small).foregroundStyle(NestColor.dimmedText)
            }
            BackdateFields(applyFrom: $applyFrom, today: content.today)
            if let moves = save.moves, save.isPreviewed(applyFrom) {
                MovesPreview(content: content, moves: moves)
            }
            if let error = save.error { FormError(message: error) }
            FormFooter(
                submitLabel: needsPreview ? "Preview changes" : "Stop rule",
                canSubmit: applyFrom.map { $0 <= content.today } ?? true, submitting: save.submitting,
                onSubmit: submit, onCancel: onDone)
        }
        .accessibilityIdentifier("spend-rule-retire-form")
    }

    private func submit() {
        guard !save.submitting else { return }
        let key = applyFrom
        let applyFrom = applyFrom
        save.submitting = true
        save.error = nil
        Task {
            do {
                if let applyFrom, !save.isPreviewed(key) {
                    save.moves = try await model.preview(
                        id: row.id, nil, applyFrom: applyFrom, retire: true)
                    save.previewedFor = key
                } else {
                    try await model.retire(id: row.id, applyFrom: applyFrom)
                    onDone()
                }
            } catch {
                save.error = SpendRuleCopy.failure(error)
            }
            save.submitting = false
        }
    }
}

/// The rules ahead that take some of what a draft rule matches, and the
/// switch putting the rule ahead of them.
private struct RulesAheadView: View {
    let ahead: SpendRulesAhead
    @Binding var putAhead: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(ahead.heading).font(.system(size: 14, weight: .medium)).foregroundStyle(NestColor.text)
            ForEach(ahead.rules) { rule in
                VStack(alignment: .leading, spacing: 0) {
                    Text(rule.target).foregroundStyle(NestColor.text).lineLimit(1)
                    Text(rule.conditions.joined(separator: " · ")).foregroundStyle(NestColor.dimmedText)
                }
                .font(NestFont.caption)
                .accessibilityElement(children: .combine)
            }
            InflowSwitch(
                label: SpendRuleCopy.putAheadLabel, description: SpendRuleCopy.putAheadDescription,
                isOn: $putAhead)
            .accessibilityIdentifier("spend-rule-put-ahead")
        }
        .accessibilityIdentifier("spend-rules-ahead")
    }
}

/// The recent spend a draft rule matches, and where each counts now.
private struct MatchesPreview: View {
    let matches: [SpendRuleMatch]

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(SpendRuleMatch.heading(matches.count))
            .font(.system(size: 14, weight: .medium)).foregroundStyle(NestColor.text)
            ForEach(matches.prefix(8)) { match in
                HStack(alignment: .firstTextBaseline) {
                    VStack(alignment: .leading, spacing: 0) {
                        Text(match.title).foregroundStyle(NestColor.text).lineLimit(1)
                        Text(match.detail).foregroundStyle(NestColor.dimmedText).lineLimit(1)
                    }
                    Spacer(minLength: NestSpacing.xs)
                    MoneyText(cents: match.amountCents)
                }
                .font(NestFont.caption)
                .accessibilityElement(children: .combine)
            }
        }
        .padding(FormMetric.xs)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            NestColor.surfaceRaised, in: RoundedRectangle(cornerRadius: NestRadius.sm, style: .continuous))
        .accessibilityIdentifier("spend-rule-matches")
    }
}

/// A select of several values: each option toggles in a menu, under optional section headings.
private struct MultiSelectMenu: View {
    let sections: [(String?, [(id: String, name: String)])]
    @Binding var selection: Set<String>
    let placeholder: String
    let label: String

    private var summary: String {
        let names = sections.flatMap(\.1).filter { selection.contains($0.id) }.map(\.name)
        return names.isEmpty ? placeholder : names.joined(separator: ", ")
    }

    var body: some View {
        Menu {
            if !selection.isEmpty { Button("Clear") { selection = [] } }
            ForEach(sections.indices, id: \.self) { index in
                Section(sections[index].0 ?? "") {
                    ForEach(sections[index].1, id: \.id) { option in
                        Button {
                            if selection.contains(option.id) {
                                selection.remove(option.id)
                            } else {
                                selection.insert(option.id)
                            }
                        } label: {
                            if selection.contains(option.id) {
                                Label(option.name, systemImage: "checkmark")
                            } else {
                                Text(option.name)
                            }
                        }
                    }
                }
            }
        } label: {
            HStack {
                Text(summary).lineLimit(1)
                    .foregroundStyle(selection.isEmpty ? NestColor.dimmedText : NestColor.text)
                Spacer(minLength: 4)
                Image(systemName: "chevron.down").font(.system(size: 11))
                    .foregroundStyle(NestColor.dimmedText)
            }
            .inflowInputBox()
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
        .accessibilityValue(summary)
    }
}
