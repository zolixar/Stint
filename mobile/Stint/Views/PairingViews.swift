import SwiftUI

/// The first screen, until this phone is paired with a Mac.
struct PairingGuide: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 28) {
                VStack(alignment: .leading, spacing: 10) {
                    Text("Every application, in your pocket")
                        .font(.system(.largeTitle, design: .serif, weight: .semibold))
                        .foregroundStyle(.ink)
                    Text("The exact resume and job description for each company, even with no signal in the lobby.")
                        .foregroundStyle(.graphite)
                }
                VStack(alignment: .leading, spacing: 18) {
                    step(1, "On your Mac, open Stint and go to Phone.")
                    step(2, "Turn on phone access and choose Pair an iPhone.")
                    step(3, "Scan the code with the Camera app and tap the Stint link.")
                }
                VStack(alignment: .leading, spacing: 10) {
                    Text("Can't scan it? Copy the link on your Mac and paste it here.")
                        .font(.subheadline)
                        .foregroundStyle(.graphite)
                    PasteButton(payloadType: String.self) { strings in
                        Task { @MainActor in model.openPasted(strings.first ?? "") }
                    }
                }
                Text("Both need to be on the same Wi-Fi. Your data goes straight from your Mac to this iPhone, encrypted, and nowhere else.")
                    .font(.footnote)
                    .foregroundStyle(.graphite)
            }
            .padding(24)
            .frame(maxWidth: 560, alignment: .leading)
            .frame(maxWidth: .infinity)
        }
        .background(Color.paper)
    }

    private func step(_ number: Int, _ text: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 14) {
            Text(number, format: .number)
                .font(.system(.title2, design: .serif, weight: .semibold))
                .foregroundStyle(.bluePencil)
                .frame(minWidth: 18, alignment: .leading)
            Text(text).foregroundStyle(.ink)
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
                        LabeledContent("Address", value: link.hosts[0])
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
                        Button("Pair", action: pair).disabled(trimmedName.isEmpty)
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
