import Foundation
import Security

protocol ConnectionStore: Sendable {
    func load() -> MacConnection?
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

    func load() -> MacConnection? {
        var result: CFTypeRef?
        let status = SecItemCopyMatching(
            query.merging([kSecReturnData: true]) { $1 } as CFDictionary, &result)
        guard status == errSecSuccess, let data = result as? Data else { return nil }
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
