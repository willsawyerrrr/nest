#if DEBUG
    import SwiftUI

    /// The Goals screen over an in-memory household of six Up-managed goals with no queue
    /// position, shown when the app launches with `-goals-fixture`, for UI tests.
    /// `-goals-fixture-fails` refuses every write; `-goals-fixture-reached` puts Goal 2 at
    /// its target.
    enum GoalsFixture {
        private static let arguments = ProcessInfo.processInfo.arguments
        static let isRequested = arguments.contains("-goals-fixture")
        private static let reached = arguments.contains("-goals-fixture-reached")

        private actor Server {
            var positions: [String: Int] = [:]
            func move(_ id: String, to position: Int?) { positions[id] = position }

            func goals() -> Data {
                let stamp = "2026-01-01T00:00:00Z"
                let rows = (1...6).map { number -> [String: Any] in
                    let id = "g\(number)"
                    return [
                        "id": id, "household_id": "goals-fixture", "created_at": stamp, "updated_at": stamp,
                        "name": "Goal \(number)", "target_amount_cents": 5_000_00,
                        "current_balance_cents": reached && number == 2 ? 5_000_00 : 1_000_00, "managed_by": "up",
                        "queue_position": positions[id] as Any? ?? NSNull(),
                    ]
                }
                return (try? JSONSerialization.data(withJSONObject: rows)) ?? Data()
            }
        }

        private static let member = """
            [{"household_id":"goals-fixture","created_at":"2026-01-01T00:00:00Z",\
            "updated_at":"2026-01-01T00:00:00Z","id":"m1","name":"Ada","user_id":"u-m1"}]
            """

        @MainActor static func screen() -> some View {
            let server = Server()
            let fails = arguments.contains("-goals-fixture-fails")
            let api = SupabaseAPI(
                baseURL: URL(string: "https://fixture.invalid")!, anonKey: "", accessToken: { "" },
                send: { request in
                    let url = request.url!
                    let refused = request.httpMethod == "PATCH" && fails
                    if request.httpMethod == "PATCH", !fails,
                        let filter = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?
                            .first(where: { $0.name == "id" })?.value,
                        let body = try? JSONSerialization.jsonObject(with: request.httpBody ?? Data())
                            as? [String: Any]
                    {
                        await server.move(
                            String(filter.dropFirst("eq.".count)), to: body["queue_position"] as? Int)
                    }
                    let data =
                        switch url.lastPathComponent {
                        case "savings_goal": await server.goals()
                        case "members": Data(member.utf8)
                        default: Data("[]".utf8)
                        }
                    return (
                        data,
                        HTTPURLResponse(
                            url: url, statusCode: refused ? 500 : 200, httpVersion: nil, headerFields: nil)!
                    )
                })
            let cache = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
            let data = NestData(api: api, cache: RowCache(directory: cache), userID: { "u-m1" })
            return NavigationStack { GoalsScreen(model: GoalsViewModel(data: data)) }
                .background(NestColor.background)
        }
    }
#endif
