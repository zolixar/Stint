import CryptoKit
import Foundation
import Network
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

struct MacEndpoint: Hashable, Sendable {
    let host: String
    let port: Int
}

/// Trusts exactly one certificate: the one whose fingerprint was in the pairing code. Made for
/// one request, so it can tell what became of that one while others are under way.
final class CertificatePin: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    private let fingerprint: String
    private let lock = NSLock()
    private var rejected = false

    init(fingerprint: String) { self.fingerprint = fingerprint.lowercased() }

    /// Something answered, with another certificate.
    var didReject: Bool { lock.withLock { rejected } }

    /// Verifies a leaf certificate against the paired SHA-256 fingerprint.
    func matches(leaf: SecCertificate) -> Bool {
        matches(certificateData: SecCertificateCopyData(leaf) as Data)
    }

    func matches(certificateData: Data) -> Bool {
        if SHA256.hash(data: certificateData).hex == fingerprint {
            return true
        }
        lock.withLock { rejected = true }
        return false
    }

    func urlSession(
        _ session: URLSession, task: URLSessionTask, didReceive challenge: URLAuthenticationChallenge
    ) async -> (URLSession.AuthChallengeDisposition, URLCredential?) {
        guard challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust,
              let trust = challenge.protectionSpace.serverTrust,
              let chain = SecTrustCopyCertificateChain(trust) as? [SecCertificate],
              let leaf = chain.first
        else { return (.cancelAuthenticationChallenge, nil) }

        if matches(leaf: leaf) {
            return (.useCredential, URLCredential(trust: trust))
        }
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
    private var preferred: MacEndpoint?

    var current: MacEndpoint? { lock.withLock { preferred } }
    func remember(_ endpoint: MacEndpoint?) { lock.withLock { preferred = endpoint } }

    /// Places the last-working endpoint first so it gets the head start in a host race.
    func ordered(_ endpoints: [MacEndpoint]) -> [MacEndpoint] {
        guard let preferred = current else { return endpoints }
        return [preferred] + endpoints.filter { $0 != preferred }
    }
}

/// Finds the address that answers without waiting out the ones that don't. On some networks the
/// `.local` name leads nowhere, and asking one after the other would take many seconds each time.
enum HostRace {
    enum Answer: Sendable, Equatable { case right, wrongComputer, none }

    /// The first candidate that answers rightly. Each starts a moment after the one before it, so
    /// the first, which is the most lasting or recently used one, wins when all of them work.
    static func winner<Candidate: Sendable>(
        of candidates: [Candidate], headStart: Duration = .milliseconds(300),
        ask: @escaping @Sendable (Candidate) async -> Answer
    ) async -> Result<Candidate, APIError> {
        await withTaskGroup(of: (Candidate, Answer).self) { group in
            for (place, candidate) in candidates.enumerated() {
                group.addTask {
                    do { try await Task.sleep(for: headStart * place) } catch { return (candidate, .none) }
                    return (candidate, await ask(candidate))
                }
            }
            var failure = APIError.unreachable
            for await (candidate, answer) in group {
                switch answer {
                case .right:
                    group.cancelAll()
                    return .success(candidate)
                case .wrongComputer: failure = .wrongComputer
                case .none: break
                }
            }
            return .failure(failure)
        }
    }
}

/// Finds a paired Mac that changed IP address on the local network via `_stint._tcp` Bonjour.
/// Matches the advertised `fp=` TXT prefix, and the caller still pins the full SHA-256 certificate.
enum BonjourDiscovery {
    private final class State: @unchecked Sendable {
        private let lock = NSLock()
        private var finished = false
        private var browser: NWBrowser?
        private var connections: [NWConnection] = []
        private var continuation: CheckedContinuation<[MacEndpoint], Never>?

        /// False, with an empty answer, when the search was cancelled before it began.
        func start(_ browser: NWBrowser, continuation: CheckedContinuation<[MacEndpoint], Never>) -> Bool {
            let begins = lock.withLock {
                guard !finished else { return false }
                self.browser = browser
                self.continuation = continuation
                return true
            }
            if !begins { continuation.resume(returning: []) }
            return begins
        }

        func track(_ connection: NWConnection) {
            lock.withLock {
                guard !finished else {
                    connection.cancel()
                    return
                }
                connections.append(connection)
            }
        }

