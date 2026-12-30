import SwiftUI

/// The first screen, until this phone is paired with a Mac.
struct PairingGuide: View {
    @Environment(AppModel.self) private var model
    @State private var scans = false
    /// Kept until the scanner is gone: iOS shows one sheet at a time.
    @State private var scanned: PairingLink?

    private let canScan = CodeScanner.isSupported

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 24) {
                HStack(spacing: 10) {
                    TintedIconTile(systemName: "text.alignleft", color: DS.Colors.green, size: 30)
                    Text("stint")
                        .font(.system(size: 17, weight: .bold, design: .monospaced))
                        .foregroundStyle(.ink)
                }

                VStack(alignment: .leading, spacing: 10) {
                    Text("Take your applications with you")
                        .font(.system(.largeTitle, design: .rounded, weight: .bold))
                        .foregroundStyle(.ink)
                        .accessibilityAddTraits(.isHeader)
                    Text("The resume you sent and the job description for every company, even without a connection. They come from Stint on your Mac, so set it up there first.")
                        .foregroundStyle(.graphite)
                }

                VStack(alignment: .leading, spacing: 16) {
                    step(1, "On your Mac, open Stint and choose Phone.")
                    step(2, "Turn on phone access, then choose Pair an iPhone.")
                    step(3, canScan
                        ? "Scan the code it shows."
                        : "Scan the code it shows with the Camera app, then tap the Stint link.")
                }
                .padding(20)
                .topLitCard(radius: DS.Radius.card)

                if canScan {
                    Button { scans = true } label: {
                        Label("Scan the code", systemImage: "qrcode.viewfinder")
                            .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(TactilePrimaryButtonStyle())
                }

                VStack(alignment: .leading, spacing: 12) {
                    Text("Can't scan it? Choose Copy link on your Mac, then paste it here.")
                        .font(.subheadline)
                        .foregroundStyle(.graphite)
                    PasteButton(payloadType: String.self) { strings in
                        Task { @MainActor in model.openPasted(strings.first ?? "") }
                    }
                }
                .padding(18)
                .topLitCard(radius: DS.Radius.well)

                Text("Both need to be on the same Wi-Fi. Your data goes straight from your Mac to this iPhone, encrypted, and nowhere else.")
                    .font(.footnote)
                    .foregroundStyle(.inkFaint)
            }
            .padding(22)
            .frame(maxWidth: 560, alignment: .leading)
            .frame(maxWidth: .infinity)
        }
        .background(Color.paper)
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
                .font(.system(.subheadline, design: .rounded, weight: .bold))
                .monospacedDigit()
                .foregroundStyle(DS.Colors.green)
                .frame(width: 30, height: 30)
                .background(
                    DS.Colors.green.opacity(0.15),
                    in: RoundedRectangle(cornerRadius: DS.Radius.iconTile, style: .continuous)
                )
            Text(text)
                .font(.system(.subheadline, design: .rounded, weight: .medium))
                .foregroundStyle(.ink)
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
                        LabeledContent("Mac", value: link.name)
                        LabeledContent(link.hosts.count == 1 ? "Address" : "Addresses") {
                            VStack(alignment: .trailing) {
                                ForEach(link.hosts, id: \.self) {
                                    Text($0)
                                        .font(.system(.footnote, design: .monospaced))
                                        .monospacedDigit()
                                }
                            }
                        }
                    } footer: {
                        Text("Only continue if this is your Mac and you just opened its pairing code.")
                    }
                    Section("Name shown on your Mac") {
                        TextField("This iPhone", text: $deviceName)
                            .submitLabel(.done)
                    }
                    if let current = model.connection {
                        Section {
                            Text(replacing(current.name))
                                .foregroundStyle(.redPencil)
                        }
                    }
                    if let problem {
                        Section { Text(problem).foregroundStyle(.redPencil) }
                    }
                }
                .listRowBackground(Color.sheet)
            }
            .onPaper()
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
