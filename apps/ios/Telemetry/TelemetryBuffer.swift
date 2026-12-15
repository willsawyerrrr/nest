import Foundation
import OpenTelemetryProtocolExporterHttp

/// NDJSON file in an App Group container where extensions append OTLP export requests for the host app to upload.
///
/// Each line is one `Entry`: a serialized OTLP/protobuf export request and the signal it belongs to.
struct TelemetryBuffer: Sendable {
  struct Entry: Codable {
    let signal: String
    let body: Data
  }

  static let maxFileSize = 1 << 20
  static let maxRequestSize = 512 << 10

  let directory: URL

  var file: URL { directory.appending(path: "buffer.ndjson") }
  var pending: URL { directory.appending(path: "pending", directoryHint: .isDirectory) }

  /// Appends `entry`, dropping it once the buffer reaches `maxFileSize`.
  func append(_ entry: Entry) {
    guard var line = try? JSONEncoder().encode(entry) else { return }
    line.append(0x0A)
    try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    coordinate(writing: file, options: .forMerging) { url in
      if !FileManager.default.fileExists(atPath: url.path) {
        FileManager.default.createFile(atPath: url.path, contents: nil)
      }
      guard let handle = try? FileHandle(forWritingTo: url) else { return }
      defer { try? handle.close() }
      guard let size = try? handle.seekToEnd(), size + UInt64(line.count) <= Self.maxFileSize else { return }
      try? handle.write(contentsOf: line)
    }
  }

  /// Moves the buffer aside, then posts every pending file to `endpoint`, deleting each once accepted or rejected.
  ///
  /// A file that fails on the network or with a server error stays pending for the next upload.
  func upload(to endpoint: URL) async {
    try? FileManager.default.createDirectory(at: pending, withIntermediateDirectories: true)
    coordinate(writing: file, options: .forMoving) { url in
      try? FileManager.default.moveItem(at: url, to: pending.appending(path: "\(UUID().uuidString).ndjson"))
    }
    let files = (try? FileManager.default.contentsOfDirectory(at: pending, includingPropertiesForKeys: nil)) ?? []
    for file in files where await upload(file, to: endpoint) {
      try? FileManager.default.removeItem(at: file)
    }
  }

  private func upload(_ file: URL, to endpoint: URL) async -> Bool {
    guard let data = try? Data(contentsOf: file) else { return true }
    let entries = data.split(separator: 0x0A).compactMap { try? JSONDecoder().decode(Entry.self, from: $0) }
    for (signal, bodies) in Dictionary(grouping: entries, by: \.signal).mapValues({ $0.map(\.body) }) {
      // Concatenated protobuf messages merge, so export requests of one signal combine into one.
      for body in Self.chunk(bodies) {
        var request = URLRequest(url: endpoint.appending(path: "v1/\(signal)"))
        request.httpMethod = "POST"
        request.setValue("application/x-protobuf", forHTTPHeaderField: "Content-Type")
        request.timeoutInterval = Telemetry.exportTimeout
        guard
          let (_, response) = try? await URLSession.shared.upload(for: request, from: body),
          let status = (response as? HTTPURLResponse)?.statusCode,
          status < 500
        else { return false }
      }
    }
    return true
  }

  private static func chunk(_ bodies: [Data]) -> [Data] {
    bodies.reduce(into: [Data()]) { chunks, body in
      if !chunks[chunks.count - 1].isEmpty, chunks[chunks.count - 1].count + body.count > maxRequestSize {
        chunks.append(Data())
      }
      chunks[chunks.count - 1].append(body)
    }.filter { !$0.isEmpty }
  }

  private func coordinate(writing url: URL, options: NSFileCoordinator.WritingOptions, _ body: (URL) -> Void) {
    var error: NSError?
    NSFileCoordinator().coordinate(writingItemAt: url, options: options, error: &error, byAccessor: body)
  }
}

extension TelemetryBuffer {
  init?(appGroup: String) {
    guard let container = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: appGroup) else {
      return nil
    }
    self.init(directory: container.appending(path: "Library/Caches/Telemetry", directoryHint: .isDirectory))
  }
}

/// `HTTPClient` that appends export requests to a `TelemetryBuffer` instead of sending them.
final class BufferingHTTPClient: HTTPClient, Sendable {
  let buffer: TelemetryBuffer

  init(buffer: TelemetryBuffer) {
    self.buffer = buffer
  }

  func send(request: URLRequest, completion: @escaping (Result<HTTPURLResponse, any Error>) -> Void) {
    do {
      completion(.success(try record(request)))
    } catch {
      completion(.failure(error))
    }
  }

  func send(request: URLRequest) async throws -> HTTPURLResponse {
    try record(request)
  }

  private func record(_ request: URLRequest) throws -> HTTPURLResponse {
    guard let url = request.url, let body = request.httpBody else { throw URLError(.badURL) }
    buffer.append(.init(signal: url.lastPathComponent, body: body))
    return HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)!
  }
}
