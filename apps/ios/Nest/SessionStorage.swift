import Auth
import Foundation
import Synchronization

/// Where the Auth client keeps the session.
enum SessionStorage {
    /// The keychain, except in a Mac build with no keychain entitlement (one
    /// built with `CODE_SIGNING_ALLOWED=NO`, the test host included), which
    /// keeps its session in memory. The stored session belongs to the signed
    /// app, and macOS identifies an unsigned one only by its binary's hash, so
    /// each rebuild reading the item would prompt, whatever was allowed before.
    static func make() -> any AuthLocalStorage {
        #if os(macOS)
            guard hasKeychainEntitlement else { return InMemorySessionStorage() }
        #endif
        return AuthClient.Configuration.defaultLocalStorage
    }

    #if os(macOS)
        /// Whether this process is signed with a keychain access group.
        static var hasKeychainEntitlement: Bool {
            guard let task = SecTaskCreateFromSelf(nil) else { return false }
            return SecTaskCopyValueForEntitlement(task, "keychain-access-groups" as CFString, nil) != nil
        }
    #endif
}

/// A session that lasts as long as the process.
final class InMemorySessionStorage: AuthLocalStorage {
    private let values = Mutex<[String: Data]>([:])

    func store(key: String, value: Data) throws {
        values.withLock { $0[key] = value }
    }

    func retrieve(key: String) throws -> Data? {
        values.withLock { $0[key] }
    }

    func remove(key: String) throws {
        values.withLock { $0[key] = nil }
    }
}
