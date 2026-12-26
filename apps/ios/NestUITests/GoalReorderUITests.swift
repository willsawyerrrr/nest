import XCTest

/// Reorders the Goals fixture's six unplaced goals with real gestures.
@MainActor
final class GoalReorderUITests: XCTestCase {
    override func setUp() async throws { continueAfterFailure = false }

    private func launch(_ arguments: String...) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-goals-fixture"] + arguments
        app.launch()
        XCTAssertTrue(app.staticTexts["Goal 1"].waitForExistence(timeout: 30))
        return app
    }

    private func order(_ app: XCUIApplication) -> [Int] {
        (1...6).sorted { app.staticTexts["Goal \($0)"].frame.minY < app.staticTexts["Goal \($1)"].frame.minY }
    }

    private func expectOrder(_ expected: [Int], _ app: XCUIApplication) {
        let reached = XCTNSPredicateExpectation(
            predicate: NSPredicate { _, _ in MainActor.assumeIsolated { self.order(app) == expected } },
            object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [reached], timeout: 10), .completed, "\(order(app))")
    }

    private func handle(_ goal: Int, _ app: XCUIApplication) -> XCUICoordinate {
        app.descendants(matching: .any)["Reorder Goal \(goal)"].firstMatch
            .coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
    }

    func testDraggingAHandleWithoutHoldingReorders() {
        let app = launch()
        expectOrder([1, 2, 3, 4, 5, 6], app)
        handle(1, app).press(forDuration: 0, thenDragTo: handle(3, app))
        expectOrder([2, 3, 1, 4, 5, 6], app)
        handle(3, app).press(forDuration: 0, thenDragTo: handle(2, app))
        expectOrder([3, 2, 1, 4, 5, 6], app)
    }

    func testSwipingACardScrollsWithoutReordering() {
        let app = launch()
        let top = app.staticTexts["Goal 1"].frame.minY
        let card = app.staticTexts["Goal 4"].coordinate(withNormalizedOffset: .zero)
        card.press(forDuration: 0, thenDragTo: card.withOffset(CGVector(dx: 0, dy: -300)))
        XCTAssertLessThan(app.staticTexts["Goal 1"].frame.minY, top)
        expectOrder([1, 2, 3, 4, 5, 6], app)
    }

    func testTheMoveMenuReorders() {
        let app = launch()
        app.buttons["Move Goal 1"].tap()
        XCTAssertFalse(app.buttons["Move up"].isEnabled)
        app.buttons["Move down"].tap()
        expectOrder([2, 1, 3, 4, 5, 6], app)
    }

    func testAFailedReorderShowsAnErrorAndRestoresTheOrder() {
        let app = launch("-goals-fixture-fails")
        handle(1, app).press(forDuration: 0, thenDragTo: handle(3, app))
        XCTAssertTrue(
            app.staticTexts["Could not reorder the goals. Please try again."].waitForExistence(timeout: 10))
        expectOrder([1, 2, 3, 4, 5, 6], app)
    }
}
