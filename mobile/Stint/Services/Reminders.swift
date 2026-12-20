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
                guard let date = app.activeFollowUp, date > now else { return nil }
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

    func schedule(_ reminders: [Reminder]) async {
        center.removeAllPendingNotificationRequests()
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
                    identifier: "follow-up-\(reminder.applicationID)", content: content,
                    trigger: UNCalendarNotificationTrigger(dateMatching: when, repeats: false)))
        }
    }

    func clearAll() async {
        center.removeAllPendingNotificationRequests()
        center.removeAllDeliveredNotifications()
    }
}
