import Foundation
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

    @Test func aResumeFromStintSaysWhatItIs() {
        func document(_ kind: Document.Kind) -> Document {
            Document(sha256: "ab", name: "Jo-Resume.pdf", kind: kind, sizeBytes: 1, createdAt: .now)
        }
        #expect(document(.compiled).title == "Your resume for this job")
        #expect(document(.folder).title == "Jo-Resume.pdf")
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

    @Test func acceptsIPv6Hosts() throws {
        let link = try #require(parseLink(
            "v=1&name=Mac&host=fe80::1&host=2001:db8::1&port=8010&fp=\(fingerprint)&code=x"))
        #expect(link.hosts == ["fe80::1", "2001:db8::1"])
    }

    @Test func refusesOtherAddresses() {
        #expect(PairingLink(URL(string: "https://pair?v=1")!) == nil)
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
}
