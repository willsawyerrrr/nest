import CryptoKit
import Foundation
import OpenTelemetryApi

#if canImport(MetricKit)
  import MetricKit
  import Synchronization

  /// MetricKit subscriber reporting each crash, hang, CPU or disk-write exception and slow launch as a log record.
  final class CrashReporting: NSObject, MXMetricManagerSubscriber, Sendable {
    static let shared = CrashReporting()
    static let reportedKey = "Telemetry.reportedDiagnostics"
    static let maxReported = 500

    private let reporting = Mutex(())

    /// Subscribes to MetricKit and reports past payloads not yet reported, off the main thread.
    static func start() {
      MXMetricManager.shared.add(shared)
      Task.detached(priority: .utility) {
        shared.report(MXMetricManager.shared.pastDiagnosticPayloads)
      }
    }

    func didReceive(_ payloads: [MXDiagnosticPayload]) {
      report(payloads)
    }

    /// Emits and flushes each diagnostic whose ID is not among those already reported, then records its ID.
    func report(_ payloads: [MXDiagnosticPayload]) {
      reporting.withLock { _ in
        let defaults = UserDefaults.standard
        var reported = defaults.stringArray(forKey: Self.reportedKey) ?? []
        for payload in payloads {
          for diagnostic in Diagnostic.all(in: payload.jsonRepresentation(), end: payload.timeStampEnd)
          where !reported.contains(diagnostic.id) {
            diagnostic.emit()
            Telemetry.flush()
            reported = Array((reported + [diagnostic.id]).suffix(Self.maxReported))
            defaults.set(reported, forKey: Self.reportedKey)
          }
        }
      }
    }
  }
#endif

/// One MetricKit diagnostic mapped to an OpenTelemetry log record.
struct Diagnostic {
  struct Kind {
    let key: String
    let type: String
    let event: String
    let severity: Severity
    let summary: String
  }

  static let maxStacktraceSize = 32 << 10

  static var kinds: [Kind] {
    [
      Kind(key: "crashDiagnostics", type: "crash", event: "app.crash", severity: .fatal, summary: "App crashed"),
      Kind(key: "hangDiagnostics", type: "hang", event: "app.hang", severity: .error, summary: "App hung"),
      Kind(
        key: "cpuExceptionDiagnostics", type: "cpu_exception", event: "app.cpu_exception", severity: .warn,
        summary: "App exceeded its CPU limit"
      ),
      Kind(
        key: "diskWriteExceptionDiagnostics", type: "disk_write_exception", event: "app.disk_write_exception",
        severity: .warn, summary: "App exceeded its disk-write limit"
      ),
      Kind(
        key: "appLaunchDiagnostics", type: "app_launch", event: "app.launch", severity: .warn,
        summary: "App launched slowly"
      ),
    ]
  }

  let id: String
  let event: String
  let severity: Severity
  let body: String
  let timestamp: Date?
  let attributes: [String: AttributeValue]

  /// Maps every diagnostic in a `MXDiagnosticPayload.jsonRepresentation()`, timestamped `end` or else the payload's
  /// `timeStampEnd`.
  ///
  /// IDs hash the payload's time range, the diagnostic's position and its contents, so a payload delivered again maps
  /// to the same IDs.
  static func all(in json: Data, end: Date? = nil) -> [Diagnostic] {
    guard let payload = (try? JSONSerialization.jsonObject(with: json)) as? [String: Any] else { return [] }
    let range = [payload["timeStampBegin"] as? String ?? "", payload["timeStampEnd"] as? String ?? ""]
    let timestamp = end ?? date(payload["timeStampEnd"])
    return kinds.flatMap { kind in
      (payload[kind.key] as? [[String: Any]] ?? []).enumerated().map { index, diagnostic in
        Diagnostic(
          kind: kind,
          diagnostic: diagnostic,
          id: hash([range, kind.key, index, diagnostic]),
          timestamp: timestamp
        )
      }
    }
  }

