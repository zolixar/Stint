import CryptoKit
import Foundation
import struct SwiftUI.Color
import Testing

@testable import Stint

let calendar = {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = TimeZone(identifier: "America/Los_Angeles")!
    return calendar
}()

func date(_ text: String) -> Date { StintJSON.parseDate(text)! }

func application(
    _ id: Int = 1, company: String = "Quayside", status: ApplicationStatus = .applied,
    appliedAt: Date? = nil, followUp: Date? = nil, documents: [Document] = [], jobUrl: String? = nil
) -> JobApplication {
    JobApplication(
        id: id, company: company, role: "Engineer", status: status, jobUrl: jobUrl, description: nil,
        appliedAt: appliedAt, nextFollowUpAt: followUp, lastEmailAt: nil,
        updatedAt: date("2026-12-01T00:00:00Z"), documents: documents, history: [])
}

struct JSONTests {
    @Test func readsTheBackendsFormat() throws {
        let json = """
            {"id": 7, "company": "Quayside", "role": "Engineer", "status": "OA", "job_url": null,
             "description": null, "applied_at": "2026-12-01T09:30:00Z", "next_follow_up_at": null,
             "last_email_at": null, "updated_at": "2026-12-19T22:29:11.518366Z",
             "documents": [{"sha256": "ab", "name": "a.pdf", "kind": "folder", "size_bytes": 3,
                            "created_at": "2026-12-01T09:30:00Z"}],
             "history": [{"to_status": "OA", "source": "email", "changed_at": "2026-12-01T09:30:00Z"}]}
            """
        let app = try StintJSON.decoder.decode(JobApplication.self, from: Data(json.utf8))
        #expect(app.status == .assessment)
        #expect(app.documents.first?.sizeBytes == 3)
        #expect(app.history.first?.source == .email)
        // 518 ms survive; microseconds don't matter here.
        #expect(abs(app.updatedAt.timeIntervalSince1970 - 1_797_719_351.518) < 0.002)
    }

    @Test func clearingAReminderSendsNull() throws {
        let change = PendingChange(applicationID: 1, madeAt: .now, kind: .followUp(nil))
        let body = try JSONSerialization.jsonObject(
            with: StintJSON.encoder.encode(ChangeBody(change: change))) as? [String: Any]
        #expect(body?["next_follow_up_at"] is NSNull)
        #expect(body?["status"] == nil)
    }

    @Test func statusChangeSaysWhatItExpected() throws {
        let change = PendingChange(
            applicationID: 1, madeAt: .now, kind: .status(from: .applied, to: .assessment))
        let body = try JSONSerialization.jsonObject(
            with: StintJSON.encoder.encode(ChangeBody(change: change))) as? [String: Any]
        #expect(body?["status"] as? String == "OA")
        #expect(body?["expected_status"] as? String == "Applied")
        #expect(body?.keys.contains("next_follow_up_at") == false)
    }

    @Test func readsTheBriefAndTheSampleMark() throws {
        let json = """
            {"id": 7, "company": "Quayside", "role": "Engineer", "status": "Interview", "job_url": null,
             "description": null, "applied_at": null, "next_follow_up_at": null, "last_email_at": null,
             "updated_at": "2026-12-19T22:29:11Z", "documents": [], "history": [], "sample": true,
             "brief": {"notes": [], "points": [
                {"keyword": "Rust", "coverage": "missing", "evidence": null},
                {"keyword": "Kafka", "coverage": "shown", "evidence": "Built it on Kafka."}]}}
            """
        let app = try StintJSON.decoder.decode(JobApplication.self, from: Data(json.utf8))
        #expect(app.isSample)
        #expect(app.brief?.points.map(\.coverage) == [.missing, .shown])
        #expect(app.brief?.points.last?.evidence == "Built it on Kafka.")
        // An older Stint on the Mac sends neither.
        #expect(!application().isSample)
        #expect(app.brief?.points.last?.evidenceLines == ["Built it on Kafka."])
    }

