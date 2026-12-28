import SwiftUI
import UserNotifications

@main
struct StintApp: App {
    @State private var model: AppModel
    private let notifications: NotificationTaps
    @Environment(\.scenePhase) private var scenePhase

    init() {
        let store = LocalStore.standard
        let connections = KeychainConnectionStore()
        FreshInstall.clean(connections, store: store)
        let model = AppModel(store: store, connections: connections)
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
                    Task { await model.becameActive() }
                }
                .onReceive(
                    NotificationCenter.default.publisher(for: .NSCalendarDayChanged).receive(on: RunLoop.main)
                ) { _ in model.dayMayHaveChanged() }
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
    /// The notice on screen. Between two of them this is nil for a moment: iOS only shows the next
    /// alert after it has seen the last one go.
    @State private var shown: String?
    @State private var isBetween = false

    var body: some View {
        @Bindable var model = model
        Group {
            if model.connection == nil { PairingGuide() } else { ApplicationsView() }
        }
        // Another code opened meanwhile is another question, not the same one with new words.
        .sheet(item: $model.pairingRequest) { ConfirmPairing(link: $0).id($0.id) }
        .alert(
            "Stint", isPresented: .init(get: { shown != nil }, set: { if !$0 { dismissed() } }),
            presenting: shown
        ) { _ in
            Button("OK") {}
        } message: {
            Text($0)
        }
        .onChange(of: model.notice, initial: true) { showNext() }
    }

    private func showNext() {
        if shown == nil, !isBetween { shown = model.notice }
    }

    private func dismissed() {
        guard shown != nil else { return }
        isBetween = true
        shown = nil
        model.notice = nil
        Task {
            try? await Task.sleep(for: .milliseconds(500))
            isBetween = false
            showNext()
        }
    }
}