        func finish(with endpoints: [MacEndpoint]) {
            let (cont, search, conns): (CheckedContinuation<[MacEndpoint], Never>?, NWBrowser?, [NWConnection]) =
                lock.withLock {
                    guard !finished else { return (nil, nil, []) }
                    finished = true
                    let c = continuation
                    let b = self.browser
                    let list = connections
                    continuation = nil
                    self.browser = nil
                    connections = []
                    return (c, b, list)
                }
            search?.cancel()
            for conn in conns { conn.cancel() }
            cont?.resume(returning: endpoints)
        }
    }

    static func find(fingerprint: String, timeout: Duration = .seconds(2)) async -> [MacEndpoint] {
        let prefix = String(fingerprint.lowercased().prefix(16))
        guard prefix.count == 16 else { return [] }

        let state = State()
        return await withTaskCancellationHandler {
            await browse(for: prefix, timeout: timeout, state: state)
        } onCancel: {
            state.finish(with: [])
        }
    }

    private static func browse(for prefix: String, timeout: Duration, state: State) async -> [MacEndpoint] {
        await withCheckedContinuation { continuation in
            let queue = DispatchQueue(label: "local.stint.bonjour")
            let browser = NWBrowser(
                for: .bonjourWithTXTRecord(type: "_stint._tcp", domain: "local."),
                using: .tcp)
            guard state.start(browser, continuation: continuation) else { return }

            browser.browseResultsChangedHandler = { results, _ in
                for result in results {
                    guard case .bonjour(let txt) = result.metadata,
                          case .string(let fp) = txt.getEntry(for: "fp"),
                          fp.lowercased() == prefix
                    else { continue }
                    resolve(result.endpoint, queue: queue, state: state)
                }
            }
            browser.stateUpdateHandler = { browserState in
                if case .failed = browserState { state.finish(with: []) }
            }
            browser.start(queue: queue)

            let delay = max(0.2, Double(timeout.components.seconds) + Double(timeout.components.attoseconds) / 1e18)
            queue.asyncAfter(deadline: .now() + delay) { state.finish(with: []) }
        }
    }

    private static func resolve(_ endpoint: NWEndpoint, queue: DispatchQueue, state: State) {
        let conn = NWConnection(to: endpoint, using: .tcp)
        state.track(conn)
        conn.stateUpdateHandler = { connState in
            guard case .ready = connState else { return }
            if case .hostPort(let host, let port) = conn.currentPath?.remoteEndpoint,
               let resolved = formatHost(host), port.rawValue > 0
            {
                state.finish(with: [MacEndpoint(host: resolved, port: Int(port.rawValue))])
            }
        }
        conn.start(queue: queue)
    }

    private static func formatHost(_ host: NWEndpoint.Host) -> String? {
        switch host {
        case .ipv4(let addr):
            let raw = "\(addr)".split(separator: "%").first.map(String.init) ?? ""
            return raw.isEmpty ? nil : raw
        case .ipv6(let addr):
            let raw = "\(addr)".split(separator: "%").first.map(String.init) ?? ""
            guard !raw.isEmpty, !raw.lowercased().hasPrefix("fe80:") else { return nil }
            return raw
        case .name(let name, _):
            return name.isEmpty ? nil : name
        @unknown default:
            return nil
        }
    }
}

extension Sequence<UInt8> {
    var hex: String { map { String(format: "%02x", $0) }.joined() }
}

/// Talks HTTPS to the Mac, remembering the last working address so PDF downloads stay fast.
final class MacClient: MacAPI {
    private let endpoints: [MacEndpoint]
    private let token: String?
    private let fingerprint: String
    private let session: URLSession
    private let preference = HostPreference()
    private let discover: (@Sendable (String) async -> [MacEndpoint])?

    /// `protocols` stand in for the network in tests.
    init(
        _ connection: MacConnection, protocols: [AnyClass]? = nil,
        discover: (@Sendable (String) async -> [MacEndpoint])? = { await BonjourDiscovery.find(fingerprint: $0) }
    ) {
        endpoints = connection.hosts.map { MacEndpoint(host: $0, port: connection.port) }
        token = connection.token
        fingerprint = connection.fingerprint
        session = Self.makeSession(protocols: protocols)
        self.discover = discover
    }

    private init(_ link: PairingLink) {
        endpoints = link.hosts.map { MacEndpoint(host: $0, port: link.port) }
        token = nil
        fingerprint = link.fingerprint
        session = Self.makeSession()
        discover = nil
    }

