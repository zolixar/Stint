import Foundation
import Security

protocol ConnectionStore: Sendable {
    /// Nil when there is no pairing. Throws when that can't be told, as before the first unlock.
    func load() throws -> MacConnection?
    func save(_ connection: MacConnection) throws
    func delete()
}

/// Keeps the token in the keychain, on this device only.
struct KeychainConnectionStore: ConnectionStore {
    struct KeychainError: Error { let status: OSStatus }

    private var query: [CFString: Any] {
        [
            kSecClass: kSecClassGenericPassword,
            kSecAttrService: "local.stint.mobile",
            kSecAttrAccount: "mac",
        ]
    }

    func load() throws -> MacConnection? {
        var result: CFTypeRef?
        let status = SecItemCopyMatching(
            query.merging([kSecReturnData: true]) { $1 } as CFDictionary, &result)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = result as? Data else { throw KeychainError(status: status) }
        return try? JSONDecoder().decode(MacConnection.self, from: data)
    }

    /// Updates atomically when an entry already exists so a failed save never erases the prior
    /// pairing. `AfterFirstUnlockThisDeviceOnly` keeps prewarmed launches working safely.
    func save(_ connection: MacConnection) throws {
        let data = try JSONEncoder().encode(connection)
        let attributes: [CFString: Any] = [
            kSecValueData: data,
            kSecAttrAccessible: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
        ]
        let updated = SecItemUpdate(query as CFDictionary, attributes as CFDictionary)
        if updated == errSecSuccess { return }
        if updated != errSecItemNotFound { throw KeychainError(status: updated) }
        let added = SecItemAdd(query.merging(attributes) { $1 } as CFDictionary, nil)
        guard added == errSecSuccess else { throw KeychainError(status: added) }
    }

    func delete() {
        SecItemDelete(query as CFDictionary)
    }
}

/// iOS deletes an app's files with it, but not what it left in the keychain. A pairing from an
/// earlier installation must not come back by itself.
enum FreshInstall {
    private static let key = "hasRunBefore"

    /// Call before anything reads the keychain. Copies on disk mean this is an update from a
    /// version that didn't leave the mark yet.
    static func clean(
        _ connections: any ConnectionStore, store: LocalStore, defaults: UserDefaults = .standard
    ) {
        guard !defaults.bool(forKey: key) else { return }
        if !store.hasFiles { connections.delete() }
        defaults.set(true, forKey: key)
    }
}
