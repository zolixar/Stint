import SwiftUI

struct SettingsView: View {
    /// A code was read. The question whether to pair has to wait until this sheet is gone.
    let onPair: (PairingLink) -> Void

    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @State private var confirmsUnpair = false
    @State private var scans = false
    @State private var scanned: PairingLink?
    @State private var problem: String?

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
                        if CodeScanner.isSupported {
                            Button("Scan a new code") { scans = true }
                        }
                        LabeledContent("Paste the link") {
                            PasteButton(payloadType: String.self) { strings in
                                Task { @MainActor in paste(strings.first ?? "") }
                            }
                        }
                        if let problem { Text(problem).foregroundStyle(.redPencil) }
                    } header: {
                        SectionTitle("Pair again")
                    } footer: {
                        Text("If this iPhone stopped finding your Mac. The copies here stay until the new pairing works.")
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
            .sheet(isPresented: $scans) {
                if let scanned { pair(scanned) }
            } content: {
                CodeScanner { scanned = $0 }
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

    private func paste(_ text: String) {
        if let link = PairingLink(pasted: text) { pair(link) } else { problem = AppModel.notALink }
    }

    private func pair(_ link: PairingLink) {
        onPair(link)
        dismiss()
    }
}
