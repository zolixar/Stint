import Foundation

/// Splits an archived job description into blocks SwiftUI can lay out. Covers what the
/// snapshot extractor writes (headings, lists, paragraphs); anything else stays as text.
enum ListingText {
    enum Block: Equatable, Sendable {
        case heading(String)
        case bullet(String, marker: String)
        case paragraph(String)
    }

    static func blocks(_ markdown: String) -> [Block] {
        // Normalize CRLF/CR before splitting: in Swift, "\r\n" is a single grapheme cluster
        // that does not match `split(separator: "\n")`.
        let normalized = markdown
            .replacingOccurrences(of: "\r\n", with: "\n")
            .replacingOccurrences(of: "\r", with: "\n")

        var blocks: [Block] = []
        var paragraph: [String] = []

        func flush() {
            if !paragraph.isEmpty { blocks.append(.paragraph(paragraph.joined(separator: " "))) }
            paragraph = []
        }

        for raw in normalized.split(separator: "\n", omittingEmptySubsequences: false) {
            let line = raw.trimmingCharacters(in: .whitespaces)
            if line.isEmpty {
                flush()
            } else if let match = line.wholeMatch(of: /#{1,6}\s+(.+?)(?:\s+#+)?\s*/) {
                flush()
                blocks.append(.heading(String(match.1)))
            } else if let match = line.wholeMatch(of: /[-*+•]\s+(.+)/) {
                flush()
                blocks.append(.bullet(String(match.1), marker: "•"))
            } else if let match = line.wholeMatch(of: /(\d{1,3}[.)])\s+(.+)/) {
                flush()
                blocks.append(.bullet(String(match.2), marker: String(match.1)))
            } else {
                paragraph.append(line)
            }
        }
        flush()
        return blocks
    }

    /// Bold, italics, code and safe http(s) links inside a block.
    static func inline(_ text: String) -> AttributedString {
        guard var parsed = try? AttributedString(
            markdown: text,
            options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))
        else { return AttributedString(text) }
        for run in parsed.runs {
            if let link = run.link,
               let scheme = link.scheme?.lowercased(),
               scheme != "http" && scheme != "https" {
                parsed[run.range].link = nil
            }
        }
        return parsed
    }
}
