import SwiftUI

struct SettingsView: View {
    /// A code was read. The question whether to pair has to wait until this sheet is gone.
    let onPair: (PairingLink) -> Void

    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @AppStorage(Accent.key) private var accent = Accent.ink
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
                            RowIcon("laptopcomputer")
                            VStack(alignment: .leading, spacing: 2) {
                                Text(model.connection?.name ?? "")
                                    .textRole(.row)
                                SyncLine()
                            }
                        }
                        Button {
                            Task { await model.sync() }
                        } label: {
                            Label("Sync now", systemImage: "arrow.clockwise")
                                .textRole(.row)
                        }
                        .disabled(model.syncState == .syncing)
                    }
                    Section {
                        switch model.permission {
                        case nil: ProgressView()
                        case .allowed:
                            HStack(spacing: 12) {
                                RowIcon("bell.badge.fill")
                                Text("Follow-up reminders are on")
                                    .textRole(.row)
                            }
                        case .notAsked:
                            Button {
                                Task { await model.allowReminders() }
                            } label: {
                                HStack(spacing: 12) {
                                    RowIcon("bell.badge")
                                    Text("Turn on follow-up reminders")
                                        .textRole(.row)
                                }
                            }
                        case .denied:
                            Button {
                                if let url = URL(string: UIApplication.openNotificationSettingsURLString) {
                                    openURL(url)
                                }
                            } label: {
                                HStack(spacing: 12) {
                                    RowIcon("bell.slash")
                                    Text("Allow notifications in Settings")
                                        .textRole(.row)
                                }
                            }
                        }
                    } footer: {
                        SectionNote("Reminders go off at 9 am on the day, or at the time set on your Mac, even without a connection. A date you set on your Mac reaches this iPhone the next time you open Stint here.")
                    }
                    Section {
                        AccentPicker(accent: $accent)
                    } header: {
                        SectionTitle("Accent color")
                    } footer: {
                        SectionNote("For buttons and links on this iPhone. The stages keep their own colors.")
                    }
                    Section {
                        if CodeScanner.isSupported {
                            Button {
                                scans = true
                            } label: {
                                HStack(spacing: 12) {
                                    RowIcon("qrcode.viewfinder")
                                    Text("Scan a new code")
                                        .textRole(.row)
                                }
                            }
                        }
                        LabeledContent("Paste the link") {
                            PasteButton(payloadType: String.self) { strings in
                                Task { @MainActor in paste(strings.first ?? "") }
                            }
                            .buttonBorderShape(.capsule)
                            .tint(accent.underWhite)
                        }
                        if let problem { Text(problem).foregroundStyle(DS.Colors.alert) }
                    } header: {
                        SectionTitle("Pair again")
                    } footer: {
                        SectionNote("If this iPhone stopped finding your Mac. The copies here stay until the new pairing works.")
                    }
                    Section {
                        Button(role: .destructive) {
                            confirmsUnpair = true
                        } label: {
                            HStack(spacing: 12) {
                                RowIcon("trash", color: DS.Colors.alert)
                                Text("Unpair this iPhone")
                                    .textRole(.row)
                                    .foregroundStyle(DS.Colors.alert)
                            }
                        }
                    } footer: {
                        SectionNote("Erases the applications and PDFs on this iPhone. Nothing on your Mac changes.")
                    }
                }
                .paperRows()
            }
            .onAppCanvas()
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

/// One circle for each accent, with a mark in the chosen one. Its name is written above them.
private struct AccentPicker: View {
    @Binding var accent: Accent

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(accent.name)
                .textRole(.row)
                .foregroundStyle(DS.Colors.ink)
                .accessibilityHidden(true)
            HStack(spacing: 0) {
                ForEach(Accent.allCases, id: \.self) { option in
                    Button { accent = option } label: {
                        Circle()
                            .fill(option.color)
                            .frame(width: 30, height: 30)
                            .overlay {
                                if option == accent {
                                    Image(systemName: "checkmark")
                                        .font(.system(size: 13, weight: .bold))
                                        .foregroundStyle(DS.Colors.onSignal)
                                }
                            }
                            .frame(maxWidth: .infinity, minHeight: 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(option.name)
                    .accessibilityAddTraits(option == accent ? .isSelected : [])
                }
            }
            .padding(.horizontal, -8)
        }
        .sensoryFeedback(.selection, trigger: accent)
    }
}
