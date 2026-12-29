import Foundation

/// How the app is distributed, sent to the `changelog` edge function so it can tell
/// which build is the newest published one.
enum UpdateChannel: String, Encodable, Sendable {
    /// The iOS app.
    case testflight
    /// The native macOS app, installed from the `willsawyerrrr/tap` cask.
    case homebrew

    static var current: UpdateChannel {
        #if os(macOS)
            .homebrew
        #else
            .testflight
        #endif
    }

    /// The command that upgrades the Homebrew install.
    static let upgradeCommand = "brew upgrade --cask willsawyerrrr/tap/nest"

    /// Nest's page in the TestFlight app, by its App Store Connect ID.
    static let testFlightURL = URL(string: "https://testflight.apple.com/v1/app/6818940570")!
}

/// The build this app is, as the `changelog` edge function's request body.
struct RunningBuild: Encodable, Equatable, Sendable {
    /// The commit the app was built from; `nil` for a local build.
    let sha: String?
    let channel: UpdateChannel

    static var current: RunningBuild {
        RunningBuild(
            sha: commitSHA(Bundle.main.object(forInfoDictionaryKey: "GitCommitSHA") as? String),
            channel: .current)
    }

    /// `value` when it is a full commit SHA. `xcodegen generate` leaves its literal
    /// `${GITHUB_SHA}` placeholder when the environment has none.
    static func commitSHA(_ value: String?) -> String? {
        guard let value, value.wholeMatch(of: /[0-9a-f]{40}/) != nil else { return nil }
        return value
    }
}
