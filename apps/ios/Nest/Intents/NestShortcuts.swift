import AppIntents

/// Registers the query and open-screen intents as zero-configuration App
/// Shortcuts, so their phrases reach Siri, Spotlight, and the Shortcuts app on
/// install.
struct NestShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(
            intent: BufferQueryIntent(),
            phrases: [
                "What's my \(.applicationName) buffer",
                "Check my \(.applicationName) buffer",
                "How is my \(.applicationName) buffer looking",
                "Ask \(.applicationName) about my buffer",
                "Ask \(.applicationName) about my fortnightly buffer",
            ],
            shortTitle: "Buffer",
            systemImageName: "australiandollarsign.circle"
        )
        AppShortcut(
            intent: GoalProgressIntent(),
            phrases: [
                "How are my \(.applicationName) savings goals",
                "Check my \(.applicationName) savings goals",
                "How much have I saved in \(.applicationName)",
                "Ask \(.applicationName) about my savings goals",
            ],
            shortTitle: "Savings goals",
            systemImageName: "target"
        )
        AppShortcut(
            intent: BudgetLineIntent(),
            phrases: [
                "How much do we budget for \(\.$line) in \(.applicationName)",
                "How much is budgeted for \(\.$line) in \(.applicationName)",
                "What's the \(.applicationName) budget for \(\.$line)",
                "How much have I budgeted in \(.applicationName)",
                "Check a \(.applicationName) budget",
            ],
            shortTitle: "Budget line",
            systemImageName: "chart.pie"
        )
        AppShortcut(
            intent: PaySplitIntent(),
            phrases: [
                "How much goes to \(\.$account) in \(.applicationName)",
                "How much of my pay goes to \(\.$account) in \(.applicationName)",
                "What's my \(.applicationName) pay split for \(\.$account)",
                "How does my pay split in \(.applicationName)",
                "Check my \(.applicationName) pay split",
            ],
            shortTitle: "Pay split",
            systemImageName: "arrow.triangle.branch"
        )
        AppShortcut(
            intent: OpenScreenIntent(screen: .transactionReview),
            phrases: [
                "Review my \(.applicationName) transactions",
                "Review transactions in \(.applicationName)",
            ],
            shortTitle: "Review transactions",
            systemImageName: "checklist"
        )
        AppShortcut(
            intent: OpenScreenIntent(screen: .gifts),
            phrases: [
                "Open my \(.applicationName) gifts",
                "Show my gifts in \(.applicationName)",
            ],
            shortTitle: "Gifts",
            systemImageName: "gift"
        )
        AppShortcut(
            intent: OpenScreenIntent(),
            phrases: [
                "Open \(\.$screen) in \(.applicationName)",
                "Show \(\.$screen) in \(.applicationName)",
            ],
            shortTitle: "Open a screen",
            systemImageName: "rectangle.portrait.and.arrow.right"
        )
    }
}
