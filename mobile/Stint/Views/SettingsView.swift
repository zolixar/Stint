import SwiftUI

struct SettingsView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @State private var confirmsUnpair = false

    var body: some View {
        NavigationStack {
            List {
                Group {
                    Section {
                        LabeledContent("Paired with", value: model.connection?.name ?? "")
                        SyncLine()
                        Button("Sync now") { Task { await model.sync() } }
                            .disabled(model.syncState == .syncing)
                    }
                    Section {
                        switch model.permission {
                        case nil: ProgressView()
                        case .allowed: Text("Follow-up reminders are on")
                        case .notAsked:
                            Button("Turn on follow-up reminders") {
                                Task { await model.allowReminders() }
                            }
                        case .denied:
                            Button("Allow notifications in Settings") {
                                if let url = URL(string: UIApplication.openNotificationSettingsURLString) {
                                    openURL(url)
                                }
                            }
                        }
                    } footer: {
                        Text("Reminders go off at 9 am on the day, or at the time set on your Mac, even without a connection. A date you set on your Mac reaches this iPhone the next time you open Stint here.")
                    }
                    Section {
                        Button("Unpair this iPhone", role: .destructive) { confirmsUnpair = true }
                    } footer: {
                        Text("Erases the applications and PDFs on this iPhone. Nothing on your Mac changes.")
                    }
                }
                .listRowBackground(Color.sheet)
            }
            .onPaper()
            .navigationTitle("Settings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
            }
            .confirmationDialog(
                "Unpair this iPhone?", isPresented: $confirmsUnpair, titleVisibility: .visible
            ) {
                Button("Unpair and erase", role: .destructive) {
                    dismiss()
                    Task { await model.unpair() }
                }
            } message: {
                if !model.pendingChanges.isEmpty {
                    Text("Changes that haven't reached your Mac yet will be lost.")
                }
            }
        }
    }
}
