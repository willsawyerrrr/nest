import Foundation
import Testing

@testable import Nest

private enum Fixture {
    static let json = """
        {"configured":true,"available":[\
        {"type":"feat","scope":null,"description":"Newer","date":"2026-11-11T00:00:00Z","sha":"d"}],"implemented":[\
        {"type":"feat","scope":"ios","description":"Goals are now native","date":"2026-11-10T03:00:00Z","sha":"b"},\
        {"type":"fix","scope":null,"description":"Fix a bug","date":"2026-02-28T23:30:00Z","sha":"a"},\
        {"type":"perf","scope":null,"description":"Faster","date":"2026-01-02T00:00:00Z","sha":"c"}],\
        "inProgress":[{"type":"feat","scope":null,"description":"Wishlist","number":7,"url":"https://x/7"}]}
        """

    static let changelog = try! JSONDecoder().decode(Changelog.self, from: Data(json.utf8))
}

@Suite struct ChangelogDecodingTests {
    @Test func decodesEntriesKeepingTheServerOrder() {
        #expect(Fixture.changelog.implemented.map(\.sha) == ["b", "a", "c"])
        #expect(Fixture.changelog.inProgress.map(\.number) == [7])
        #expect(Fixture.changelog.implemented[0].scope == "ios")
    }

    @Test func onlyAnAvailableFeatureCountsAsNew() {
        func changelog(_ types: [String]) -> Changelog {
            let entries = types.map {
                ImplementedEntry(type: $0, scope: nil, description: $0, date: "2026-01-01", sha: $0)
            }
            return Changelog(
                configured: true, available: entries, implemented: Fixture.changelog.implemented,
                inProgress: Fixture.changelog.inProgress)
        }
        #expect(changelog(["fix", "feat"]).hasNewFeature)
        #expect(!changelog(["fix", "perf"]).hasNewFeature)
        #expect(!changelog([]).hasNewFeature)
    }

    @Test func missingAvailableDecodesEmpty() throws {
        let body = #"{"configured":false,"implemented":[],"inProgress":[]}"#
        let changelog = try JSONDecoder().decode(Changelog.self, from: Data(body.utf8))
        #expect(!changelog.configured)
        #expect(changelog.available.isEmpty)
    }
}

@Suite struct RunningBuildTests {
    private let sha = "0e227dc6b9c5cc4bc63f4ca687f938e612d181c4"

    @Test func readsOnlyAFullCommitSHA() {
        #expect(RunningBuild.commitSHA(sha) == sha)
        for value in [nil, "", "${GITHUB_SHA}", "0e227dc", sha + "0", "main"] {
            #expect(RunningBuild.commitSHA(value) == nil)
        }
    }

    @Test func encodesTheFunctionsRequestBody() throws {
        func body(_ build: RunningBuild) throws -> [String: String] {
            try JSONDecoder().decode([String: String].self, from: JSONEncoder().encode(build))
        }
        #expect(
            try body(RunningBuild(sha: sha, channel: .testflight)) == ["sha": sha, "channel": "testflight"])
        #expect(try body(RunningBuild(sha: nil, channel: .homebrew)) == ["channel": "homebrew"])
    }

    @Test func theInfoPlistCarriesTheCommitKey() {
        #expect(Bundle.main.object(forInfoDictionaryKey: "GitCommitSHA") is String)
    }
}

@Suite struct WhatsNewPresentationTests {
    private func presentation(_ channel: UpdateChannel = .testflight, available: Int = 1)
        -> WhatsNewPresentation
    {
        let entries = (0..<available).map {
            ImplementedEntry(type: "fix", scope: nil, description: "New", date: "2026-11-11", sha: "n\($0)")
        }
        return WhatsNewPresentation(
            changelog: Changelog(
                configured: true, available: entries, implemented: Fixture.changelog.implemented,
                inProgress: Fixture.changelog.inProgress),
            channel: channel)
    }

    @Test func rowsCarryEmojiAndDatesInOrder() {
        let rows = presentation().implemented
        #expect(rows.map(\.emoji) == ["🚀", "🛠️", "⚡"])
        #expect(rows.map(\.emojiLabel) == ["Feature", "Fix", "Improvement"])
        #expect(rows.map(\.date) == ["10 Nov 2026", "28 Feb 2026", "2 Jan 2026"])
    }

