import Foundation
import OpenTelemetryApi

extension Log {
    static let auth = Log(category: "auth")
    static let sync = Log(category: "sync")
    static let notifications = Log(category: "notifications")
    static let intents = Log(category: "intents")
    static let share = Log(category: "share")

    /// Logs `error` at error severity with only fields safe to export: a `NestError`'s
    /// `logAttributes`, else the error's type, domain and code, never its message.
    /// A cancellation is not a failure, and is skipped.
    func failure(_ message: String, _ error: any Error, attributes: Attributes = [:]) {
        guard !(error is CancellationError) else { return }
        self.error(message, attributes: attributes.merging(Self.safeAttributes(error)) { current, _ in current })
    }

    static func safeAttributes(_ error: any Error) -> Attributes {
        if let error = error as? NestError { return error.logAttributes }
        let bridged = error as NSError
        return [
            "exception.type": .string(String(reflecting: type(of: error))),
            "error.domain": .string(bridged.domain),
            "error.code": .int(bridged.code),
        ]
    }
}

extension NestError {
    /// The failure's diagnostic fields, safe to log: never an upstream body or message.
    var logAttributes: Log.Attributes {
        var attributes: Log.Attributes = ["error.code": .string(code.rawValue)]
        if let status { attributes["http.response.status_code"] = .int(status) }
        if let upstreamCode { attributes["error.upstream_code"] = .string(upstreamCode) }
        if let refusal { attributes["error.refusal"] = .string(refusal) }
        return attributes
    }
}
