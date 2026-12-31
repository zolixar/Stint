import SwiftUI

/// The first screen, until this phone is paired with a Mac.
struct PairingGuide: View {
    @Environment(AppModel.self) private var model
    @AppStorage(Accent.key) private var accent = Accent.ink
    @State private var scans = false
    /// Kept until the scanner is gone: iOS shows one sheet at a time.
    @State private var scanned: PairingLink?

    private let canScan = CodeScanner.isSupported

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 24) {
                HStack(spacing: 10) {
                    Image(systemName: "text.alignleft")
                        .font(.system(size: 14, weight: .semibold))
                        .foregroundStyle(DS.Colors.onSignal)
                        .frame(width: 30, height: 30)
                        .background(DS.Colors.signal, in: RoundedRectangle(cornerRadius: DS.Radius.tile, style: .continuous))
                        .accessibilityHidden(true)
                    Text("stint")
                        .textRole(.heading)
                        .foregroundStyle(DS.Colors.ink)
                }

                VStack(alignment: .leading, spacing: 10) {
                    Text("Take your applications with you")
                        .textRole(.hero)
                        .foregroundStyle(DS.Colors.ink)
                        .accessibilityAddTraits(.isHeader)
                    Text("The resume you sent and the job description for every company, even without a connection. They come from Stint on your Mac, so set it up there first.")
                        .foregroundStyle(DS.Colors.inkMuted)
                }

                VStack(alignment: .leading, spacing: 16) {
                    step(1, "On your Mac, open Stint and choose Phone.")
                    step(2, "Turn on phone access, then choose Pair an iPhone.")
                    step(3, canScan
                        ? "Scan the code it shows."
                        : "Scan the code it shows with the Camera app, then tap the Stint link.")
                }
                .padding(20)
                .frame(maxWidth: .infinity, alignment: .leading)
                .paperCard()

                if canScan {
                    Button { scans = true } label: {
                        Label("Scan the code", systemImage: "qrcode.viewfinder")
                            .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(PrimaryButtonStyle())
                }

                VStack(alignment: .leading, spacing: 12) {
                    Text("Can't scan it? Choose Copy link on your Mac, then paste it here.")
                        .textRole(.secondary)
                        .foregroundStyle(DS.Colors.inkMuted)
                    PasteButton(payloadType: String.self) { strings in
                        Task { @MainActor in model.openPasted(strings.first ?? "") }
                    }
                    .buttonBorderShape(.capsule)
                    .tint(accent.underWhite)
                }
                .padding(18)
                .paperCard()

                Text("Both need to be on the same Wi-Fi. Your data goes straight from your Mac to this iPhone, encrypted, and nowhere else.")
                    .textRole(.caption)
                    .foregroundStyle(DS.Colors.inkMuted)
            }
            .padding(22)
            .frame(maxWidth: 560, alignment: .leading)
            .frame(maxWidth: .infinity)
        }
        .background {
            VStack(spacing: 0) {
                DS.Gradients.heroSky.frame(height: 420)
                DS.Colors.canvasApp
            }
            .ignoresSafeArea()
        }
        .sheet(isPresented: $scans) {
            if let link = scanned { model.pairingRequest = link }
            scanned = nil
        } content: {
            CodeScanner { scanned = $0 }
        }
    }

    private func step(_ number: Int, _ text: String) -> some View {
        HStack(alignment: .center, spacing: 14) {
            Text(number, format: .number)
                .textRole(.secondary)
                .fontWeight(.medium)
                .monospacedDigit()
                .foregroundStyle(DS.Colors.ink)
                .frame(width: 30, height: 30)
                .background(DS.Colors.cloud, in: RoundedRectangle(cornerRadius: DS.Radius.tile, style: .continuous))
            Text(text)
                .textRole(.secondary)
                .foregroundStyle(DS.Colors.ink)
        }
        .accessibilityElement(children: .combine)
    }
}

/// Any app or web page can open a stint:// link, so pairing always asks first.
struct ConfirmPairing: View {
    let link: PairingLink

    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var deviceName = UIDevice.current.name
    @State private var isPairing = false
    @State private var problem: String?

    private var trimmedName: String { deviceName.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        NavigationStack {
            Form {
                Group {
                    Section {
                        LabeledContent("Mac") {
                            Text(link.name).foregroundStyle(DS.Colors.inkMuted)
                        }
                        LabeledContent(link.hosts.count == 1 ? "Address" : "Addresses") {
                            VStack(alignment: .trailing) {
                                ForEach(link.hosts, id: \.self) {
                                    Text($0)
                                        .textRole(.secondary)
                                        .monospacedDigit()
                                        .foregroundStyle(DS.Colors.inkMuted)
                                }
                            }
                        }
                    } footer: {
                        SectionNote("Only continue if this is your Mac and you just opened its pairing code.")
                    }
                    Section {
                        TextField("This iPhone", text: $deviceName)
                            .submitLabel(.done)
                    } header: {
                        SectionTitle("Name shown on your Mac")
                    }
                    if let current = model.connection {
                        Section {
                            Label(replacing(current.name), systemImage: "exclamationmark.triangle")
                        }
                    }
                    if let problem {
                        Section { Text(problem).foregroundStyle(DS.Colors.alert) }
                    }
                }
                .paperRows()
            }
            .onAppCanvas()
            .navigationTitle("Pair with this Mac?")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }.disabled(isPairing)
                }
                ToolbarItem(placement: .confirmationAction) {
                    if isPairing {
                        ProgressView()
                    } else {
                        Button("Pair", action: pair)
                            .fontWeight(.semibold)
                            .disabled(trimmedName.isEmpty)
                    }
                }
            }
            .interactiveDismissDisabled(isPairing)
        }
    }

    private func replacing(_ name: String) -> String {
        let unsent = model.pendingChanges.isEmpty
            ? "" : " Changes that haven't reached it yet will be lost."
        return "This replaces the pairing with \(name) and erases its copies from this iPhone.\(unsent)"
    }

    private func pair() {
        isPairing = true
        problem = nil
        Task {
            problem = await model.pair(link, deviceName: String(trimmedName.prefix(100)))
            isPairing = false
        }
    }
}