  init(kind: Kind, diagnostic: [String: Any], id: String, timestamp: Date?) {
    let metadata = diagnostic["diagnosticMetaData"] as? [String: Any] ?? [:]
    var attributes: [String: AttributeValue] = [
      "event.name": .string(kind.event),
      "metrickit.diagnostic.type": .string(kind.type),
    ]
    if kind.type == "crash" {
      attributes["app.crash.id"] = .string(id)
    }
    if let version = metadata["appVersion"] as? String, let build = metadata["appBuildVersion"] as? String {
      attributes["service.version"] = .string("\(version) (\(build))")
    }
    attributes.merge(Self.os(metadata["osVersion"] as? String)) { current, _ in current }
    attributes["device.model.identifier"] = (metadata["deviceType"] as? String).map(AttributeValue.string)
    attributes["host.arch"] = (metadata["platformArchitecture"] as? String).map(AttributeValue.string)
    let exception = Self.exception(metadata)
    attributes["exception.type"] = exception.type.map(AttributeValue.string)
    attributes["exception.message"] = exception.message.map(AttributeValue.string)
    attributes["exception.stacktrace"] = Self.stacktrace(diagnostic["callStackTree"]).map(AttributeValue.string)
    if let duration = metadata["hangDuration"] as? String {
      attributes["app.hang.duration"] = Self.seconds(duration).map(AttributeValue.double)
    }
    for (key, attribute) in [
      "totalCPUTime": "metrickit.cpu.total_time",
      "totalSampledTime": "metrickit.cpu.total_sampled_time",
      "writesCaused": "metrickit.disk.writes_caused",
      "launchDuration": "metrickit.launch.duration",
    ] {
      attributes[attribute] = (metadata[key] as? String).map(AttributeValue.string)
    }

    var body = kind.summary
    if let duration = metadata["hangDuration"] as? String {
      body += " for \(duration)"
    }
    if let type = exception.type {
      body += ": \(type)"
    }

    self.id = id
    event = kind.event
    severity = kind.severity
    self.body = body
    self.timestamp = timestamp
    self.attributes = attributes
  }

  func emit() {
    let builder = OpenTelemetry.instance.loggerProvider.get(instrumentationScopeName: "metrickit").logRecordBuilder()
      .setEventName(event)
      .setSeverity(severity)
      .setBody(.string(body))
      .setAttributes(attributes)
      .setObservedTimestamp(Date())
    if let timestamp {
      _ = builder.setTimestamp(timestamp)
    }
    builder.emit()
  }

  /// `exception.type` from the Objective-C exception name, else the Mach exception and signal names;
  /// `exception.message` from the Objective-C exception's format string (without its arguments, which may hold user
  /// data), else the termination reason, else the exception code.
  static func exception(_ metadata: [String: Any]) -> (type: String?, message: String?) {
    let objectiveC = (metadata["objectiveCexceptionReason"] ?? metadata["exceptionReason"]) as? [String: Any]
    if let objectiveC, let name = (objectiveC["exceptionName"] ?? objectiveC["name"]) as? String {
      return (name, objectiveC["formatString"] as? String)
    }
    let mach = (metadata["exceptionType"] as? Int).map { machExceptions[$0] ?? "EXC_\($0)" }
    let signal = (metadata["signal"] as? Int).map { signals[$0] ?? "SIG\($0)" }
    let type: String? =
      switch (mach, signal) {
      case let (mach?, signal?): "\(mach) (\(signal))"
      case let (mach, signal): mach ?? signal
      }
    let code = (metadata["exceptionCode"] as? NSNumber).map { "Exception code 0x" + String($0.uint64Value, radix: 16) }
    return (type, metadata["terminationReason"] as? String ?? code)
  }

  /// The call stack tree as text, the attributed thread first, one frame per line:
  /// `depth binaryName binaryUUID offsetIntoBinaryTextSegment address`, with the sample count where above one.
  ///
  /// A frame's callers follow it at the next depth; a depth at or below the previous line's starts a sibling branch.
  /// Truncated to `maxStacktraceSize` bytes at a line boundary.
  static func stacktrace(_ tree: Any?) -> String? {
    guard let stacks = (tree as? [String: Any])?["callStacks"] as? [[String: Any]], !stacks.isEmpty else { return nil }
    let attributed = { (stack: [String: Any]) in stack["threadAttributed"] as? Bool == true }
    let numbered = Array(stacks.enumerated())
    let ordered = numbered.filter { attributed($0.element) } + numbered.filter { !attributed($0.element) }
    var lines: [String] = []
    for (index, stack) in ordered {
      lines.append("Thread \(index)\(attributed(stack) ? " (attributed)" : ""):")
      render(stack["callStackRootFrames"] as? [[String: Any]] ?? [], depth: 0, into: &lines)
    }
    var text = ""
    for line in lines {
      guard text.utf8.count + line.utf8.count + 1 <= maxStacktraceSize - 16 else {
        text += "... truncated\n"
        break
      }
      text += line + "\n"
    }
    return text
  }

