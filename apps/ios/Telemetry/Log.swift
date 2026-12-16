import CloudKit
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

  /// Logs at error severity, adding `exception.type` and `exception.message` (`exportDescription`) when `error`
  /// is given.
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
      "exception.type": .string(error.exportType),
      "exception.message": .string(error.exportDescription),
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

/// An error whose `safeDescription` telemetry exports in place of its domain and code.
public protocol SafelyDescribedError: Error {
  /// Text safe to export: never personal data, identifiers, URLs, tokens or server messages.
  var safeDescription: String { get }
}

extension Error {
  /// The error's type, also for an error bridged to `NSError`: the Swift type for a known Apple domain (e.g.
  /// `CKError`, `URLError`), the domain for any other `NSError`, else the Swift type name (e.g. `MyApp.SyncError`).
  var exportType: String {
    let error = self as NSError
    if let type = knownDomainTypes[error.domain] { return type }
    if Self.self is NSError.Type { return error.domain }
    return String(reflecting: type(of: self))
  }

  /// The OpenTelemetry `error.type`, low-cardinality and never the description: `CKError.<code name>` for a
  /// `CKError`; `<exportType> <code>` for an `NSError` or a known Apple domain (e.g. `URLError -1009`); else
  /// `exportType`.
  var exportErrorType: String {
    if let error = self as? CKError { return "CKError.\(error.code.exportName)" }
    if self is any SafelyDescribedError { return exportType }
    let error = self as NSError
    guard knownDomainTypes[error.domain] != nil || Self.self is NSError.Type else { return exportType }
    return "\(exportType) \(error.code)"
  }

  /// What telemetry exports for this error, never its description or `userInfo`: `safeDescription` for a
  /// `SafelyDescribedError`; for a `CKError`, its code and partial errors' codes counted, never their item IDs
  /// (e.g. `CKError 2 partialFailure {CKError 11 unknownItem ×2}`); else `<domain> <code>`.
  var exportDescription: String {
    if let error = self as? any SafelyDescribedError { return error.safeDescription }
    guard let error = self as? CKError else {
      let error = self as NSError
      return "\(error.domain) \(error.code)"
    }
    var text = "CKError \(error.code.rawValue) \(error.code.exportName)"
    if let retryAfter = error.retryAfterSeconds { text += " retry after \(Int(retryAfter))s" }
    if error.code == .partialFailure, let failures = error.partialErrorsByItemID {
      let counts = Dictionary(grouping: failures.values.map(\.exportDescription), by: \.self)
      text += " {" + counts.keys.sorted().map { "\($0) ×\(counts[$0]!.count)" }.joined(separator: "; ") + "}"
    }
    return text
  }
}

/// Swift types of Apple error domains, which `NSError` bridging otherwise hides.
private let knownDomainTypes = [
  CKErrorDomain: "CKError",
  NSURLErrorDomain: "URLError",
  NSCocoaErrorDomain: "CocoaError",
  NSPOSIXErrorDomain: "POSIXError",
  "com.apple.healthkit": "HKError",
  "CBErrorDomain": "CBError",
  "CBATTErrorDomain": "CBATTError",
]

extension CKError.Code {
  fileprivate var exportName: String {
    switch self {
    case .internalError: "internalError"
    case .partialFailure: "partialFailure"
    case .networkUnavailable: "networkUnavailable"
    case .networkFailure: "networkFailure"
    case .badContainer: "badContainer"
    case .serviceUnavailable: "serviceUnavailable"
    case .requestRateLimited: "requestRateLimited"
    case .missingEntitlement: "missingEntitlement"
    case .notAuthenticated: "notAuthenticated"
    case .permissionFailure: "permissionFailure"
    case .unknownItem: "unknownItem"
    case .invalidArguments: "invalidArguments"
    case .serverRecordChanged: "serverRecordChanged"
    case .serverRejectedRequest: "serverRejectedRequest"
    case .assetFileNotFound: "assetFileNotFound"
    case .assetFileModified: "assetFileModified"
    case .incompatibleVersion: "incompatibleVersion"
    case .constraintViolation: "constraintViolation"
    case .operationCancelled: "operationCancelled"
    case .changeTokenExpired: "changeTokenExpired"
    case .batchRequestFailed: "batchRequestFailed"
    case .zoneBusy: "zoneBusy"
    case .badDatabase: "badDatabase"
    case .quotaExceeded: "quotaExceeded"
    case .zoneNotFound: "zoneNotFound"
    case .limitExceeded: "limitExceeded"
    case .userDeletedZone: "userDeletedZone"
    case .tooManyParticipants: "tooManyParticipants"
    case .alreadyShared: "alreadyShared"
    case .referenceViolation: "referenceViolation"
    case .managedAccountRestricted: "managedAccountRestricted"
    case .participantMayNeedVerification: "participantMayNeedVerification"
    case .serverResponseLost: "serverResponseLost"
    case .assetNotAvailable: "assetNotAvailable"
    case .accountTemporarilyUnavailable: "accountTemporarilyUnavailable"
    default: "code\(rawValue)"
    }
  }
}