    @Test func readsMultipleEvidencesAndSearchesOffline() throws {
        let json = """
            {"id": 9, "company": "Quayside", "role": "Engineer", "status": "Interview", "job_url": null,
             "description": "Build low-latency gRPC backends in Go.", "applied_at": null,
             "next_follow_up_at": null, "last_email_at": null,
             "updated_at": "2026-12-19T22:29:11Z", "documents": [], "history": [],
             "brief": {"notes": ["Ask about on-call rotation."], "points": [
                {"keyword": "Kafka", "coverage": "shown", "evidence": "First line.",
                 "evidences": ["First line.", "Second Kafka line."]}]}}
            """
        let app = try StintJSON.decoder.decode(JobApplication.self, from: Data(json.utf8))
        #expect(app.brief?.points.first?.evidenceLines == ["First line.", "Second Kafka line."])
        #expect(app.matches(search: "grpc"))
        #expect(app.matches(search: "kafka"))
        #expect(app.matches(search: "Second Kafka"))
        #expect(app.matches(search: "on-call"))
        #expect(!app.matches(search: "Rust"))
    }

    @Test func aResumeFromStintSaysWhatItIs() {
        func document(_ kind: Document.Kind) -> Document {
            Document(sha256: "ab", name: "Jo-Resume.pdf", kind: kind, sizeBytes: 1, createdAt: .now)
        }
        #expect(document(.compiled).title == "Your resume for this job")
        #expect(document(.folder).title == "Jo-Resume.pdf")
        #expect(document(.compiled).origin.hasPrefix("Made in Stint "))
        #expect(document(.folder).origin.hasPrefix("From a folder on your Mac, "))
    }

    @Test func onlyWebAddressesBecomeLinks() {
        #expect(application(jobUrl: "https://jobs.example.com/1").listingURL != nil)
        #expect(application(jobUrl: "javascript:alert(1)").listingURL == nil)
        #expect(application(jobUrl: "stint://pair?v=1").listingURL == nil)
    }
}

struct PairingLinkTests {
    let fingerprint = String(repeating: "ab", count: 32)

    func parseLink(_ query: String) -> PairingLink? { PairingLink(URL(string: "stint://pair?\(query)")!) }

    @Test func readsEveryPart() throws {
        let link = try #require(parseLink(
            "v=1&name=Sam%27s%20Mac%2B&host=sams-mac.local&host=192.168.1.20&port=8010&fp=\(fingerprint)&code=x-_9"))
        #expect(link.name == "Sam's Mac+")
        #expect(link.hosts == ["sams-mac.local", "192.168.1.20"])
        #expect(link.port == 8010)
        #expect(link.code == "x-_9")
    }

    @Test(arguments: [
        "v=2&host=a.local&port=8010&fp=FP&code=x",
        "v=1&port=8010&fp=FP&code=x",
        "v=1&host=a.local&port=99999&fp=FP&code=x",
        "v=1&host=a.local&port=8010&fp=abcd&code=x",
        "v=1&host=a.local&port=8010&fp=FP",
        "v=1&host=evil.com%2Fx&port=8010&fp=FP&code=x",
    ])
    func refusesIncompleteLinks(query: String) {
        #expect(parseLink(query.replacingOccurrences(of: "FP", with: fingerprint)) == nil)
    }

    @Test func acceptsIPv6HostsAndRefusesScopedZoneIDs() throws {
        let link = try #require(parseLink(
            "v=1&name=Mac&host=fe80::1&host=2001:db8::1&port=8010&fp=\(fingerprint)&code=x"))
        #expect(link.hosts == ["fe80::1", "2001:db8::1"])
        #expect(parseLink("v=1&host=fe80::1%25en0&port=8010&fp=\(fingerprint)&code=x") == nil)
    }

    @Test func aNameWithAPortInItIsNoAddress() {
        #expect(parseLink("v=1&host=foo:80&port=8010&fp=\(fingerprint)&code=x") == nil)
        #expect(parseLink("v=1&host=1.2.3.4:80&port=8010&fp=\(fingerprint)&code=x") == nil)
    }

    @Test func aPastedLinkMayHaveSpaceAroundIt() {
        let text = "\n stint://pair?v=1&host=a.local&port=8010&fp=\(fingerprint)&code=x \n"
        #expect(PairingLink(pasted: text)?.hosts == ["a.local"])
        #expect(PairingLink(pasted: "hello") == nil)
    }

    @Test func refusesOtherAddresses() {
        #expect(PairingLink(URL(string: "https://pair?v=1")!) == nil)
    }
}

