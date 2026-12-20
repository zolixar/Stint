import SwiftUI
import UserNotifications

@main
struct StintApp: App {
    @State private var model: AppModel
    private let notifications: NotificationTaps
    @Environment(\.scenePhase) private var scenePhase

    init() {
        let model = AppModel()
        _model = State(initialValue: model)
        notifications = NotificationTaps(model: model)
        UNUserNotificationCenter.current().delegate = notifications
    }

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(model)
                .tint(.bluePencil)
                .onOpenURL { model.open($0) }
                .onChange(of: scenePhase, initial: true) { _, phase in
                    guard phase == .active else { return }
                    Task {
                        if model.connection == nil {
                            await model.refreshReminders()
                        } else {
                            await model.sync()
                        }
                    }
                }
        }
    }
}

/// Opens the application a reminder is about.
private final class NotificationTaps: NSObject, UNUserNotificationCenterDelegate {
    private let model: AppModel

    init(model: AppModel) { self.model = model }

    func userNotificationCenter(
        _ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse
    ) async {
        let info = response.notification.request.content.userInfo
        guard let id = info[NotificationReminders.applicationKey] as? Int else { return }
        await MainActor.run { [model] in
            if model.application(id) != nil { model.path = [id] }
        }
    }

    func userNotificationCenter(
        _ center: UNUserNotificationCenter, willPresent notification: UNNotification
    ) async -> UNNotificationPresentationOptions { [.banner, .sound] }
}

struct RootView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        @Bindable var model = model
        Group {
            if model.connection == nil { PairingGuide() } else { ApplicationsView() }
        }
        .sheet(item: $model.pairingRequest) { ConfirmPairing(link: $0) }
        .alert(
            "Stint", isPresented: .init(
                get: { model.notice != nil }, set: { if !$0 { model.notice = nil } }),
            presenting: model.notice
        ) { _ in
            Button("OK") {}
        } message: {
            Text($0)
        }
    }
}
