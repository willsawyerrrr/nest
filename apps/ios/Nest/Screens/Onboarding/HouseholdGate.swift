import SwiftUI

/// Shows `content` once the signed-in user has a household, and onboarding until then.
struct HouseholdGate<Content: View>: View {
    @State private var model: HouseholdGateModel
    private let onHousehold: () -> Void
    private let content: () -> Content

    /// `onHousehold` runs after the user creates or joins a household.
    init(
        model: @autoclosure @escaping () -> HouseholdGateModel = HouseholdGateModel(),
        onHousehold: @escaping () -> Void, @ViewBuilder content: @escaping () -> Content
    ) {
        _model = State(initialValue: model())
        self.onHousehold = onHousehold
        self.content = content
    }

    var body: some View {
        Group {
            switch model.state {
            case .loading:
                ProgressView().progressViewStyle(.circular).scaleEffect(1.5)
            case .onboarding:
                OnboardingView(
                    submit: {
                        try await model.submit($0)
                        onHousehold()
                    },
                    signOut: { await model.signOut() })
            case .ready:
                content()
            case .failed(let code):
                ErrorView(
                    title: "Couldn't load", message: NestError(code).userMessage,
                    onRetry: { Task { await model.retry() } })
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(NestColor.background)
        .task { await model.load() }
    }
}

/// The create-or-join form for a user without a household.
struct OnboardingView: View {
    let submit: (OnboardingRequest) async throws -> Void
    let signOut: () async -> Void

    @State private var form = OnboardingForm()
    @State private var submitting = false
    @State private var failed = false
    @FocusState private var focus: Field?

    private enum Field { case householdName, inviteCode, memberName }

    private var firstField: Field { form.mode == .create ? .householdName : .inviteCode }

    var body: some View {
        ScrollView {
            NestCard {
                VStack(alignment: .leading, spacing: NestSpacing.md) {
                    NestLogo(variant: .lockup, size: 40)
                    Text(form.title).font(NestFont.title).foregroundStyle(NestColor.text)
                        .accessibilityAddTraits(.isHeader)
                    Text(form.intro).font(NestFont.body).foregroundStyle(NestColor.dimmedText)
                    SegmentedInput(
                        options: [(.create, "Create"), (.join, "Join")], selection: $form.mode)
                    if form.mode == .create {
                        TextInput(label: "Household name", text: $form.householdName)
                            .focused($focus, equals: .householdName)
                            .accessibilityIdentifier("onboarding-household-name")
                    } else {
                        TextInput(label: "Invite code", text: $form.inviteCode)
                            #if os(iOS)
                                .textInputAutocapitalization(.never)
                            #endif
                            .autocorrectionDisabled()
                            .focused($focus, equals: .inviteCode)
                            .accessibilityIdentifier("onboarding-invite-code")
                    }
                    TextInput(label: "Your name", text: $form.memberName)
                        .textContentType(.name)
                        .focused($focus, equals: .memberName)
                        .accessibilityIdentifier("onboarding-member-name")
                    if failed { FormError(message: form.errorMessage) }
                    Button(submitting ? form.submittingLabel : form.submitLabel, action: run)
                        .buttonStyle(FormButtonStyle(kind: .primary))
                        .disabled(form.request == nil)
                }
                .onSubmit { if focus == firstField { focus = .memberName } else { run() } }
            }
            .disabled(submitting)
            .frame(maxWidth: 400)
            .padding(NestSpacing.md)
            Button("Sign out") { Task { await signOut() } }
                .buttonStyle(.plain)
                .font(NestFont.small)
                .foregroundStyle(NestColor.dimmedText)
                .disabled(submitting)
        }
        .defaultScrollAnchor(.center, for: .alignment)
        .scrollDismissesKeyboard(.interactively)
        .frame(maxWidth: .infinity)
        .background(NestColor.background)
        .onAppear { focus = firstField }
        .onChange(of: form.mode) {
            failed = false
            focus = firstField
        }
    }

    private func run() {
        guard let request = form.request, !submitting else { return }
        submitting = true
        failed = false
        Task {
            defer { submitting = false }
            do { try await submit(request) } catch { failed = true }
        }
    }
}

#Preview("Onboarding") {
    OnboardingView(submit: { _ in }, signOut: {})
}
