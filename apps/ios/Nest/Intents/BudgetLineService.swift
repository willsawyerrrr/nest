import Foundation
import OpenTelemetryApi

/// The matched budget line in the `budget-line` response.
struct BudgetLineMatch: Decodable, Sendable, Equatable {
    let id: String
    let name: String
    let amountCents: Int
    let frequency: String
    let intervalCount: Int?
    let fortnightlyCents: Int
    let annualCents: Int
}

/// Response body of the `budget-line` edge function: the best name match (or
/// `nil`), every budget line with its amounts, and every name so a miss can say
/// what exists.
struct BudgetLineResponse: Decodable, Sendable {
    let match: BudgetLineMatch?
    let lines: [BudgetLineMatch]
    let names: [String]
}

enum BudgetLineServiceError: Error {
    case http(status: Int)
}

/// Calls the `budget-line` edge function with a caller access token and the
/// spoken query. The transport is injected so tests can stub the network.
struct BudgetLineService: Sendable {
    var send: @Sendable (_ request: URLRequest) async throws -> (Data, URLResponse)

    static let live = BudgetLineService { try await URLSession.shared.tracedData(for: $0) }

    func lookUp(query: String, accessToken: String) async throws -> BudgetLineResponse {
        var request = URLRequest(
            url: SupabaseConfig.url.appendingPathComponent("functions/v1/budget-line")
        )
        request.httpMethod = "POST"
        request.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization")
        request.setValue(SupabaseConfig.anonKey, forHTTPHeaderField: "apikey")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(["query": query])

        let (data, response) = try await send(request)
        if let http = response as? HTTPURLResponse, !(200..<300).contains(http.statusCode) {
            throw BudgetLineServiceError.http(status: http.statusCode)
        }
        return try JSONDecoder().decode(BudgetLineResponse.self, from: data)
    }
}

/// What loading the household's budget lines yielded.
enum BudgetLineLoad: Sendable {
    case lines([BudgetLineMatch])
    case signedOut
    case unreachable
}

/// Resolves the access token and loads every budget line, folding each failure
/// into a case. Both dependencies are injected so callers stay thin shells over
/// testable code.
func budgetLineLoad(
    accessToken: @Sendable () async throws -> String,
    service: BudgetLineService
) async -> BudgetLineLoad {
    let token: String
    do {
        token = try await accessToken()
    } catch {
        Log.intents.warning(
            "Intent run while signed out", attributes: ["intent.service": .string("budget_line")])
        return .signedOut
    }

    do {
        return .lines(try await service.lookUp(query: "", accessToken: token).lines)
    } catch BudgetLineServiceError.http(status: 401) {
        Log.intents.warning("Intent session rejected", attributes: ["intent.service": .string("budget_line")])
        return .signedOut
    } catch {
        Log.intents.failure(
            "Intent request failed", error, attributes: ["intent.service": .string("budget_line")])
        return .unreachable
    }
}

/// Turns a `budget-line` response into one spoken sentence.
enum BudgetLinePhrasing {
    /// A planned amount in its own cadence: "$200.00 per week", "$50.00 per
    /// fortnight", "$300.00 every 26 weeks".
    static func perPeriod(amountCents: Int, frequency: String, intervalCount: Int?) -> String {
        "\(BufferPhrasing.currency(amountCents)) \(cadence(frequency: frequency, intervalCount: intervalCount))"
    }

    /// A cadence on its own: "per week", "twice a year", "every 4 weeks". An
    /// unknown frequency, or an interval one without a count, reads as a fixed
    /// cadence.
    static func cadence(frequency: String, intervalCount: Int?) -> String {
        switch frequency {
        case "weekly": return "per week"
        case "fortnightly": return "per fortnight"
        case "monthly": return "per month"
        case "quarterly": return "per quarter"
        case "biannual": return "twice a year"
        case "annual": return "per year"
        case "every_n_weeks": return everyN(intervalCount, unit: "week") ?? "per fortnight"
        case "every_n_months": return everyN(intervalCount, unit: "month") ?? "per month"
        default: return "per fortnight"
        }
    }

    /// "every week" / "every 4 weeks", or `nil` for an absent or non-positive count.
    private static func everyN(_ count: Int?, unit: String) -> String? {
        guard let count, count >= 1 else { return nil }
        return count == 1 ? "every \(unit)" : "every \(count) \(unit)s"
    }

    static func spokenSummary(_ response: BudgetLineResponse, query: String) -> String {
        guard let match = response.match else {
            if response.names.isEmpty {
                return "You haven't set up any budget lines yet."
            }
            return "I couldn't find a budget for \(query). "
                + "You have: \(response.names.joined(separator: ", "))."
        }

        let figure = perPeriod(
            amountCents: match.amountCents,
            frequency: match.frequency,
            intervalCount: match.intervalCount
        )
        return "You've budgeted \(figure) for \(match.name)."
    }
}

/// Full spoken response for the budget query, resolving the access token and
/// mapping every failure to a useful sentence. Both dependencies are injected
/// so `perform()` stays a thin shell over testable code.
func budgetLineSpokenResponse(
    query: String,
    accessToken: @Sendable () async throws -> String,
    service: BudgetLineService
) async -> String {
    let token: String
    do {
        token = try await accessToken()
    } catch {
        Log.intents.warning(
            "Intent run while signed out", attributes: ["intent.service": .string("budget_line")])
        return "Open Nest and sign in to check your budget."
    }

    do {
        let response = try await service.lookUp(query: query, accessToken: token)
        return BudgetLinePhrasing.spokenSummary(response, query: query)
    } catch BudgetLineServiceError.http(status: 401) {
        Log.intents.warning("Intent session rejected", attributes: ["intent.service": .string("budget_line")])
        return "Open Nest and sign in to check your budget."
    } catch {
        Log.intents.failure(
            "Intent request failed", error, attributes: ["intent.service": .string("budget_line")])
        return "Couldn't reach Nest just now. Try again in a moment."
    }
}
