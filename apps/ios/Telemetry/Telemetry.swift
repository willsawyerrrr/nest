import Foundation
import OpenTelemetryApi
import OpenTelemetryProtocolExporterCommon
import OpenTelemetryProtocolExporterHttp
import OpenTelemetrySdk
import Synchronization

#if canImport(UIKit)
  import UIKit
#elseif canImport(AppKit)
  import AppKit
#endif

/// OpenTelemetry logs and traces exported to the willsawyerrrr.dev telemetry relay.
///
/// Every API is safe to call before or without bootstrapping: until then, and whenever the
/// `TelemetryEndpoint` Info.plist key is empty, logs go to `os.Logger` only and spans are no-ops.
public enum Telemetry {
  static let defaultEndpoint = "https://telemetry.willsawyerrrr.dev"
  static let exportTimeout: TimeInterval = 10

  struct State: @unchecked Sendable {
    let logs: LogRecordProcessor
    let spans: SpanProcessor
    let endpoint: URL?
    let buffer: TelemetryBuffer?
  }

  static let state = Mutex<State?>(nil)
  static let uploading = Mutex(false)

  /// The span context `withSpan` makes current for its operation.
  @TaskLocal static var spanContext: SpanContext?

  /// Starts exporting from the app, and uploads records buffered by its extensions when `appGroup` is set.
  ///
  /// Flushes when the app enters the background (iOS, inside a background task) or terminates
  /// (macOS), uploads the extension buffer at launch and on every return to the foreground, and reports MetricKit
  /// diagnostics (`CrashReporting`).
  /// - Parameters:
  ///   - namespace: The repo name, e.g. `nest`; the relay rejects namespaces it does not allow-list.
  ///   - service: The component, e.g. `ios` or `macos`.
  ///   - appGroup: The App Group shared with extensions that call `bootstrapExtension`.
  @available(iOSApplicationExtension, unavailable)
  @available(macOSApplicationExtension, unavailable)
  public static func bootstrap(namespace: String, service: String, appGroup: String? = nil) {
    guard let endpoint = configuredEndpoint() else { return }
    let client = BaseHTTPClient()
    let installed = install(
      namespace: namespace,
      service: service,
      endpoint: endpoint,
      buffer: appGroup.flatMap(TelemetryBuffer.init(appGroup:)),
      logs: { BatchLogRecordProcessor(logRecordExporter: logExporter(endpoint, client)) },
      spans: { BatchSpanProcessor(spanExporter: traceExporter(endpoint, client)) }
    )
    guard installed else { return }
    observeLifecycle()
    uploadBuffer()
    #if canImport(MetricKit)
      CrashReporting.start()
    #endif
  }

  /// Starts appending the extension's records to its App Group buffer, for the host app to upload.
  /// - Parameters:
  ///   - appGroup: The App Group shared with the host app.
  ///   - namespace: The repo name, as passed to the host app's `bootstrap`.
  ///   - service: The extension, e.g. `ios-widget`.
  public static func bootstrapExtension(appGroup: String, namespace: String, service: String) {
    guard configuredEndpoint() != nil, let buffer = TelemetryBuffer(appGroup: appGroup) else { return }
    let client = BufferingHTTPClient(buffer: buffer)
    let placeholder = URL(string: defaultEndpoint)!
    install(
      namespace: namespace,
      service: service,
      endpoint: nil,
      buffer: nil,
      logs: { SimpleLogRecordProcessor(logRecordExporter: logExporter(placeholder, client)) },
      spans: { SimpleSpanProcessor(spanExporter: traceExporter(placeholder, client)) }
    )
  }

  /// Exports every queued log record and span, blocking until done or timed out.
  ///
  /// Call off the main thread except when the process is about to exit.
  public static func flush() {
    guard let state = state.withLock({ $0 }) else { return }
    _ = state.logs.forceFlush(explicitTimeout: exportTimeout)
    state.spans.forceFlush(timeout: exportTimeout)
  }

