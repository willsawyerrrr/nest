import SwiftUI

/// The Up app, where the goals Up manages are changed.
enum UpApp {
    /// Opens the app itself: Up documents no link to one saver.
    static let url = URL(string: "up://")!
    static let appStoreURL = URL(
        string: "https://apps.apple.com/au/app/up-simplify-money/id1350717115")!
}

/// Opens Up, or its App Store page where the app is not installed. The Mac has no
/// Up app, so it points to the phone.
struct OpenUpLink: View {
    #if os(iOS)
        @Environment(\.openURL) private var openURL
    #endif

    var body: some View {
        #if os(iOS)
            Button("Open Up") {
                openURL(UpApp.url) { opened in
                    if !opened { openURL(UpApp.appStoreURL) }
                }
            }
            .buttonStyle(GoalPrimaryButtonStyle(primary: false))
        #else
            Text("Make changes in the Up app on your phone.")
                .font(.system(size: 12)).foregroundStyle(NestColor.dimmedText)
        #endif
    }
}
