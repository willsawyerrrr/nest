import Foundation
import OpenTelemetryApi

/// Response body of the `intent-summary` edge function.
struct IntentSummary: Decodable, Sendable {
    let fortnightlyAfterSavingCents: Int
    /// The household's pay cycle, absent from a server that states only fortnights.
    var cadence: PlanPeriod?
    /// The buffer over one pay cycle.
    var afterSavingCents: Int?

    /// The buffer over the household's pay cycle, else over a fortnight.
    var buffer: CycleAmount {
        CycleAmount(
            cents: afterSavingCents, cadence: cadence, fortnightlyCents: fortnightlyAfterSavingCents)
    }
}

/// An amount and the pay cycle it is for.
struct CycleAmount: Sendable, Equatable {
    let cents: Int
    let cadence: PlanPeriod

    /// Falls back to the fortnightly amount unless both cycle values are present.
    init(cents: Int?, cadence: PlanPeriod?, fortnightlyCents: Int) {
        if let cents, let cadence {
            self.cents = cents
            self.cadence = cadence
        } else {
            self.cents = fortnightlyCents
            self.cadence = .fortnightly
        }
    }
}

enum BufferServiceError: Error {
    case http(status: Int)
}

/// Calls the `intent-summary` edge function with a caller access token and
/// returns the household's after-saving buffer over its pay cycle.
///
/// The transport is injected so tests can stub the network.
struct BufferService: Sendable {
    var send: @Sendable (_ request: URLRequest) async throws -> (Data, URLResponse)

    static let live = BufferService { try await URLSession.shared.tracedData(for: $0) }

    func buffer(accessToken: String) async throws -> CycleAmount {
        var request = URLRequest(
            url: SupabaseConfig.url.appendingPathComponent("functions/v1/intent-summary")
        )
        request.httpMethod = "POST"
        request.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization")
        request.setValue(SupabaseConfig.anonKey, forHTTPHeaderField: "apikey")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = Data("{}".utf8)

        let (data, response) = try await send(request)
        if let http = response as? HTTPURLResponse, !(200..<300).contains(http.statusCode) {
            throw BufferServiceError.http(status: http.statusCode)
        }
        return try JSONDecoder().decode(IntentSummary.self, from: data).buffer
    }
}

/// Turns a signed buffer into one spoken sentence.
enum BufferPhrasing {
    static func spokenSummary(_ buffer: CycleAmount) -> String {
        let amount = currency(abs(buffer.cents))
        let cadence = buffer.cadence.adjective
        if buffer.cents < 0 {
            return "Your \(cadence) plan is over budget by \(amount) after saving."
        }
        return "Your \(cadence) buffer is \(amount) after saving."
    }

    static func currency(_ cents: Int) -> String {
        let formatter = NumberFormatter()
        formatter.numberStyle = .currency
        formatter.locale = Locale(identifier: "en_AU")
        let dollars = Decimal(cents) / 100
        return formatter.string(from: dollars as NSDecimalNumber) ?? "$\(dollars)"
    }
}

/// Full spoken response for the buffer query, resolving the access token and
/// mapping every failure to a useful sentence. Both dependencies are injected
/// so `perform()` stays a thin shell over testable code.
func bufferQuerySpokenResponse(
    accessToken: @Sendable () async throws -> String,
    service: BufferService
) async -> String {
    let token: String
    do {
        token = try await accessToken()
    } catch {
        Log.intents.warning("Intent run while signed out", attributes: ["intent.service": .string("buffer")])
        return "Open Nest and sign in to check your buffer."
    }

    do {
        return BufferPhrasing.spokenSummary(try await service.buffer(accessToken: token))
    } catch BufferServiceError.http(status: 401) {
        Log.intents.warning("Intent session rejected", attributes: ["intent.service": .string("buffer")])
        return "Open Nest and sign in to check your buffer."
    } catch {
        Log.intents.failure("Intent request failed", error, attributes: ["intent.service": .string("buffer")])
        return "Couldn't reach Nest just now. Try again in a moment."
    }
}