  static func configuredEndpoint() -> URL? {
    let value = Bundle.main.object(forInfoDictionaryKey: "TelemetryEndpoint") as? String ?? defaultEndpoint
    let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return nil }
    return URL(string: trimmed)
  }

  @discardableResult
  static func install(
    namespace: String,
    service: String,
    endpoint: URL?,
    buffer: TelemetryBuffer?,
    logs: () -> LogRecordProcessor,
    spans: () -> SpanProcessor
  ) -> Bool {
    state.withLock { state in
      guard state == nil else { return false }
      let resource = Resource().merging(other: Resource(attributes: resourceAttributes(namespace, service)))
      let logProcessor = logs()
      let spanProcessor = spans()
      OpenTelemetry.registerLoggerProvider(
        loggerProvider: LoggerProviderBuilder().with(resource: resource).with(processors: [logProcessor]).build()
      )
      OpenTelemetry.registerTracerProvider(
        tracerProvider: TracerProviderBuilder().with(resource: resource).add(spanProcessor: spanProcessor).build()
      )
      state = State(logs: logProcessor, spans: spanProcessor, endpoint: endpoint, buffer: buffer)
      return true
    }
  }

  static func resourceAttributes(_ namespace: String, _ service: String) -> [String: AttributeValue] {
    let info = Bundle.main.infoDictionary ?? [:]
    let version = info["CFBundleShortVersionString"] as? String ?? "0"
    let build = info["CFBundleVersion"] as? String ?? "0"
    #if DEBUG
      let environment = "development"
    #else
      let environment = "production"
    #endif
    let os = ProcessInfo.processInfo.operatingSystemVersion
    return [
      "service.namespace": .string(namespace),
      "service.name": .string(service),
      "service.version": .string("\(version) (\(build))"),
      "deployment.environment": .string(environment),
      "os.version": .string("\(os.majorVersion).\(os.minorVersion).\(os.patchVersion)"),
    ]
  }

  static func logExporter(_ endpoint: URL, _ client: HTTPClient) -> OtlpHttpLogExporter {
    OtlpHttpLogExporter(
      endpoint: endpoint.appending(path: "v1/logs"),
      config: OtlpConfiguration(timeout: exportTimeout, compression: .none),
      httpClient: client,
      envVarHeaders: nil,
      requeueOnFailure: false
    )
  }

  static func traceExporter(_ endpoint: URL, _ client: HTTPClient) -> OtlpHttpTraceExporter {
    OtlpHttpTraceExporter(
      endpoint: endpoint.appending(path: "v1/traces"),
      config: OtlpConfiguration(timeout: exportTimeout, compression: .none),
      httpClient: client,
      envVarHeaders: nil,
      requeueOnFailure: false
    )
  }

  /// Uploads the extensions' buffered records, off the main thread.
  static func uploadBuffer() {
    guard let state = state.withLock({ $0 }), let endpoint = state.endpoint, let buffer = state.buffer else { return }
    let claimed = uploading.withLock { busy in
      defer { busy = true }
      return !busy
    }
    guard claimed else { return }
    Task.detached(priority: .utility) {
      await buffer.upload(to: endpoint)
      uploading.withLock { $0 = false }
    }
  }

  @available(iOSApplicationExtension, unavailable)
  @available(macOSApplicationExtension, unavailable)
  static func observeLifecycle() {
    let center = NotificationCenter.default
    #if canImport(UIKit)
      center.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { _ in
        MainActor.assumeIsolated { flushInBackgroundTask() }
      }
      center.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main) { _ in
        uploadBuffer()
      }
    #elseif canImport(AppKit)
      center.addObserver(forName: NSApplication.willTerminateNotification, object: nil, queue: .main) { _ in
        flush()
      }
      center.addObserver(forName: NSApplication.didBecomeActiveNotification, object: nil, queue: .main) { _ in
        uploadBuffer()
      }
    #endif
  }

  #if canImport(UIKit)
    @available(iOSApplicationExtension, unavailable)
    @MainActor
    static func flushInBackgroundTask() {
      let task = BackgroundTask()
      Task.detached(priority: .utility) {
        flush()
        await task.end()
      }
    }

    @available(iOSApplicationExtension, unavailable)
    @MainActor
    final class BackgroundTask {
      private var identifier = UIBackgroundTaskIdentifier.invalid

      init() {
        identifier = UIApplication.shared.beginBackgroundTask(withName: "Telemetry flush") { [weak self] in
          self?.end()
        }
      }

      func end() {
        guard identifier != .invalid else { return }
        UIApplication.shared.endBackgroundTask(identifier)
        identifier = .invalid
      }
    }
  #endif
}
