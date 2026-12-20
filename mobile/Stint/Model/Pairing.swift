import Foundation

/// What the QR code on the Mac says: where it is, how to recognise it, and a one-time code.
struct PairingLink: Equatable, Identifiable, Sendable {
    let name: String
    let hosts: [String]
    let port: Int
    let fingerprint: String
    let code: String

    var id: String { code }

    init?(_ url: URL) {
        guard url.scheme?.lowercased() == "stint", url.host() == "pair",
              let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems
        else { return nil }
        func values(_ key: String) -> [String] {
            items.filter { $0.name == key }.compactMap(\.value).filter { !$0.isEmpty }
        }
        guard values("v") == ["1"],
              let port = values("port").first.flatMap(Int.init), (1...65535).contains(port),
              let fingerprint = values("fp").first?.lowercased(),
              fingerprint.wholeMatch(of: /[0-9a-f]{64}/) != nil,
              let code = values("code").first
        else { return nil }
        // Accept DNS hostnames, IPv4, and IPv6 literals.
        let hosts = values("host").filter { $0.wholeMatch(of: /[A-Za-z0-9.\-:]+/) != nil }
        guard !hosts.isEmpty else { return nil }
        self.name = values("name").first ?? "your Mac"
        self.hosts = hosts
        self.port = port
        self.fingerprint = fingerprint
        self.code = code
    }
}

/// A paired Mac. Contains the token, so it is only ever stored in the keychain.
struct MacConnection: Codable, Equatable, Sendable {
    let name: String
    let hosts: [String]
    let port: Int
    let fingerprint: String
    let token: String
}
