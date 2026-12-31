import XCTest

/// Takes the onboarding fixture's user from no household to the setup checklist.
@MainActor
final class OnboardingUITests: XCTestCase {
    override func setUp() async throws { continueAfterFailure = false }

    private func launch() -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-onboarding-fixture"]
        app.launch()
        XCTAssertTrue(app.staticTexts["Create your household"].waitForExistence(timeout: 30))
        return app
    }

    /// Types into the field, which the form focuses itself.
    private func type(_ text: String, into identifier: String, _ app: XCUIApplication) {
        let field = app.textFields[identifier]
        XCTAssertTrue(field.waitForExistence(timeout: 10))
        let focused = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "hasKeyboardFocus == true"), object: field)
        XCTAssertEqual(XCTWaiter.wait(for: [focused], timeout: 10), .completed)
        field.typeText(text)
    }

    func testCreatingAHouseholdOpensTheChecklist() {
        let app = launch()
        let create = app.buttons["Create household"]
        XCTAssertFalse(create.isEnabled)
        type("The Nest\n", into: "onboarding-household-name", app)
        type("Ada", into: "onboarding-member-name", app)
        XCTAssertTrue(create.isEnabled)
        app.typeText("\n")
        XCTAssertTrue(app.staticTexts["Get started"].waitForExistence(timeout: 30))
    }

    func testARefusedInviteCodeKeepsTheForm() {
        let app = launch()
        app.buttons["Join"].tap()
        type("abc123\n", into: "onboarding-invite-code", app)
        type("Ada\n", into: "onboarding-member-name", app)
        XCTAssertTrue(
            app.staticTexts["Could not join that household. Check the invite code and try again."]
                .waitForExistence(timeout: 30))
        XCTAssertTrue(app.buttons["Join household"].isEnabled)
    }
}