    @Test func inProgressRowsHaveNoDate() {
        let rows = presentation().inProgress
        #expect(rows.map(\.description) == ["Wishlist"])
        #expect(rows[0].date == nil)
    }

    @Test func updateCopyFollowsTheChannel() {
        let testflight = presentation(.testflight)
        #expect(
            testflight.updateMessage
                == "A newer version of the app is ready. Update in TestFlight to get this change.")
        #expect(testflight.updateLink == URL(string: "https://testflight.apple.com/v1/app/6818940570"))
        #expect(testflight.upgradeCommand == nil)
        #expect(testflight.available.map(\.id) == ["n0"])

        let brew = presentation(.homebrew, available: 2)
        #expect(
            brew.updateMessage
                == "A newer version of the app is ready. Run this in Terminal to get these 2 changes.")
        #expect(brew.upgradeCommand == "brew upgrade --cask willsawyerrrr/tap/nest")
        #expect(brew.updateLink == nil)
    }

    @Test func nothingAvailableOffersNoUpdate() {
        #expect(presentation(available: 0).updateMessage == nil)
    }

    @Test func unknownTypesGetNoEmoji() {
        let entry = ImplementedEntry(type: "docs", scope: nil, description: "d", date: "2026-01-01", sha: "z")
        let changelog = Changelog(configured: true, implemented: [entry], inProgress: [])
        let rows = WhatsNewPresentation(changelog: changelog).implemented
        #expect(rows[0].emoji == nil)
    }
}

@MainActor
@Suite struct WhatsNewViewModelTests {
    @Test func loadsTheChangelog() async {
        let model = WhatsNewViewModel(changelog: ChangelogSource { Fixture.changelog })
        await model.load()
        #expect(model.state.value == Fixture.changelog)
    }

    @Test func aFailedChangelogFails() async {
        let model = WhatsNewViewModel(changelog: ChangelogSource { throw NestError(.server) })
        await model.load()
        guard case .failed(let error) = model.state else {
            Issue.record("not failed")
            return
        }
        #expect(error == NestError(.server))
    }

    @Test func aFailedRefreshKeepsTheShownChangelog() async {
        let calls = Counter()
        let model = WhatsNewViewModel(
            changelog: ChangelogSource {
                if calls.next() > 1 { throw NestError(.offline) }
                return Fixture.changelog
            })
        await model.load()
        await model.load()
        guard case .loaded(let shown, _, let refreshError) = model.state else {
            Issue.record("not loaded")
            return
        }
        #expect(shown == Fixture.changelog)
        #expect(refreshError == NestError(.offline))
        #expect(model.hasNewFeature)
    }

    @Test func aFailedCheckShowsNoDotAndIsRetried() async {
        let calls = Counter()
        let model = WhatsNewViewModel(
            changelog: ChangelogSource {
                if calls.next() == 1 { throw NestError(.offline) }
                return Fixture.changelog
            })
        #expect(!model.hasNewFeature)
        await model.check()
        #expect(!model.hasNewFeature)
        await model.check()
        #expect(model.hasNewFeature)
    }

    @Test func aCheckReloadsOnlyAfterTenMinutes() async {
        let calls = Counter()
        let clock = Clock()
        let model = WhatsNewViewModel(
            changelog: ChangelogSource {
                _ = calls.next()
                return Fixture.changelog
            }, now: { clock.now })
        await model.check()
        clock.advance(599)
        await model.check()
        #expect(calls.value == 1)
        clock.advance(1)
        await model.check()
        #expect(calls.value == 2)
    }
}

private final class Clock: @unchecked Sendable {
    private let lock = NSLock()
    private var date = Date(timeIntervalSince1970: 0)
    var now: Date { lock.withLock { date } }
    func advance(_ seconds: TimeInterval) { lock.withLock { date += seconds } }
}

private final class Counter: @unchecked Sendable {
    private let lock = NSLock()
    private var count = 0
    var value: Int { lock.withLock { count } }
    func next() -> Int { lock.withLock { count += 1; return count } }
}
