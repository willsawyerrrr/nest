import SwiftUI

#if os(macOS)
    import AppKit
#else
    import UIKit
#endif

/// The native Household route: the household's name with rename, the signed-in email with sign out,
/// the pay cycle, the single-use invite code, and leaving the household.
struct HouseholdScreen: View {
    @Environment(AuthModel.self) private var auth
    @State private var model: HouseholdViewModel

    init(model: HouseholdViewModel = HouseholdViewModel()) {
        _model = State(initialValue: model)
    }

    var body: some View {
        ScreenStateView(state: model.state, retry: { Task { await model.retry() } }) { rows in
            HouseholdContentView(
                name: rows.household?.name ?? "", email: model.email,
                household: rows.household,
                signOut: { await model.signOut() },
                rename: { name in
                    if let id = rows.household?.id {
                        try await model.renameHousehold(id: id, to: name)
                    }
                },
                create: { try await model.createInviteCode() },
                revoke: { try await model.revokeInviteCode() },
                canLeave: rows.canLeave,
                leave: {
                    try await model.leaveHousehold()
                    auth.householdChanged()
                })
        }
        .task { await model.load() }
    }
}

struct HouseholdContentView: View {
    let name: String
    let email: String
    let household: Household?
    let signOut: () async -> Void
    let rename: (String) async throws -> Void
    let create: () async throws -> Void
    let revoke: () async throws -> Void
    let canLeave: Bool
    let leave: () async throws -> Void
    var payCycles = PayCycleStore.shared