  private static func render(_ frames: [[String: Any]], depth: Int, into lines: inout [String]) {
    for frame in frames {
      let name = frame["binaryName"] as? String ?? "???"
      let uuid = frame["binaryUUID"] as? String ?? "???"
      let offset = hex(frame["offsetIntoBinaryTextSegment"])
      let address = hex(frame["address"])
      let samples = (frame["sampleCount"] as? Int).flatMap { $0 > 1 ? " (\($0) samples)" : nil } ?? ""
      lines.append("\(depth) \(name) \(uuid) \(offset) \(address)\(samples)")
      render(frame["subFrames"] as? [[String: Any]] ?? [], depth: depth + 1, into: &lines)
    }
  }

  private static func hex(_ value: Any?) -> String {
    (value as? NSNumber).map { "0x" + String($0.uint64Value, radix: 16) } ?? "0x0"
  }

  /// `os.name`, `os.version` and `os.build_id` from MetricKit's OS version, e.g. `iPhone OS 26.1 (23B85)`.
  static func os(_ value: String?) -> [String: AttributeValue] {
    guard let value else { return [:] }
    guard let match = value.wholeMatch(of: /(.+) ([\d.]+) \((\w+)\)/) else { return ["os.version": .string(value)] }
    let name = match.1 == "iPhone OS" ? "iOS" : String(match.1)
    return ["os.name": .string(name), "os.version": .string(String(match.2)), "os.build_id": .string(String(match.3))]
  }

  /// Seconds in a MetricKit duration such as `5 sec`, `1,500 ms` or `2 min`.
  static func seconds(_ value: String) -> Double? {
    let parts = value.replacing(",", with: "").split(separator: " ")
    guard parts.count == 2, let number = Double(parts[0]) else { return nil }
    switch parts[1] {
    case "ms": return number / 1000
    case "s", "sec": return number
    case "min": return number * 60
    case "hr", "h": return number * 3600
    default: return nil
    }
  }

  static func date(_ value: Any?) -> Date? {
    guard let value = value as? String else { return nil }
    let formatter = DateFormatter()
    formatter.locale = Locale(identifier: "en_US_POSIX")
    formatter.timeZone = TimeZone(identifier: "UTC")
    for format in ["yyyy-MM-dd HH:mm:ss Z", "yyyy-MM-dd HH:mm:ss"] {
      formatter.dateFormat = format
      if let date = formatter.date(from: value) {
        return date
      }
    }
    return nil
  }

  private static func hash(_ value: [Any]) -> String {
    let data = (try? JSONSerialization.data(withJSONObject: value, options: .sortedKeys)) ?? Data()
    return SHA256.hash(data: data).prefix(16).map { String(format: "%02x", $0) }.joined()
  }

  static let machExceptions = [
    1: "EXC_BAD_ACCESS", 2: "EXC_BAD_INSTRUCTION", 3: "EXC_ARITHMETIC", 4: "EXC_EMULATION", 5: "EXC_SOFTWARE",
    6: "EXC_BREAKPOINT", 7: "EXC_SYSCALL", 8: "EXC_MACH_SYSCALL", 9: "EXC_RPC_ALERT", 10: "EXC_CRASH",
    11: "EXC_RESOURCE", 12: "EXC_GUARD", 13: "EXC_CORPSE_NOTIFY",
  ]

  static let signals = [
    1: "SIGHUP", 2: "SIGINT", 3: "SIGQUIT", 4: "SIGILL", 5: "SIGTRAP", 6: "SIGABRT", 7: "SIGEMT", 8: "SIGFPE",
    9: "SIGKILL", 10: "SIGBUS", 11: "SIGSEGV", 12: "SIGSYS", 13: "SIGPIPE", 14: "SIGALRM", 15: "SIGTERM",
  ]
}
