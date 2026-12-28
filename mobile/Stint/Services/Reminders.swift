import Foundation
import UserNotifications

struct Reminder: Equatable, Sendable {
    let applicationID: Int
    let title: String
    let body: String
    let date: Date
}

enum ReminderPlan {
    /// iOS keeps at most 64 scheduled notifications per app.
    static let limit = 60

    /// One reminder per open application with a follow-up still ahead, soonest first.
    static func make(
        for applications: [JobApplication], now: Date, calendar: Calendar = .current
    ) -> [Reminder] {
        applications
            .compactMap { app -> Reminder? in
                // Less than a second ahead, the time would round down into the past and never come.
                guard !app.isSample, let date = app.activeFollowUp, date >= now.addingTimeInterval(1)
                else { return nil }
                var body = app.role
                if let applied = app.appliedAt {
                    let days = calendar.days(from: applied, to: date)
                    if days > 0 { body += ", applied \(days) \(days == 1 ? "day" : "days") ago" }
                }
                return Reminder(
                    applicationID: app.id, title: "Follow up with \(app.company)", body: body,
                    date: date)
            }
            .sorted { ($0.date, $0.applicationID) < ($1.date, $1.applicationID) }
            .prefix(limit)
            .map { $0 }
    }
}

enum ReminderPermission: Sendable { case notAsked, allowed, denied }

@MainActor
protocol ReminderScheduler {
    func permission() async -> ReminderPermission
    func askPermission() async
    /// Replaces everything scheduled before.
    func schedule(_ reminders: [Reminder]) async
    /// Clears pending and delivered notifications regardless of authorization status.
    func clearAll() async
}

extension ReminderScheduler {
    func clearAll() async {
        await schedule([])
    }
}

/// Follow-up reminders are scheduled on the phone itself. They go off without a connection,
/// and no push service ever learns where you applied.
struct NotificationReminders: ReminderScheduler {
    nonisolated static let applicationKey = "applicationID"

    private var center: UNUserNotificationCenter { .current() }

    func permission() async -> ReminderPermission {
        switch await center.notificationSettings().authorizationStatus {
        case .notDetermined: .notAsked
        case .denied: .denied
        default: .allowed
        }
    }

    func askPermission() async {
        _ = try? await center.requestAuthorization(options: [.alert, .sound])
    }

    private static func identifier(_ reminder: Reminder) -> String { "follow-up-\(reminder.applicationID)" }

    /// Takes out only what is no longer wanted. Removing everything first isn't finished when it
    /// returns, and could still take out what is added right after it.
    func schedule(_ reminders: [Reminder]) async {
        let wanted = Set(reminders.map(Self.identifier))
        let obsolete = await center.pendingNotificationRequests().map(\.identifier).filter { !wanted.contains($0) }
        if !obsolete.isEmpty { center.removePendingNotificationRequests(withIdentifiers: obsolete) }
        for reminder in reminders {
            let content = UNMutableNotificationContent()
            content.title = reminder.title
            content.body = reminder.body
            content.sound = .default
            content.userInfo = [Self.applicationKey: reminder.applicationID]
            let when = Calendar.current.dateComponents(
                [.year, .month, .day, .hour, .minute, .second], from: reminder.date)
            try? await center.add(
                UNNotificationRequest(
                    identifier: Self.identifier(reminder), content: content,
                    trigger: UNCalendarNotificationTrigger(dateMatching: when, repeats: false)))
        }
    }

    func clearAll() async {
        center.removeAllPendingNotificationRequests()
        center.removeAllDeliveredNotifications()
    }
}