struct MacAddressTests {
    @Test func buildsAnAddressForEveryKindOfHost() {
        func url(_ host: String) -> String? {
            MacClient.url(host: host, port: 8010, path: "sync")?.absoluteString
        }
        #expect(url("Sams-Mac.local") == "https://Sams-Mac.local:8010/mobile/v1/sync")
        #expect(url("192.168.1.20") == "https://192.168.1.20:8010/mobile/v1/sync")
        #expect(url("2001:db8::1") == "https://[2001:db8::1]:8010/mobile/v1/sync")
    }

    @Test func aHostThatHangsDoesNotHoldUpTheOthers() async {
        let start = ContinuousClock.now
        let found = await HostRace.winner(of: ["asleep.local", "192.168.1.20"], headStart: .milliseconds(20)) {
            if $0 == "asleep.local" { try? await Task.sleep(for: .seconds(30)) }
            return $0 == "asleep.local" ? .none : .right
        }
        #expect(found == .success("192.168.1.20"))
        #expect(ContinuousClock.now - start < .seconds(5))
    }

    @Test func theFirstHostWinsWhenAllWork() async {
        let found = await HostRace.winner(of: ["a.local", "192.168.1.20"], headStart: .milliseconds(200)) { _ in .right }
        #expect(found == .success("a.local"))
    }

    @Test func anotherComputerIsReportedAsSuch() async {
        let found = await HostRace.winner(of: ["Sams-Mac.local", "10.0.0.2"], headStart: .zero) {
            $0 == "Sams-Mac.local" ? .wrongComputer : .none
        }
        #expect(found == .failure(.wrongComputer))
        #expect(await HostRace.winner(of: ["a", "b"], headStart: .zero) { _ in .none } == .failure(.unreachable))
    }
}

struct CertificatePinTests {
    @Test func acceptsMatchingFingerprintAndRejectsMismatch() {
        let certBytes = Data("pinned-leaf-certificate".utf8)
        let fp = SHA256.hash(data: certBytes).hex
        let pin = CertificatePin(fingerprint: fp.uppercased())
        #expect(pin.matches(certificateData: certBytes))
        #expect(!pin.didReject)

        let otherPin = CertificatePin(fingerprint: fp)
        #expect(!otherPin.matches(certificateData: Data("different-leaf".utf8)))
        #expect(otherPin.didReject)
    }

    @Test func refusesHTTPRedirects() async {
        let pin = CertificatePin(fingerprint: String(repeating: "0", count: 64))
        let session = URLSession(configuration: .ephemeral)
        defer { session.finishTasksAndInvalidate() }
        let url = URL(string: "https://127.0.0.1:8010/mobile/v1/sync")!
        let task = session.dataTask(with: url)
        let response = HTTPURLResponse(url: url, statusCode: 302, httpVersion: nil, headerFields: nil)!
        let next = URLRequest(url: URL(string: "https://evil.example/")!)
        let redirected = await pin.urlSession(
            session, task: task, willPerformHTTPRedirection: response, newRequest: next)
        #expect(redirected == nil)
    }
}

struct ReminderPlanTests {
    let now = date("2026-12-19T20:00:00Z")

    @Test func remindsAboutOpenApplicationsStillAhead() {
        let plan = ReminderPlan.make(
            for: [
                application(1, followUp: now.addingTimeInterval(9000)),
                application(2, appliedAt: date("2026-12-10T20:00:00Z"), followUp: date("2026-12-19T21:00:00Z")),
                application(3, followUp: now.addingTimeInterval(-60)),
                application(4, status: .rejected, followUp: now.addingTimeInterval(60)),
                application(5),
            ], now: now, calendar: calendar)
        #expect(plan.map(\.applicationID) == [2, 1])
        #expect(plan.first?.title == "Follow up with Quayside")
        #expect(plan.first?.body == "Engineer, applied 9 days ago")
    }

