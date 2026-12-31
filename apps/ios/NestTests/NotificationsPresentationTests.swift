import Foundation
import Testing

@testable import Nest

@Suite struct NotificationsPresentationTests {
    private func preference(_ trigger: NotificationTrigger, enabled: Bool, thresholdCents: Int? = nil)
        -> NotificationPreference
    {
        NotificationPreference(
            createdAt: "", enabled: enabled, householdId: "h", id: "p-\(trigger.rawValue)",
            memberId: "m", thresholdCents: thresholdCents, trigger: trigger, updatedAt: "")
    }

    private func result(
        devices: Int, sent: Int, pruned: Int = 0, failed: Int = 0,
        failures: [PushTestResult.Failure]? = nil
    ) -> PushTestResult {
        PushTestResult(
            devices: devices, sent: sent, pruned: pruned, failed: failed, failures: failures)
    }

    @Test func listsNineTriggersInOrderWithoutUpDisconnected() {
        let rows = NotificationsPresentation.toggles(for: [])
        #expect(
            rows.map(\.trigger) == [
                .bufferNegative, .paySplitChange, .goalEtaSlipped, .temporaryItemExpiring, .fyBoundary,
                .giftPurchaseUnassigned, .giftCandidateNew, .transactionReview,
                .accountBalanceLow,
            ])
        #expect(rows.first?.label == "Buffer goes negative")
    }

    @Test func anAbsentRowMeansOnExceptForTheOptInTransactionReview() {
        let rows = NotificationsPresentation.toggles(for: [])
        #expect(rows.filter { $0.trigger != .transactionReview }.allSatisfy { $0.enabled })
        #expect(rows.first { $0.trigger == .transactionReview }?.enabled == false)
        let optedIn = NotificationsPresentation.toggles(for: [preference(.transactionReview, enabled: true)])
        #expect(optedIn.first { $0.trigger == .transactionReview }?.enabled == true)
    }

    @Test func aStoredChoiceAppliesAndAnOverrideWins() {
        let stored = [preference(.fyBoundary, enabled: false)]
        let rows = NotificationsPresentation.toggles(for: stored)
        #expect(rows.first { $0.trigger == .fyBoundary }?.enabled == false)
        let overridden = NotificationsPresentation.toggles(for: stored, overrides: [.fyBoundary: true])
        #expect(overridden.first { $0.trigger == .fyBoundary }?.enabled == true)
    }

    private func threshold(_ rows: [NotificationToggleRow]) -> Int? {
        rows.first { $0.trigger == .accountBalanceLow }?.thresholdCents
    }

    @Test func theThresholdIsTheStoredOneOrTheDefault() {
        let rows = NotificationsPresentation.toggles(for: [])
        #expect(threshold(rows) == 100_00)
        #expect(rows.filter { $0.thresholdCents != nil }.map(\.trigger) == [.accountBalanceLow])
        #expect(
            threshold(NotificationsPresentation.toggles(for: [preference(.accountBalanceLow, enabled: true)]))
                == 100_00)
        let stored = [preference(.accountBalanceLow, enabled: true, thresholdCents: 250_00)]
        #expect(threshold(NotificationsPresentation.toggles(for: stored)) == 250_00)
        #expect(threshold(NotificationsPresentation.toggles(for: stored, pendingThreshold: 50_00)) == 50_00)
    }

    @Test func theThresholdShowsOnlyWhileTheTriggerIsOn() {
        let off = [preference(.accountBalanceLow, enabled: false, thresholdCents: 250_00)]
        #expect(threshold(NotificationsPresentation.toggles(for: off)) == nil)
        #expect(
            threshold(NotificationsPresentation.toggles(for: off, overrides: [.accountBalanceLow: true]))
                == 250_00)
    }

    @Test func onlyANewPositiveAmountIsAThresholdToSave() {
        #expect(NotificationsPresentation.newThreshold("$1,250.50", current: 100_00) == 1_250_50)
        for text in ["", " ", "0", "0.00", "-5", "abc", "100", "100.00"] {
            #expect(NotificationsPresentation.newThreshold(text, current: 100_00) == nil, "\(text)")
        }
    }

    @Test func describesNoDevices() {
        #expect(
            NotificationsPresentation.describe(result(devices: 0, sent: 0))
                == "No devices are registered for notifications.")
    }

    @Test func describesASend() {
        #expect(NotificationsPresentation.describe(result(devices: 1, sent: 1)) == "Sent to 1 device.")
        #expect(NotificationsPresentation.describe(result(devices: 2, sent: 2)) == "Sent to 2 devices.")
    }

    @Test func describesPrunedAndFailedDevices() {
        let text = NotificationsPresentation.describe(
            result(
                devices: 4, sent: 0, pruned: 1, failed: 2,
                failures: [
                    .init(channel: "apns", reason: "Unregistered"),
                    .init(channel: "apns", reason: "Unregistered"),
                    .init(channel: "web", reason: "Gone"),
                ]))
        #expect(
            text
                == "Reached no devices. Removed 1 device that had unsubscribed. Could not reach 2 devices (Unregistered, Gone)."
        )
    }

    @Test func describesFailuresWithoutReasons() {
        #expect(
            NotificationsPresentation.describe(result(devices: 2, sent: 1, failed: 1))
                == "Sent to 1 device. Could not reach 1 device.")
    }
}
