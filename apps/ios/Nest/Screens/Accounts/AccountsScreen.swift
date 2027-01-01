import SwiftUI

/// The native Accounts route: every account the member can see, grouped by type
/// with each group's total. The member can rename their own openfeed accounts;
/// net-worth inclusion is set on Net worth.
struct AccountsScreen: View {
    @State private var model: AccountsViewModel

    init(model: AccountsViewModel = AccountsViewModel()) {
        _model = State(initialValue: model)
    }

    var body: some View {
        ScreenStateView(state: model.state, retry: { Task { await model.retry() } }) { rows in
            AccountsContentView(
                presentation: AccountsPresentation(rows: rows, userID: model.userID),
                onRename: { try await model.rename(accountID: $0, to: $1) })
        }
        .task { await model.load() }
    }
}

struct AccountsContentView: View {
    let presentation: AccountsPresentation
    /// Saves an account's new name, by account id.
    let onRename: (String, String) async throws -> Void

    @State private var renamingID: String?

    #if os(iOS)
        @Environment(\.horizontalSizeClass) private var sizeClass
        private var wide: Bool { sizeClass != .compact }
    #else
        private let wide = true
    #endif

    /// Whether any account can be renamed, so every dense row keeps room for the action.
    private var offersRename: Bool {
        presentation.groups.contains { $0.rows.contains { $0.rename != nil } }
    }

    var body: some View {
        NestPageSection(title: AccountsPresentation.title, intro: AccountsPresentation.intro) {
            if presentation.groups.isEmpty {
                NestEmptyState(text: AccountsPresentation.emptyMessage)
            }
            ForEach(presentation.groups) { group in
                VStack(alignment: .leading, spacing: NestSpacing.xs) {
                    HStack {
                        Text(group.label).font(.system(size: 16, weight: .bold, design: .rounded))
                            .foregroundStyle(NestColor.text)
                            .accessibilityAddTraits(.isHeader)
                        Spacer(minLength: NestSpacing.xs)
                        Balance(cents: group.totalCents).font(.system(size: 14, weight: .bold))
                    }
                    VStack(alignment: .leading, spacing: wide ? 0 : NestSpacing.xs) {
                        ForEach(group.rows) { row in
                            AccountItemView(
                                row: row, wide: wide, offersRename: offersRename,
                                onRename: { renamingID = renamingID == row.id ? nil : row.id })
                            if let rename = row.rename, renamingID == row.id {
                                AccountRenameForm(
                                    rename: rename,
                                    onSubmit: {
                                        try await onRename(row.id, $0)
                                        renamingID = nil
                                    },
                                    onCancel: { renamingID = nil })
                                .padding(.vertical, wide ? NestSpacing.xs : 0)
                            }
                        }
                    }
                }
                .accessibilityElement(children: .contain)
                .accessibilityLabel(group.label)
            }
        }
    }
}

/// A balance, tinted red only when negative (an amount owed), otherwise neutral.
private struct Balance: View {
    let cents: Int

    var body: some View {
        MoneyText(cents: cents, colouring: cents < 0)
    }
}

/// One account: a dense row where there is room, a bordered card on a phone.
private struct AccountItemView: View {
    let row: AccountListRow
    let wide: Bool
    let offersRename: Bool
    let onRename: () -> Void

    var body: some View {
        if wide { rowBody } else { cardBody }
    }

    @ViewBuilder private var renameButton: some View {
        if row.rename != nil {
            Button(action: onRename) {
                Image(systemName: "pencil").font(.system(size: 14))
                    .foregroundStyle(NestColor.dimmedText).frame(width: 28, height: 28)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Rename \(row.label)")
        } else if wide && offersRename {
            Color.clear.frame(width: 28, height: 28).accessibilityHidden(true)
        }
    }

    private var name: some View {
        HStack(spacing: 6) {
            if let emoji = row.emoji {
                Text(emoji).font(.system(size: 16)).accessibilityHidden(true)
            } else {
                Image(systemName: "wallet.pass").font(.system(size: 14))
                    .foregroundStyle(NestColor.dimmedText).accessibilityHidden(true)
            }
            Text(row.label).font(.system(size: 14, weight: .semibold))
                .foregroundStyle(NestColor.text).lineLimit(1)
            if row.isDeleted { NestPill(text: "Deleted at source", tone: .warning).fixedSize() }
            if row.isExcluded { NestPill(text: "Not in net worth").fixedSize() }
        }
    }

    private var rowBody: some View {
        HStack(spacing: NestSpacing.sm) {
            HStack(spacing: NestSpacing.sm) {
                name.frame(maxWidth: .infinity, alignment: .leading)
                Text(row.owner).font(NestFont.caption).foregroundStyle(NestColor.dimmedText)
                    .lineLimit(1).frame(width: 144, alignment: .leading)
                Text(row.source).font(NestFont.caption).foregroundStyle(NestColor.dimmedText)
                    .lineLimit(1).frame(width: 128, alignment: .leading)
                Balance(cents: row.balanceCents).font(.system(size: 14))
                    .frame(width: 128, alignment: .trailing)
            }
            .accessibilityElement(children: .combine)
            renameButton
        }
        .padding(.vertical, 6)
        .overlay(alignment: .bottom) { Rectangle().fill(NestColor.border).frame(height: 1) }
    }

    private var cardBody: some View {
        NestCard(padding: NestSpacing.xs) {
            HStack(spacing: NestSpacing.sm) {
                HStack(spacing: NestSpacing.sm) {
                    VStack(alignment: .leading, spacing: 2) {
                        name
                        Text("\(row.owner) · \(row.source)").font(NestFont.caption)
                            .foregroundStyle(NestColor.dimmedText).lineLimit(1)
                    }
                    Spacer(minLength: 0)
                    Balance(cents: row.balanceCents).font(.system(size: 14))
                }
                .accessibilityElement(children: .combine)
                renameButton
            }
        }
    }
}

/// The inline form naming an account. A failed save keeps the entry and says so.
private struct AccountRenameForm: View {
    let rename: AccountNaming
    let onSubmit: (String) async throws -> Void
    let onCancel: () -> Void

    @State private var entry: String
    @State private var submitting = false
    @State private var failed = false

    init(
        rename: AccountNaming, onSubmit: @escaping (String) async throws -> Void,
        onCancel: @escaping () -> Void
    ) {
        self.rename = rename
        self.onSubmit = onSubmit
        self.onCancel = onCancel
        _entry = State(initialValue: rename.current)
    }

    var body: some View {
        FormCard {
            TextInput(
                label: AccountsPresentation.renameField, description: rename.description,
                text: $entry
            )
            .accessibilityLabel(AccountsPresentation.renameField)
            .onChange(of: entry) { _, new in
                let limited = AccountNaming.limited(new)
                if limited != new { entry = limited }
            }
            .onSubmit(submit)
            if failed { FormError(message: AccountsPresentation.renameError) }
            FormFooter(
                submitLabel: "Save", canSubmit: true, submitting: submitting, onSubmit: submit,
                onCancel: onCancel)
        }
        .accessibilityIdentifier("account-rename-form")
    }

    private func submit() {
        guard !submitting else { return }
        submitting = true
        failed = false
        Task {
            defer { submitting = false }
            do { try await onSubmit(rename.name(from: entry)) } catch { failed = true }
        }
    }
}
