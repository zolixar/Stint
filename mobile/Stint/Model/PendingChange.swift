import Foundation

/// A change made on this phone that the Mac hasn't confirmed yet. It is kept on disk until it
/// has, so updating a status on the train is never lost.
struct PendingChange: Codable, Hashable, Identifiable, Sendable {
    enum Kind: Codable, Hashable, Sendable {
        case status(from: ApplicationStatus, to: ApplicationStatus)
        case followUp(Date?)
    }

    let id: UUID
    let applicationID: Int
    let madeAt: Date
    let kind: Kind

    init(id: UUID = UUID(), applicationID: Int, madeAt: Date, kind: Kind) {
        self.id = id
        self.applicationID = applicationID
        self.madeAt = madeAt
        self.kind = kind
    }

    var isFollowUp: Bool {
        if case .followUp = kind { true } else { false }
    }
}

extension JobApplication {
    /// What to show: the Mac's copy with this phone's unsent changes on top.
    func applying(_ changes: [PendingChange]) -> JobApplication {
        var copy = self
        for change in changes where change.applicationID == id {
            switch change.kind {
            case .followUp(let date):
                copy.nextFollowUpAt = date
            case .status(_, let to):
                guard copy.status != to else { continue }
                copy.status = to
                copy.history.append(
                    HistoryItem(toStatus: to, source: .manual, changedAt: change.madeAt))
                if to != .saved, copy.appliedAt == nil { copy.appliedAt = change.madeAt }
            }
        }
        return copy
    }
}
