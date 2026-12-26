import Foundation
import Testing

#if os(macOS)
    import AppKit
#else
    import UIKit
#endif

/// SwiftUI draws nothing for a symbol the system does not have, so every name in the
/// apps' sources is looked up here.
@Suite struct SymbolNameTests {
    private static let root = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent()

    private static func sources() throws -> [String] {
        try ["Nest", "Shared", "ShareExtension", "ShareExtensionMac", "NotificationContent"].flatMap { folder in
            let files = FileManager.default.enumerator(
                at: root.appending(path: folder), includingPropertiesForKeys: nil)
            return try (files?.allObjects as? [URL] ?? []).filter { $0.pathExtension == "swift" }
                .map { try String(contentsOf: $0, encoding: .utf8) }
        }
    }

    /// The string literals passed as a symbol, both branches of a ternary included: to a
    /// `systemName:`-like label, or first to a function taking its symbol unlabelled.
    static func symbolNames(in sources: [String]) throws -> Set<String> {
        let labels = "systemName|systemImage|systemImageName|systemSymbolName|symbol"
        let helper = try Regex("func (\\w+)\\(\\s*_ (?:\(labels)):", as: (Substring, Substring).self)
        let literal = /"([a-z0-9]+(?:\.[a-z0-9]+)*)"/
        var names: Set<String> = []
        for source in sources {
            let helpers = source.matches(of: helper).map { "|\\b\($0.output.1)\\(" }.joined()
            let argument = try Regex("\\b(?:\(labels)):\(helpers)")
            for match in source.matches(of: argument) {
                let value = expression(source[match.range.upperBound...])
                names.formUnion(value.matches(of: literal).map { String($0.output.1) })
            }
        }
        return names
    }

    /// `text` up to the comma or bracket that ends its first argument.
    private static func expression(_ text: Substring) -> Substring {
        var depth = 0
        let end = text.firstIndex { character in
            switch character {
            case "(", "[", "{": depth += 1
            case ")", "]", "}":
                depth -= 1
                return depth < 0
            case ",": return depth == 0
            default: break
            }
            return false
        }
        return text[..<(end ?? text.endIndex)]
    }

    private static func exists(_ name: String) -> Bool {
        #if os(macOS)
            NSImage(systemSymbolName: name, accessibilityDescription: nil) != nil
        #else
            UIImage(systemName: name) != nil
        #endif
    }

    @Test func readsLiteralsTernariesAndHelpers() throws {
        let source = """
            Image(systemName: isOpen ? "chevron.down" : "chevron.right").font(.title)
            Label("Not one", systemImage: "gift")
            func icon(_ systemImage: String, label: String) {}
            icon("pencil", label: "edit")
            """
        #expect(
            try Self.symbolNames(in: [source]) == ["chevron.down", "chevron.right", "gift", "pencil"])
        #expect(!Self.exists("circle.grid.2x3"))
    }

    @Test func everySymbolTheAppsNameExists() throws {
        let names = try Self.symbolNames(in: Self.sources())
        #expect(names.count > 40)
        #expect(names.filter { !Self.exists($0) }.sorted() == [])
    }
}
