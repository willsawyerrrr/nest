import Foundation
import OpenTelemetryApi
import os

/// Logger writing to `os.Logger` (subsystem: the bundle identifier) and, once `Telemetry` is bootstrapped,
/// to OpenTelemetry with the current span's trace context.
///
/// Never log secrets, tokens, auth headers or personal data: messages are exported and marked public in `os_log`.
public struct Log: Sendable {
  public typealias Attributes = [String: AttributeValue]

  public static let app = Log(category: "app")

  public let category: String
  private let logger: os.Logger

  public init(category: String) {
    self.category = category
    logger = os.Logger(subsystem: Bundle.main.bundleIdentifier ?? "app", category: category)
  }

  public func debug(_ message: String, attributes: Attributes = [:]) {
    emit(message, attributes, .debug, .debug)
  }

  public func info(_ message: String, attributes: Attributes = [:]) {
    emit(message, attributes, .info, .info)
  }

  public func notice(_ message: String, attributes: Attributes = [:]) {
    emit(message, attributes, .default, .info2)
  }

  public func warning(_ message: String, attributes: Attributes = [:]) {
    emit(message, attributes, .error, .warn)
  }

  /// Logs at error severity, adding `exception.type` and `exception.message` when `error` is given.
  public func error(_ message: String, error: (any Error)? = nil, attributes: Attributes = [:]) {
    emit(message, attributes.merging(Self.exceptionAttributes(error)) { current, _ in current }, .error, .error)
  }

  public func fault(_ message: String, error: (any Error)? = nil, attributes: Attributes = [:]) {
    emit(message, attributes.merging(Self.exceptionAttributes(error)) { current, _ in current }, .fault, .fatal)
  }

  public static func debug(_ message: String, attributes: Attributes = [:]) {
    app.debug(message, attributes: attributes)
  }

  public static func info(_ message: String, attributes: Attributes = [:]) {
    app.info(message, attributes: attributes)
  }

  public static func notice(_ message: String, attributes: Attributes = [:]) {
    app.notice(message, attributes: attributes)
  }

  public static func warning(_ message: String, attributes: Attributes = [:]) {
    app.warning(message, attributes: attributes)
  }

  public static func error(_ message: String, error: (any Error)? = nil, attributes: Attributes = [:]) {
    app.error(message, error: error, attributes: attributes)
  }

  public static func fault(_ message: String, error: (any Error)? = nil, attributes: Attributes = [:]) {
    app.fault(message, error: error, attributes: attributes)
  }

  static func exceptionAttributes(_ error: (any Error)?) -> Attributes {
    guard let error else { return [:] }
    return [
      "exception.type": .string(String(reflecting: type(of: error))),
      "exception.message": .string(String(describing: error)),
    ]
  }

  private func emit(_ message: String, _ attributes: Attributes, _ level: OSLogType, _ severity: Severity) {
    let suffix = attributes.sorted { $0.key < $1.key }.map { " \($0.key)=\($0.value)" }.joined()
    logger.log(level: level, "\(message, privacy: .public)\(suffix, privacy: .public)")
    let builder = OpenTelemetry.instance.loggerProvider.get(instrumentationScopeName: category).logRecordBuilder()
      .setSeverity(severity)
      .setBody(.string(message))
      .setAttributes(attributes)
    if let context = Telemetry.spanContext {
      _ = builder.setSpanContext(context)
    }
    builder.emit()
  }
}
