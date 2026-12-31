import Foundation

/// How a member without a household gets one.
enum OnboardingMode: Hashable, Sendable {
    case create, join
}

/// The onboarding form's fields, copy and validity, as the PWA's `OnboardingScreen`.
struct OnboardingForm: Equatable, Sendable {
    var mode = OnboardingMode.create
    var householdName = ""
    var inviteCode = ""
    var memberName = ""

    var title: String { mode == .create ? "Create your household" : "Join a household" }

    var intro: String {
        mode == .create
            ? "Name your household and yourself to get started."
            : "Enter the invite code your partner shared with you."
    }

    var submitLabel: String { mode == .create ? "Create household" : "Join household" }
    var submittingLabel: String { mode == .create ? "Creating…" : "Joining…" }

    var errorMessage: String {
        mode == .create
            ? "Could not create your household. Please try again."
            : "Could not join that household. Check the invite code and try again."
    }

    /// The Postgres function the form calls and its arguments; `nil` while a field is
    /// blank or the household name is too long.
    var request: OnboardingRequest? {
        let member = memberName.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !member.isEmpty else { return nil }
        switch mode {
        case .create:
            guard let name = HouseholdPresentation.validName(householdName) else { return nil }
            return .create(name: name, member: member)
        case .join:
            // Codes are lower-case hex, which a keyboard may capitalise.
            let code = inviteCode.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            return code.isEmpty ? nil : .join(code: code, member: member)
        }
    }
}

/// A call to `create_household` or `join_household`.
enum OnboardingRequest: Equatable, Sendable {
    case create(name: String, member: String)
    case join(code: String, member: String)

    var function: String {
        switch self {
        case .create: "create_household"
        case .join: "join_household"
        }
    }

    var params: [String: String] {
        switch self {
        case .create(let name, let member): ["p_name": name, "p_member_name": member]
        case .join(let code, let member): ["p_code": code, "p_member_name": member]
        }
    }
}