    @Test func leavesOutSamplesAndTimesThatRoundIntoThePast() {
        var sample = application(1, followUp: now.addingTimeInterval(9000))
        sample.sample = true
        let plan = ReminderPlan.make(
            for: [
                sample,
                application(2, followUp: now.addingTimeInterval(0.4)),
                application(3, followUp: now.addingTimeInterval(1)),
            ], now: now, calendar: calendar)
        #expect(plan.map(\.applicationID) == [3])
    }

    @Test func staysUnderTheSystemLimit() {
        let many = (1...100).map { application($0, followUp: now.addingTimeInterval(Double(200 - $0) * 60)) }
        let plan = ReminderPlan.make(for: many, now: now, calendar: calendar)
        #expect(plan.count == ReminderPlan.limit)
        #expect(plan.first?.applicationID == 100)
    }
}

struct DayTextTests {
    let late = date("2026-12-20T07:30:00Z")  // 11:30 pm on the 19th in Los Angeles

    @Test func countsCalendarDaysNotHours() {
        let soon = late.addingTimeInterval(3600)
        #expect(DayText.relative(soon, now: late, calendar: calendar) == "tomorrow")
        #expect(DayText.followUp(late, now: soon, calendar: calendar) == "Follow-up was due yesterday")
    }

    @Test func remindersAreAtNine() {
        #expect(calendar.morning(inDays: 3, from: late) == date("2026-12-22T17:00:00Z"))
    }

    @Test func todayCanBePickedUntilNine() {
        let early = date("2026-12-22T14:30:00Z")  // 6:30 am in Los Angeles
        #expect(calendar.nextMorning(after: early) == date("2026-12-22T17:00:00Z"))
        #expect(calendar.nextMorning(after: late) == date("2026-12-20T17:00:00Z"))
    }

    @Test func syncedHonorsExplicitNow() {
        let earlier = late.addingTimeInterval(-300)
        #expect(DayText.synced(earlier, now: late) == "5 minutes ago")
        #expect(DayText.synced(late.addingTimeInterval(-10), now: late) == "just now")
    }
}

struct ListingTextTests {
    @Test func splitsHeadingsListsAndParagraphs() {
        let text = "# Engineer\n\nMoves money\nfor shops.\n- Own **Python**\n2. Carry on-call\n#hashtag"
        #expect(ListingText.blocks(text) == [
            .heading("Engineer"), .paragraph("Moves money for shops."),
            .bullet("Own **Python**", marker: "•"), .bullet("Carry on-call", marker: "2."),
            .paragraph("#hashtag"),
        ])
    }

    @Test func normalizesCRLFAndPreservesTrailingHashInHeadings() {
        let text = "## C#\r\n\r\nLine one\r\nLine two\r\n"
        #expect(ListingText.blocks(text) == [
            .heading("C#"),
            .paragraph("Line one Line two"),
        ])
    }

    @Test func stripsNonWebMarkdownLinkSchemes() {
        let safe = ListingText.inline("See [docs](https://example.com) and [xss](javascript:alert(1))")
        let links = safe.runs.compactMap(\.link)
        #expect(links == [URL(string: "https://example.com")!])
    }

    @Test func stripsLinksThatOnlyWorkedOnThePage() {
        let text = ListingText.inline("[a](/careers/1) [b](//example.com) [c](#top) [d](HTTPS://example.com/d)")
        #expect(text.runs.compactMap(\.link).map(\.absoluteString) == ["HTTPS://example.com/d"])
        #expect(String(text.characters) == "a b c d")
    }
}

struct EnergyBarTests {
    private func part(_ count: Int, _ color: Color) -> EnergyBar.Part { .init(id: "\(color)", count: count, color: color) }

    @Test func ticksFollowTheShares() {
        let lit = EnergyBar.lit([part(1, .orange), part(2, .blue)], of: 4, ticks: 20)
        #expect(lit == Array(repeating: .orange, count: 5) + Array(repeating: .blue, count: 10))
    }

