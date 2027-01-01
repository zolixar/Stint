import Foundation

enum ApplicationStatus: String, Codable, CaseIterable, Sendable {
    case saved = "Saved"
    case applied = "Applied"
    case assessment = "OA"
    case interview = "Interview"
    case offer = "Offer"
    case rejected = "Rejected"
    case ghosted = "Ghosted"

    /// The same wording as the web app.
    var label: String {
        switch self {
        case .assessment: "Online assessment"
        case .interview: "Interviewing"
        case .ghosted: "No reply"
        default: rawValue
        }
    }

    var isClosed: Bool { self == .rejected || self == .ghosted }

    /// Furthest along first, closed last: the order of the list.
    static let byProgress: [ApplicationStatus] = [
        .offer, .interview, .assessment, .applied, .saved, .ghosted, .rejected,
    ]
}

/// A PDF that belongs to an application, identified by the hash of its exact bytes.
struct Document: Codable, Hashable, Identifiable, Sendable {
    enum Kind: String, Codable, Sendable { case compiled, folder }

    let sha256: String
    let name: String
    let kind: Kind
    let sizeBytes: Int
    let createdAt: Date

    var id: String { sha256 }

    /// The file name matters once the PDF leaves the app; in it, what it is says more.
    var title: String { kind == .compiled ? "Your resume for this job" : name }

    /// Where it comes from and when, with the time: two copies can be from one day.
    var origin: String {
        let when = createdAt.formatted(.dateTime.month().day().hour().minute())
        return kind == .compiled ? "Made in Stint \(when)" : "From a folder on your Mac, \(when)"
    }
}

struct HistoryItem: Codable, Hashable, Sendable {
    enum Source: String, Codable, Sendable { case manual, email }

    let toStatus: ApplicationStatus
    let source: Source
    let changedAt: Date
}

/// What the Mac worked out for the interview: what the job asks for, and where you have it.
struct InterviewBrief: Codable, Hashable, Sendable {
    enum Coverage: String, Codable, Sendable { case missing, cut, shown }

    struct Point: Codable, Hashable, Sendable {
        let keyword: String
        let coverage: Coverage
        /// The line of the resume that shows it.
        let evidence: String?
        /// Up to three resume lines showing this keyword (absent from older Mac builds).
        let evidences: [String]?

        init(keyword: String, coverage: Coverage, evidence: String?, evidences: [String]? = nil) {
            self.keyword = keyword
            self.coverage = coverage
            self.evidence = evidence
            self.evidences = evidences
        }

        /// All evidence lines to show under this keyword, falling back to `evidence`.
        var evidenceLines: [String] {
            if let evidences, !evidences.isEmpty { return evidences }
            return evidence.map { [$0] } ?? []
        }
    }

    let points: [Point]
    let notes: [String]
}

struct JobApplication: Codable, Hashable, Identifiable, Sendable {
    let id: Int
    let company: String
    let role: String
    var status: ApplicationStatus
    let jobUrl: String?
    let description: String?
    var appliedAt: Date?
    var nextFollowUpAt: Date?
    let lastEmailAt: Date?
    let updatedAt: Date
    let documents: [Document]
    var history: [HistoryItem]
    // Missing from what an older Stint on the Mac sends.
    var sample: Bool? = nil
    var brief: InterviewBrief? = nil

    /// Made up, for looking around in Stint.
    var isSample: Bool { sample == true }

    /// Follow-ups stop mattering once an application is closed.
    var activeFollowUp: Date? { status.isClosed ? nil : nextFollowUpAt }

    /// The listing's address, if it is a web page. Anything else isn't offered as a link.
    var listingURL: URL? {
        guard let jobUrl, let url = URL(string: jobUrl),
              let scheme = url.scheme?.lowercased(), ["http", "https"].contains(scheme)
        else { return nil }
        return url
    }

    /// Matches company, role, archived description, or interview brief keywords/notes offline.
    func matches(search query: String) -> Bool {
        if company.localizedStandardContains(query) || role.localizedStandardContains(query) {
            return true
        }
        if let description, description.localizedStandardContains(query) {
            return true
        }
        if let brief {
            if brief.points.contains(where: { point in
                point.keyword.localizedStandardContains(query)
                    || point.evidenceLines.contains { $0.localizedStandardContains(query) }
            }) {
                return true
            }
            if brief.notes.contains(where: { $0.localizedStandardContains(query) }) {
                return true
            }
        }
        return false
    }
}

/// JSON in the backend's format: snake_case keys and ISO 8601 dates, with or without
/// fractional seconds.
enum StintJSON {
    static func parseDate(_ text: String) -> Date? {
        (try? Date(text, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true)))
            ?? (try? Date(text, strategy: Date.ISO8601FormatStyle()))
    }

    static func format(_ date: Date) -> String {
        date.formatted(Date.ISO8601FormatStyle(includingFractionalSeconds: true))
    }

    static var decoder: JSONDecoder {
        let decoder = JSONDecoder()
        decoder.keyDecodingStrategy = .convertFromSnakeCase
        decoder.dateDecodingStrategy = .custom { decoder in
            let container = try decoder.singleValueContainer()
            let text = try container.decode(String.self)
            guard let date = parseDate(text) else {
                throw DecodingError.dataCorruptedError(
                    in: container, debugDescription: "not an ISO 8601 date: \(text)")
            }
            return date
        }
        return decoder
    }

    static var encoder: JSONEncoder {
        let encoder = JSONEncoder()
        encoder.keyEncodingStrategy = .convertToSnakeCase
        encoder.dateEncodingStrategy = .custom { date, encoder in
            var container = encoder.singleValueContainer()
            try container.encode(format(date))
        }
        return encoder
    }
}
