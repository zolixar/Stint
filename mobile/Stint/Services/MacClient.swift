import CryptoKit
import Foundation
import Security

enum APIError: Error, Equatable {
    /// No answer from the Mac: asleep, Stint closed, or a different network.
    case unreachable
    /// Something answered, but not with the certificate from the pairing code.
    case wrongComputer
    /// The Mac no longer knows this phone's token.
    case notPaired
    /// The application moved on the Mac since this phone last saw it.
    case conflict(String)
    /// Deleted on the Mac.
    case gone
    /// The Mac understood and said no; trying again won't help.
    case rejected(String)
    /// The Mac answered with something unexpected; worth trying again later.
    case server(Int)
}

struct SyncPayload: Sendable {
    let applications: [JobApplication]
    let etag: String?
}

/// The Mac as this phone sees it. A protocol so tests can stand in for it.
protocol MacAPI: Sendable {
    /// Nil when nothing has changed since `etag`.
    func sync(etag: String?) async throws(APIError) -> SyncPayload?
    func pdf(_ sha256: String) async throws(APIError) -> Data
    func send(_ change: PendingChange) async throws(APIError) -> JobApplication
    func unpair() async throws(APIError)
}

/// Trusts exactly one certificate: the one whose fingerprint was in the pairing code.
private final class CertificatePin: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    private let fingerprint: String
    private let lock = NSLock()
    private var rejectedHosts: Set<String> = []

    init(fingerprint: String) { self.fingerprint = fingerprint }

    func clearRejection(for host: String) {
        lock.withLock { _ = rejectedHosts.remove(host) }
    }

    func didReject(host: String) -> Bool {
        lock.withLock { rejectedHosts.contains(host) }
    }

    func urlSession(
        _ session: URLSession, didReceive challenge: URLAuthenticationChallenge
    ) async -> (URLSession.AuthChallengeDisposition, URLCredential?) {
        guard challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust,
              let trust = challenge.protectionSpace.serverTrust,
              let chain = SecTrustCopyCertificateChain(trust) as? [SecCertificate],
              let leaf = chain.first
        else { return (.cancelAuthenticationChallenge, nil) }

        if SHA256.hash(data: SecCertificateCopyData(leaf) as Data).hex == fingerprint {
            return (.useCredential, URLCredential(trust: trust))
        }
        let host = challenge.protectionSpace.host
        lock.withLock { _ = rejectedHosts.insert(host) }
        return (.cancelAuthenticationChallenge, nil)
    }

    /// The Mac never redirects, and the token must not follow one anywhere.
    func urlSession(
        _ session: URLSession, task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest
    ) async -> URLRequest? { nil }
}

private final class HostPreference: @unchecked Sendable {
    private let lock = NSLock()
    private var preferred: String?

    func ordered(_ hosts: [String]) -> [String] {
        lock.withLock {
            guard let preferred, hosts.contains(preferred) else { return hosts }
            return [preferred] + hosts.filter { $0 != preferred }
        }
    }

    func markWorking(_ host: String) {
        lock.withLock { preferred = host }
    }
}

extension Sequence<UInt8> {
    var hex: String { map { String(format: "%02x", $0) }.joined() }
}

/// Talks HTTPS to the Mac, remembering the last working address so PDF downloads stay fast.
final class MacClient: MacAPI {
    private let hosts: [String]
    private let port: Int
    private let token: String?
    private let pin: CertificatePin
    private let session: URLSession
    private let preference = HostPreference()

    init(_ connection: MacConnection) {
        hosts = connection.hosts
        port = connection.port
        token = connection.token
        pin = CertificatePin(fingerprint: connection.fingerprint)
        session = Self.makeSession(pin: pin)
    }

    private init(_ link: PairingLink) {
        hosts = link.hosts
        port = link.port
        token = nil
        pin = CertificatePin(fingerprint: link.fingerprint)
        session = Self.makeSession(pin: pin)
    }

    deinit { session.finishTasksAndInvalidate() }

    private static func makeSession(pin: CertificatePin) -> URLSession {
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 8
        config.waitsForConnectivity = false
        config.urlCache = nil
        return URLSession(configuration: config, delegate: pin, delegateQueue: nil)
    }

    /// Trade the one-time code for this phone's own token.
    static func pair(_ link: PairingLink, deviceName: String) async throws(APIError) -> MacConnection {
        struct Body: Encodable { let code: String; let deviceName: String }
        struct Reply: Decodable { let token: String }
        let client = MacClient(link)
        let (data, _) = try await client.request(
            "POST", "pair", body: encode(Body(code: link.code, deviceName: deviceName)))
        let reply: Reply = try decode(data)
        return MacConnection(
            name: link.name, hosts: link.hosts, port: link.port, fingerprint: link.fingerprint,
            token: reply.token)
    }