    @State private var failed = false
    @State private var copied = false
    @State private var confirmingLeave = false
    @State private var leaving = false
    @State private var leaveFailed = false
    @State private var renaming = false
    @State private var draftName = ""
    @State private var renameError: NestError?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: NestSpacing.md) {
                Text(HouseholdPresentation.title)
                    .font(.system(size: 38, weight: .bold, design: .rounded))
                    .tracking(-0.76)
                    .foregroundStyle(NestColor.text)
                    .accessibilityAddTraits(.isHeader)
                accountCard
                PayCycleCard(store: payCycles)
                inviteCard
                if canLeave { leaveCard }
            }
            .padding(NestSpacing.md)
        }
        .alert("Couldn't update the invite code", isPresented: $failed) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(HouseholdPresentation.actionError)
        }
        .alert(HouseholdPresentation.leaveConfirmTitle, isPresented: $confirmingLeave) {
            Button(HouseholdPresentation.leaveConfirmLabel, role: .destructive) { runLeave() }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text(HouseholdPresentation.leaveMessage(name))
        }
        .alert(HouseholdPresentation.leaveErrorTitle, isPresented: $leaveFailed) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(HouseholdPresentation.actionError)
        }
        .alert(HouseholdPresentation.renameTitle, isPresented: $renaming) {
            TextField(HouseholdPresentation.renamePlaceholder, text: $draftName)
                #if os(iOS)
                    .textInputAutocapitalization(.words)
                #endif
            Button(HouseholdPresentation.renameSaveLabel) { runRename() }
                .disabled(HouseholdPresentation.validName(draftName) == nil)
            Button("Cancel", role: .cancel) {}
        } message: {
            Text(HouseholdPresentation.renameMessage)
        }
        .alert(
            HouseholdPresentation.renameErrorTitle,
            isPresented: Binding(
                get: { renameError != nil }, set: { if !$0 { renameError = nil } }),
            presenting: renameError
        ) { _ in
            Button("OK", role: .cancel) {}
        } message: { error in
            Text(error.userMessage)
        }
    }

    private func runRename() {
        let name = draftName
        Task {
            do { try await rename(name) } catch {
                renameError = (NestError.from(error) as? NestError) ?? NestError(.unknown)
            }
        }
    }

    private var leaveCard: some View {
        NestCard {
            VStack(alignment: .leading, spacing: NestSpacing.md) {
                Text(HouseholdPresentation.leaveTitle)
                    .font(.system(size: 16, weight: .bold, design: .rounded))
                    .foregroundStyle(NestColor.text)
                    .accessibilityAddTraits(.isHeader)
                Text(HouseholdPresentation.leaveHint(name))
                    .font(.system(size: 14)).foregroundStyle(NestColor.dimmedText)
                Button(HouseholdPresentation.leaveLabel) { confirmingLeave = true }
                    .buttonStyle(HouseholdButtonStyle(kind: .subtleRed))
                    .disabled(leaving)
            }
        }
    }

    private func runLeave() {
        leaving = true
        Task {
            defer { leaving = false }
            do { try await leave() } catch { leaveFailed = true }
        }
    }

    private var accountCard: some View {
        NestCard {
            VStack(spacing: NestSpacing.md) {
                Text(name)
                    .font(NestFont.display).tracking(-0.68)
                    .multilineTextAlignment(.center)
                    .foregroundStyle(NestColor.text)
                Button(HouseholdPresentation.renameLabel) {
                    draftName = name
                    renaming = true
                }
                .buttonStyle(HouseholdButtonStyle(kind: .light, small: true))
                .accessibilityLabel(HouseholdPresentation.renameTitle)
                Text(HouseholdPresentation.signedInAs(email))
                    .font(.system(size: 16)).foregroundStyle(NestColor.dimmedText)
                Button(HouseholdPresentation.signOutLabel) { Task { await signOut() } }
                    .buttonStyle(HouseholdButtonStyle(kind: .standard))
                PrivacyPolicyLink()
            }
            .frame(maxWidth: .infinity)
        }
    }

    private var inviteCard: some View {
        NestCard {
            VStack(alignment: .leading, spacing: NestSpacing.md) {
                Text(HouseholdPresentation.inviteTitle)
                    .font(.system(size: 16, weight: .bold, design: .rounded))
                    .foregroundStyle(NestColor.text)
                    .accessibilityAddTraits(.isHeader)
                TimelineView(.everyMinute) { context in
                    if let household,
                        let invite = HouseholdPresentation.activeInvite(household, now: context.date)
                    {
                        activeInvite(invite, now: context.date)
                    } else {
                        noInvite
                    }
                }
            }
        }
    }

    private func activeInvite(_ invite: (code: String, expiresAt: Date), now: Date) -> some View {
        VStack(alignment: .leading, spacing: NestSpacing.xs) {
            HStack(spacing: NestSpacing.xs) {
                Text(HouseholdPresentation.inviteCodeLabel)
                    .font(.system(size: 16)).foregroundStyle(NestColor.text)
                Text(invite.code)
                    .font(.system(size: 16, design: .monospaced)).foregroundStyle(NestColor.text)
                    .textSelection(.enabled)
                    .padding(.horizontal, 6).padding(.vertical, 2)
                    .background(
                        NestColor.surfaceRaised,
                        in: RoundedRectangle(cornerRadius: NestRadius.sm, style: .continuous))
                Button(copied ? HouseholdPresentation.copiedLabel : HouseholdPresentation.copyLabel) {
                    copy(invite.code)
                }
                .buttonStyle(HouseholdButtonStyle(kind: .light, small: true))
            }
            Text(HouseholdPresentation.activeHint(expiresAt: invite.expiresAt, now: now))
                .font(.system(size: 14)).foregroundStyle(NestColor.dimmedText)
            HStack(spacing: NestSpacing.xs) {
                Button(HouseholdPresentation.regenerateLabel) { run(create) }
                    .buttonStyle(HouseholdButtonStyle(kind: .light, small: true))
                Button(HouseholdPresentation.revokeLabel) { run(revoke) }
                    .buttonStyle(HouseholdButtonStyle(kind: .subtleRed, small: true))
            }
        }
    }

    private var noInvite: some View {
        VStack(alignment: .leading, spacing: NestSpacing.xs) {
            Text(HouseholdPresentation.createHint)
                .font(.system(size: 14)).foregroundStyle(NestColor.dimmedText)
            Button(HouseholdPresentation.createLabel) { run(create) }
                .buttonStyle(HouseholdButtonStyle(kind: .light))
        }
    }

    private func run(_ action: @escaping () async throws -> Void) {
        Task {
            do { try await action() } catch { failed = true }
        }
    }

    private func copy(_ code: String) {
        #if os(macOS)
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(code, forType: .string)
        #else
            UIPasteboard.general.string = code
        #endif
        copied = true
        Task {
            try? await Task.sleep(for: .seconds(1))
            copied = false
        }
    }
}

/// Mantine's `default`, `light` and red `subtle` button variants.
struct HouseholdButtonStyle: ButtonStyle {
    enum Kind { case standard, light, subtleRed }
    let kind: Kind
    var small = false

    func makeBody(configuration: Configuration) -> some View {
        let shape = RoundedRectangle(cornerRadius: NestRadius.sm, style: .continuous)
        configuration.label
            .font(.system(size: small ? 12 : 14, weight: .semibold))
            .foregroundStyle(foreground)
            .frame(maxWidth: small ? nil : .infinity)
            .padding(.horizontal, small ? 10 : 16)
            .frame(height: small ? 30 : 36)
            .background(background, in: shape)
            .overlay { if kind == .standard { shape.strokeBorder(NestColor.border, lineWidth: 1) } }
            .opacity(configuration.isPressed ? 0.8 : 1)
    }

    private var foreground: Color {
        switch kind {
        case .standard: NestColor.text
        case .light: NestColor.navActiveText
        case .subtleRed: NestColor.negative
        }
    }

    private var background: Color {
        switch kind {
        case .standard: NestColor.background
        case .light: NestColor.brand.opacity(0.18)
        case .subtleRed: .clear
        }
    }
}