    @Test func aSmallShareStillShows() {
        #expect(EnergyBar.lit([part(1, .orange), part(0, .blue)], of: 500, ticks: 20) == [.orange])
    }

    @Test func neverMoreThanTheRow() {
        #expect(EnergyBar.lit([part(1, .orange), part(1, .blue)], of: 2, ticks: 9).count == 9)
        #expect(EnergyBar.lit([part(1, .orange)], of: 0, ticks: 9).isEmpty)
    }
}

@Test func countsInWords() {
    #expect([0, 1, 2].map { $0.counted("interview") } == ["0 interviews", "1 interview", "2 interviews"])
}

/// A network in memory: says which addresses answer, and remembers what was asked.
private final class FakeNetwork: URLProtocol, @unchecked Sendable {
    nonisolated(unsafe) static var awake: Set<String> = []
    nonisolated(unsafe) static var asked: [String] = []
    private static let lock = NSLock()

    static func requests(while work: () async throws -> Void) async rethrows -> [String] {
        lock.withLock { asked = [] }
        try await work()
        return lock.withLock { asked }
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}

    override func startLoading() {
        let url = request.url!, host = url.host()!
        let signed = request.value(forHTTPHeaderField: "Authorization") != nil
        let isAwake = Self.lock.withLock {
            Self.asked.append("\(host) \(signed ? "with token" : "probe")")
            return Self.awake.contains(host)
        }
        guard isAwake else {
            client?.urlProtocol(self, didFailWithError: URLError(.cannotConnectToHost))
            return
        }
        let response = HTTPURLResponse(url: url, statusCode: signed ? 200 : 401, httpVersion: nil, headerFields: nil)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data("pdf".utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
}

/// One after the other: they share the network.
@Suite(.serialized)
struct PreferredAddressTests {
    private let client = MacClient(
        MacConnection(name: "Mac", hosts: ["a.local", "10.0.0.2"], port: 8010, fingerprint: "00", token: "t"),
        protocols: [FakeNetwork.self], discover: { _ in [] })

    @Test func theAddressThatWorkedIsAskedRightAway() async throws {
        FakeNetwork.awake = ["a.local"]
        let first = try await FakeNetwork.requests { _ = try await client.pdf("1") }
        #expect(first.contains("a.local probe") && first.last == "a.local with token")
        let second = try await FakeNetwork.requests { _ = try await client.pdf("2") }
        #expect(second == ["a.local with token"])
    }

    @Test func anotherAddressTakesOverWhenTheMacMoved() async throws {
        FakeNetwork.awake = ["a.local"]
        _ = try await client.pdf("1")
        FakeNetwork.awake = ["10.0.0.2"]
        let moved = try await FakeNetwork.requests { _ = try await client.pdf("2") }
        #expect(moved.first == "a.local with token" && moved.last == "10.0.0.2 with token")
        let after = try await FakeNetwork.requests { _ = try await client.pdf("3") }
        #expect(after == ["10.0.0.2 with token"])
    }

    @Test func aMacThatIsGoneIsUnreachable() async throws {
        FakeNetwork.awake = ["a.local"]
        _ = try await client.pdf("1")
        FakeNetwork.awake = []
        await #expect(throws: APIError.unreachable) { _ = try await client.pdf("2") }
    }
}

struct BonjourTests {
    @Test func aCancelledSearchEndsAtOnce() async {
        let start = ContinuousClock.now
        let search = Task {
            await BonjourDiscovery.find(fingerprint: String(repeating: "a", count: 64), timeout: .seconds(30))
        }
        try? await Task.sleep(for: .milliseconds(100))
        search.cancel()
        #expect(await search.value.isEmpty)
        let early = Task {
            withUnsafeCurrentTask { $0?.cancel() }
            return await BonjourDiscovery.find(fingerprint: String(repeating: "a", count: 64), timeout: .seconds(30))
        }
        #expect(await early.value.isEmpty)
        #expect(ContinuousClock.now - start < .seconds(5))
    }
}
