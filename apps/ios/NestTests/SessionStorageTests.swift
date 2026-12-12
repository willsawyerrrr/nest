import Auth
import Foundation
import Testing

@testable import Nest

@Suite struct SessionStorageTests {
    #if os(macOS)
        @Test func anUnsignedMacBuildStaysOutOfTheKeychain() {
            #expect((SessionStorage.make() is InMemorySessionStorage) == !SessionStorage.hasKeychainEntitlement)
        }
    #else
        @Test func theSessionIsKeptInTheKeychain() {
            #expect(SessionStorage.make() is KeychainLocalStorage)
        }
    #endif

    @Test func inMemoryStorageKeepsReplacesAndRemovesValues() throws {
        let storage = InMemorySessionStorage()
        #expect(try storage.retrieve(key: "session") == nil)

        try storage.store(key: "session", value: Data("a".utf8))
        try storage.store(key: "session", value: Data("b".utf8))
        #expect(try storage.retrieve(key: "session") == Data("b".utf8))

        try storage.remove(key: "session")
        #expect(try storage.retrieve(key: "session") == nil)
    }
}
