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

    /// The goals on screen from top to bottom, read from one snapshot of the app: a lookup
    /// per goal can outlast `expectOrder` on a slow simulator.
    private func order(_ app: XCUIApplication) -> [Int] {
        guard let root = try? app.snapshot() else { return [] }
        var tops: [Int: CGFloat] = [:]
        var pending: [any XCUIElementSnapshot] = [root]
        while let element = pending.popLast() {
            if element.elementType == .staticText, element.label.hasPrefix("Goal "),
                let goal = Int(element.label.dropFirst("Goal ".count))
            {
                tops[goal] = element.frame.minY
            }
            pending += element.children
        }
        return tops.sorted { $0.value < $1.value }.map(\.key)
    }

    private func expectOrder(_ expected: [Int], _ app: XCUIApplication) {
        let reached = XCTNSPredicateExpectation(
            predicate: NSPredicate { _, _ in MainActor.assumeIsolated { self.order(app) == expected } },
            object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [reached], timeout: 30), .completed, "\(order(app))")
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
        let scrolled = XCTNSPredicateExpectation(
            predicate: NSPredicate { _, _ in
                MainActor.assumeIsolated { app.staticTexts["Goal 1"].frame.minY < top }
            }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [scrolled], timeout: 30), .completed)
        expectOrder([1, 2, 3, 4, 5, 6], app)
    }

    func testTheMoveMenuReorders() {
        let app = launch()
        app.buttons["Move Goal 1"].tap()
        XCTAssertFalse(app.buttons["Move up"].isEnabled)
        app.buttons["Move down"].tap()
        expectOrder([2, 1, 3, 4, 5, 6], app)
    }

    func testReachedGoalsSitCollapsedBelowTheQueue() {
        let app = launch("-goals-fixture-reached")
        let toggle = app.buttons["Reached (1)"]
        XCTAssertTrue(toggle.waitForExistence(timeout: 10))
        XCTAssertEqual(toggle.value as? String, "Collapsed")
        XCTAssertFalse(app.staticTexts["Goal 2"].exists)
        attach(app, "Reached collapsed")

        app.buttons["Move Goal 1"].tap()
        app.buttons["Move down"].tap()
        let moved = XCTNSPredicateExpectation(
            predicate: NSPredicate { _, _ in
                MainActor.assumeIsolated {
                    app.staticTexts["Goal 3"].frame.minY < app.staticTexts["Goal 1"].frame.minY
                }
            }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [moved], timeout: 10), .completed)

        app.swipeUp()
        toggle.tap()
        XCTAssertTrue(app.staticTexts["Goal 2"].waitForExistence(timeout: 10))
        XCTAssertEqual(toggle.value as? String, "Expanded")
        XCTAssertFalse(app.buttons["Move Goal 2"].exists)
        app.swipeUp()
        attach(app, "Reached expanded")
    }

    private func attach(_ app: XCUIApplication, _ name: String) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    func testAFailedReorderShowsAnErrorAndRestoresTheOrder() {
        let app = launch("-goals-fixture-fails")
        handle(1, app).press(forDuration: 0, thenDragTo: handle(3, app))
        XCTAssertTrue(
            app.staticTexts["Could not reorder the goals. Please try again."].waitForExistence(timeout: 10))
        expectOrder([1, 2, 3, 4, 5, 6], app)
    }
}