    func sync(etag: String?) async throws(APIError) -> SyncPayload? {
        struct Reply: Decodable { let applications: [JobApplication] }
        let (data, response) = try await request(
            "GET", "sync", headers: etag.map { ["If-None-Match": $0] } ?? [:])
        if response.statusCode == 304 { return nil }
        let reply: Reply = try Self.decode(data)
        return SyncPayload(
            applications: reply.applications, etag: response.value(forHTTPHeaderField: "ETag"))
    }

    func pdf(_ sha256: String) async throws(APIError) -> Data {
        try await request("GET", "pdfs/\(sha256)").0
    }

    func send(_ change: PendingChange) async throws(APIError) -> JobApplication {
        let (data, _) = try await request(
            "PATCH", "applications/\(change.applicationID)",
            body: Self.encode(ChangeBody(change: change)))
        return try Self.decode(data)
    }

    func unpair() async throws(APIError) {
        _ = try await request("DELETE", "device")
    }

    // MARK: - Requests

    private func buildURL(host: String, path: String) -> URL? {
        var components = URLComponents()
        components.scheme = "https"
        components.host = host
        components.port = port
        components.path = "/mobile/v1/\(path)"
        return components.url
    }

    private func request(
        _ method: String, _ path: String, headers: [String: String] = [:], body: Data? = nil
    ) async throws(APIError) -> (Data, HTTPURLResponse) {
        var failure = APIError.unreachable
        for host in preference.ordered(hosts) {
            guard let url = buildURL(host: host, path: path) else { continue }
            var request = URLRequest(url: url)
            request.httpMethod = method
            request.httpBody = body
            if body != nil { request.setValue("application/json", forHTTPHeaderField: "Content-Type") }
            if let token { request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
            for (name, value) in headers { request.setValue(value, forHTTPHeaderField: name) }
            pin.clearRejection(for: host)
            do {
                let (data, response) = try await session.data(for: request)
                guard let http = response as? HTTPURLResponse else { throw APIError.server(0) }
                preference.markWorking(host)
                try Self.check(http, data)
                return (data, http)
            } catch let error as APIError {
                throw error
            } catch {
                if Task.isCancelled { throw .unreachable }
                if pin.didReject(host: host) { failure = .wrongComputer }
            }
        }
        throw failure
    }

    private static func check(_ response: HTTPURLResponse, _ data: Data) throws(APIError) {
        /// Both of the backend's error shapes: its own `message` and FastAPI's `detail`.
        struct Problem: Decodable {
            let message: String?
            let detail: String?
            enum CodingKeys: CodingKey { case message, detail }
            init(from decoder: Decoder) throws {
                let values = try decoder.container(keyedBy: CodingKeys.self)
                message = try? values.decode(String.self, forKey: .message)
                detail = try? values.decode(String.self, forKey: .detail)
            }
        }
        if (200..<300).contains(response.statusCode) || response.statusCode == 304 { return }
        let problem = try? JSONDecoder().decode(Problem.self, from: data)
        let message = problem?.message ?? problem?.detail
        switch response.statusCode {
        case 401: throw .notPaired
        case 404: throw .gone
        case 409: throw .conflict(message ?? "This application changed on your Mac.")
        case 400..<500: throw .rejected(message ?? "Your Mac didn't accept this.")
        default: throw .server(response.statusCode)
        }
    }

    private static func encode(_ value: some Encodable) -> Data? {
        try? StintJSON.encoder.encode(value)
    }

    private static func decode<T: Decodable>(_ data: Data) throws(APIError) -> T {
        do { return try StintJSON.decoder.decode(T.self, from: data) } catch { throw .server(200) }
    }
}

/// Clearing a reminder has to send an explicit null, which synthesised encoding leaves out.
struct ChangeBody: Encodable {
    let change: PendingChange

    private enum CodingKeys: CodingKey { case changedAt, status, expectedStatus, nextFollowUpAt }

    func encode(to encoder: Encoder) throws {
        var values = encoder.container(keyedBy: CodingKeys.self)
        try values.encode(change.madeAt, forKey: .changedAt)
        switch change.kind {
        case .status(let from, let to):
            try values.encode(to, forKey: .status)
            try values.encode(from, forKey: .expectedStatus)
        case .followUp(let date):
            try values.encode(date, forKey: .nextFollowUpAt)
        }
    }
}
