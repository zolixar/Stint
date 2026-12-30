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
                        HStack(spacing: 12) {
                            TintedIconTile(systemName: "laptopcomputer", color: DS.Colors.green)
                            VStack(alignment: .leading, spacing: 2) {
                                Text(model.connection?.name ?? "")
                                    .font(.system(.body, design: .rounded, weight: .semibold))
                                SyncLine()
                            }
                        }
                        Button {
                            Task { await model.sync() }
                        } label: {
                            Label("Sync now", systemImage: "arrow.clockwise")
                                .font(.system(.body, design: .rounded, weight: .semibold))
                        }
                        .disabled(model.syncState == .syncing)
                    }
                    Section {
                        switch model.permission {
                        case nil: ProgressView()
                        case .allowed:
                            HStack(spacing: 12) {
                                TintedIconTile(systemName: "bell.badge.fill", color: DS.Colors.green)
                                Text("Follow-up reminders are on")
                                    .font(.system(.body, design: .rounded, weight: .medium))
                            }
                        case .notAsked:
                            Button {
                                Task { await model.allowReminders() }
                            } label: {
                                HStack(spacing: 12) {
                                    TintedIconTile(systemName: "bell.badge", color: DS.Colors.amber)
                                    Text("Turn on follow-up reminders")
                                        .font(.system(.body, design: .rounded, weight: .semibold))
                                }
                            }
                        case .denied:
                            Button {
                                if let url = URL(string: UIApplication.openNotificationSettingsURLString) {
                                    openURL(url)
                                }
                            } label: {
                                HStack(spacing: 12) {
                                    TintedIconTile(systemName: "bell.slash", color: DS.Colors.red)
                                    Text("Allow notifications in Settings")
                                        .font(.system(.body, design: .rounded, weight: .semibold))
                                }
                            }
                        }
                    } footer: {
                        Text("Reminders go off at 9 am on the day, or at the time set on your Mac, even without a connection. A date you set on your Mac reaches this iPhone the next time you open Stint here.")
                    }
                    Section {
                        if CodeScanner.isSupported {
                            Button {
                                scans = true
                            } label: {
                                HStack(spacing: 12) {
                                    TintedIconTile(systemName: "qrcode.viewfinder", color: DS.Colors.blue)
                                    Text("Scan a new code")
                                        .font(.system(.body, design: .rounded, weight: .semibold))
                                }
                            }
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
                        Button(role: .destructive) {
                            confirmsUnpair = true
                        } label: {
                            HStack(spacing: 12) {
                                TintedIconTile(systemName: "trash", color: DS.Colors.destructive)
                                Text("Unpair this iPhone")
                                    .font(.system(.body, design: .rounded, weight: .semibold))
                                    .foregroundStyle(.redPencil)
                            }
                        }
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
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }.fontWeight(.semibold)
                }
            }
            .sheet(isPresented: $scans) {
                if let found = scanned {
                    scanned = nil
                    pair(found)
                }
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
