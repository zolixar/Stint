import Foundation

extension Calendar {
    /// Whole calendar days from `start` to `end`, so 11 pm to 1 am is one day.
    func days(from start: Date, to end: Date) -> Int {
        dateComponents([.day], from: startOfDay(for: start), to: startOfDay(for: end)).day ?? 0
    }

    /// 9 am, `days` days from `now`: the same time the web app uses for follow-ups.
    func morning(inDays days: Int, from now: Date) -> Date {
        let day = date(byAdding: .day, value: days, to: now) ?? now
        return morning(of: day)
    }

    /// The first day whose 9 am is still ahead: today early in the morning, otherwise tomorrow.
    func nextMorning(after now: Date) -> Date {
        let today = morning(of: now)
        return today > now ? today : morning(inDays: 1, from: now)
    }

    func morning(of day: Date) -> Date {
        date(bySettingHour: 9, minute: 0, second: 0, of: day) ?? day
    }
}

enum DayText {
    static func relative(_ date: Date, now: Date = .now, calendar: Calendar = .current) -> String {
        switch calendar.days(from: now, to: date) {
        case 0: "today"
        case 1: "tomorrow"
        case -1: "yesterday"
        case let days where days < 0: "\(-days) days ago"
        case let days: "in \(days) days"
        }
    }

    static func followUp(_ date: Date, now: Date = .now, calendar: Calendar = .current) -> String {
        let when = relative(date, now: now, calendar: calendar)
        return calendar.days(from: now, to: date) < 0 ? "Follow-up was due \(when)" : "Follow up \(when)"
    }

    static func synced(_ date: Date, now: Date = .now) -> String {
        let seconds = now.timeIntervalSince(date)
        if seconds < 60 { return "just now" }
        let formatter = RelativeDateTimeFormatter()
        formatter.unitsStyle = .full
        return formatter.localizedString(for: date, relativeTo: now)
    }
}

extension Int {
    /// "1 offer", "2 offers".
    func counted(_ noun: String) -> String { "\(self) \(noun)\(self == 1 ? "" : "s")" }
}