    deinit { session.finishTasksAndInvalidate() }

    /// Has no delegate of its own: every request brings the one that checks the certificate, and
    /// without it iOS refuses the Mac's self-signed one.
    private static func makeSession(protocols: [AnyClass]? = nil) -> URLSession {
        let config = URLSessionConfiguration.ephemeral
        if let protocols { config.protocolClasses = protocols }
        config.timeoutIntervalForRequest = 8
        config.waitsForConnectivity = false
        config.urlCache = nil
        return URLSession(configuration: config)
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

    /// An IPv6 address needs brackets in a URL, or its colons look like the start of the port.
    static func url(host: String, port: Int, path: String) -> URL? {
        var components = URLComponents()
        components.scheme = "https"
        components.host = host.contains(":") ? "[\(host)]" : host
        components.port = port
        components.path = "/mobile/v1/\(path)"
        return components.url
    }

    private enum Outcome {
        case answered(Data, HTTPURLResponse)
        case none(HostRace.Answer)
    }

    /// One request to one address. Whatever it answers counts, errors included.
    private func ask(
        _ endpoint: MacEndpoint, _ method: String, _ path: String, headers: [String: String] = [:],
        body: Data? = nil, token: String? = nil, patience: TimeInterval? = nil
    ) async -> Outcome {
        guard let url = Self.url(host: endpoint.host, port: endpoint.port, path: path) else {
            return .none(.none)
        }
        var request = URLRequest(url: url)
        request.httpMethod = method
        if let patience { request.timeoutInterval = patience }
        request.httpBody = body
        if body != nil { request.setValue("application/json", forHTTPHeaderField: "Content-Type") }
        if let token { request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        for (name, value) in headers { request.setValue(value, forHTTPHeaderField: name) }
        let pin = CertificatePin(fingerprint: fingerprint)
        guard let (data, response) = try? await session.data(for: request, delegate: pin),
              let http = response as? HTTPURLResponse
        else { return .none(pin.didReject ? .wrongComputer : .none) }
        return .answered(data, http)
    }

    /// How long the address that worked last may stay silent before the others get a chance. The Mac
    /// is on the same Wi-Fi and answers well within this, unless it has moved.
    private static let preferredPatience: TimeInterval = 3

    /// Asks the address that worked last. Without one, or when it leads nowhere or to another
    /// computer by now, races the saved addresses, and looks for the Mac with Bonjour if none
    /// answers. The backend takes the same request twice, in case only its answer was lost.
    private func request(
        _ method: String, _ path: String, headers: [String: String] = [:], body: Data? = nil
    ) async throws(APIError) -> (Data, HTTPURLResponse) {
        func send(
            to endpoint: MacEndpoint, patience: TimeInterval? = nil
        ) async throws(APIError) -> (Data, HTTPURLResponse) {
            switch await ask(
                endpoint, method, path, headers: headers, body: body, token: token, patience: patience)
            {
            case .answered(let data, let response):
                try Self.check(response, data)
                return (data, response)
            case .none(.wrongComputer):
                throw .wrongComputer
            case .none:
                throw .unreachable
            }
        }
        func probe(_ candidates: [MacEndpoint]) async -> Result<MacEndpoint, APIError> {
            await HostRace.winner(of: candidates) { [self] endpoint in
                // Without a token the Mac says no, which is answer enough.
                switch await ask(endpoint, "GET", "sync") {
                case .answered: .right
                case .none(let answer): answer
                }
            }
        }

        if let preferred = preference.current {
            do throws(APIError) {
                return try await send(to: preferred, patience: Self.preferredPatience)
            } catch .unreachable, .wrongComputer {
                if Task.isCancelled { throw .unreachable }
            }
        }

        let ordered = preference.ordered(endpoints)
        let chosen: MacEndpoint
        switch await probe(ordered) {
        case .success(let winner):
            chosen = winner
        case .failure(.unreachable):
            if let discover, !Task.isCancelled {
                let fresh = await discover(fingerprint).filter { !ordered.contains($0) }
                if !fresh.isEmpty {
                    chosen = try await probe(fresh).get()
                    break
                }
            }
            preference.remember(nil)
            throw .unreachable
        case .failure(let error):
            preference.remember(nil)
            throw error
        }

        let answer = try await send(to: chosen)
        preference.remember(chosen)
        return answer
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
