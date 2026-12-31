#if DEBUG
    import SwiftUI

    /// Onboarding and then the Summary over an in-memory user with no household, shown when
    /// the app launches with `-onboarding-fixture`, for UI tests.
    enum OnboardingFixture {
        static let isRequested = ProcessInfo.processInfo.arguments.contains("-onboarding-fixture")

        private actor Server {
            private var household: Data?

            func respond(to request: URLRequest) -> (Data, Int) {
                let stamp = "2026-01-01T00:00:00Z"
                let empty = Data("[]".utf8)
                switch request.url!.lastPathComponent {
                case "create_household":
                    let body =
                        (try? JSONSerialization.jsonObject(with: request.httpBody ?? Data()))
                        as? [String: Any]
                    household = try? JSONSerialization.data(withJSONObject: [
                        [
                            "id": "h", "name": body?["p_name"] ?? "", "timezone": "Australia/Sydney",
                            "created_at": stamp, "updated_at": stamp,
                        ]
                    ])
                    return (Data(#""h""#.utf8), 200)
                case "join_household": return (Data(#"{"code":"P0001"}"#.utf8), 400)
                case "households": return (household ?? empty, 200)
                case "members" where household != nil:
                    let member = """
                        [{"household_id":"h","created_at":"\(stamp)","updated_at":"\(stamp)",\
                        "id":"m1","name":"Ada","user_id":"u-m1"}]
                        """
                    return (Data(member.utf8), 200)
                default: return (empty, 200)
                }
            }
        }

        struct Screen: View {
            @State private var data = OnboardingFixture.data()
            @State private var generation = 0

            var body: some View {
                HouseholdGate(
                    model: HouseholdGateModel(data: data, signOut: {}),
                    onHousehold: { generation += 1 }
                ) {
                    NavigationStack { SummaryScreen(model: SummaryViewModel(data: data)) }
                }
                .id(generation)
            }
        }

        private static func data() -> NestData {
            let server = Server()
            let api = SupabaseAPI(
                baseURL: URL(string: "https://fixture.invalid")!, anonKey: "", accessToken: { "" },
                send: { request in
                    let (body, status) = await server.respond(to: request)
                    return (
                        body,
                        HTTPURLResponse(
                            url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!
                    )
                })
            let cache = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
            return NestData(api: api, cache: RowCache(directory: cache), userID: { "u-m1" })
        }
    }
#endif
