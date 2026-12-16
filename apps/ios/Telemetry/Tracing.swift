import Foundation
import OpenTelemetryApi

extension Telemetry {
  /// Runs `operation` inside a span that is current for its logs, child spans and `injectTraceContext()`.
  ///
  /// Ends the span when `operation` returns, recording a thrown error as an exception event, the error status and
  /// `error.type`, from the error's `exportType`, `exportDescription` and `exportErrorType` only.
  public nonisolated(nonsending) static func withSpan<T>(
    _ name: String,
    kind: SpanKind = .internal,
    attributes: Log.Attributes = [:],
    _ operation: nonisolated(nonsending) (any Span) async throws -> T
  ) async rethrows -> T {
    let span = startSpan(name, kind, attributes)
    defer { span.end() }
    do {
      return try await $spanContext.withValue(span.context, operation: { try await operation(span) })
    } catch {
      record(error, on: span)
      throw error
    }
  }

  /// Synchronous `withSpan(_:kind:attributes:_:)`.
  public static func withSpan<T>(
    _ name: String,
    kind: SpanKind = .internal,
    attributes: Log.Attributes = [:],
    _ operation: (any Span) throws -> T
  ) rethrows -> T {
    let span = startSpan(name, kind, attributes)
    defer { span.end() }
    do {
      return try $spanContext.withValue(span.context) { try operation(span) }
    } catch {
      record(error, on: span)
      throw error
    }
  }

  static func startSpan(_ name: String, _ kind: SpanKind, _ attributes: Log.Attributes) -> any Span {
    let builder = OpenTelemetry.instance.tracerProvider
      .get(instrumentationName: Bundle.main.bundleIdentifier ?? "app")
      .spanBuilder(spanName: name)
      .setSpanKind(spanKind: kind)
    if let parent = spanContext {
      builder.setParent(parent)
    }
    for (key, value) in attributes {
      builder.setAttribute(key: key, value: value)
    }
    return builder.startSpan()
  }

  /// Records `error` on `span` as an exception event, the error status and `error.type`, carrying only its
  /// `exportType`, `exportDescription` and `exportErrorType`.
  static func record(_ error: any Error, on span: any Span) {
    let description = error.exportDescription
    span.recordException(ExportedException(type: error.exportType, message: description))
    span.setAttribute(key: "error.type", value: error.exportErrorType)
    span.status = .error(description: description)
  }

  private struct ExportedException: SpanException {
    let type: String
    let message: String?
    var stackTrace: [String]? { nil }
  }
}

extension URLRequest {
  /// Adds the `traceparent` header for the current span, so the server continues its trace.
  public mutating func injectTraceContext() {
    guard let context = Telemetry.spanContext, context.isValid else { return }
    var headers: [String: String] = [:]
    W3CTraceContextPropagator().inject(spanContext: context, carrier: &headers, setter: HeaderSetter())
    for (field, value) in headers {
      setValue(value, forHTTPHeaderField: field)
    }
  }

  private struct HeaderSetter: Setter {
    func set(carrier: inout [String: String], key: String, value: String) {
      carrier[key] = value
    }
  }
}

extension URLSession {
  /// `data(for:)` inside a client span whose `traceparent` the request carries; a 5xx status sets the error status
  /// and `error.type` to the status code.
  public func tracedData(for request: URLRequest) async throws -> (Data, URLResponse) {
    let method = request.httpMethod ?? "GET"
    var attributes: Log.Attributes = ["http.request.method": .string(method)]
    if let host = request.url?.host() {
      attributes["server.address"] = .string(host)
    }
    return try await Telemetry.withSpan(method, kind: .client, attributes: attributes) { span in
      var request = request
      request.injectTraceContext()
      let (data, response) = try await data(for: request)
      if let status = (response as? HTTPURLResponse)?.statusCode {
        span.setAttribute(key: "http.response.status_code", value: status)
        if status >= 500 {
          span.setAttribute(key: "error.type", value: String(status))
          span.status = .error(description: "HTTP \(status)")
        }
      }
      return (data, response)
    }
  }
}
