import AVFoundation
import SwiftUI
import VisionKit

/// Reads the pairing code off the Mac's screen. Only a Stint code closes it.
struct CodeScanner: View {
    let onFound: (PairingLink) -> Void

    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    /// Nil until iOS has asked, or already knows.
    @State private var mayUseCamera: Bool?
    @State private var sawAnotherCode = false
    @AppStorage(Accent.key) private var accent = Accent.ink

    /// False in the Simulator and on phones without the hardware for it.
    static var isSupported: Bool { DataScannerViewController.isSupported }

    var body: some View {
        NavigationStack {
            Group {
                switch mayUseCamera {
                case nil:
                    ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
                case true?:
                    CameraView(onRead: read, onFailure: { mayUseCamera = false })
                        .ignoresSafeArea(edges: .bottom)
                        .overlay(alignment: .bottom) { hint }
                case false?:
                    ContentUnavailableView {
                        Label("Stint can't use the camera", systemImage: "camera")
                    } description: {
                        Text(sawAnotherCode ? Self.wrongCode : "Allow it in Settings, or choose Copy link on your Mac and paste it here.")
                    } actions: {
                        Button("Open Settings") {
                            if let url = URL(string: UIApplication.openSettingsURLString) { openURL(url) }
                        }
                        .buttonStyle(PrimaryButtonStyle())
                        PasteButton(payloadType: String.self) { strings in
                            Task { @MainActor in _ = read(strings.first ?? "") }
                        }
                        .buttonBorderShape(.capsule)
                        .tint(accent.underWhite)
                    }
                }
            }
            .background(DS.Colors.canvasApp)
            .navigationTitle("Scan the code")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
            }
        }
        .task {
            // Allowed here, it can still be off for every app, as Screen Time can do.
            let isAllowed = await AVCaptureDevice.requestAccess(for: .video)
            mayUseCamera = isAllowed && DataScannerViewController.isAvailable
        }
    }

    private static let wrongCode = "That isn't a Stint code. On your Mac, open Phone and choose Pair an iPhone."

    private var hint: some View {
        Text(sawAnotherCode ? Self.wrongCode : "Point this at the code on your Mac.")
            .multilineTextAlignment(.center)
            .padding(.horizontal, 18)
            .padding(.vertical, 12)
            .glass(in: RoundedRectangle(cornerRadius: DS.Radius.media, style: .continuous))
            .padding(24)
    }

    private func read(_ text: String) -> Bool {
        guard let link = PairingLink(pasted: text) else {
            if !sawAnotherCode { AccessibilityNotification.Announcement(Self.wrongCode).post() }
            sawAnotherCode = true
            return false
        }
        onFound(link)
        dismiss()
        return true
    }
}

private struct CameraView: UIViewControllerRepresentable {
    /// Returns whether this was the code to find. Nothing is read after that.
    let onRead: @MainActor (String) -> Bool
    let onFailure: @MainActor () -> Void

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIViewController(context: Context) -> ScannerHost {
        let host = ScannerHost()
        host.scanner.delegate = context.coordinator
        host.onFailure = { [coordinator = context.coordinator] in coordinator.view.onFailure() }
        return host
    }

    func updateUIViewController(_ host: ScannerHost, context: Context) {
        context.coordinator.view = self
    }

    static func dismantleUIViewController(_ host: ScannerHost, coordinator: Coordinator) {
        host.scanner.stopScanning()
    }

    /// Starts the camera once the scanner is on screen. Started earlier it fails, which looks the
    /// same as not being allowed to use it.
    final class ScannerHost: UIViewController {
        let scanner = DataScannerViewController(
            recognizedDataTypes: [.barcode(symbologies: [.qr])], isHighlightingEnabled: true)
        var onFailure: @MainActor () -> Void = {}

        override func viewDidLoad() {
            super.viewDidLoad()
            addChild(scanner)
            scanner.view.frame = view.bounds
            scanner.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
            view.addSubview(scanner.view)
            scanner.didMove(toParent: self)
        }

        override func viewDidAppear(_ animated: Bool) {
            super.viewDidAppear(animated)
            guard !scanner.isScanning else { return }
            do { try scanner.startScanning() } catch { onFailure() }
        }

        override func viewWillDisappear(_ animated: Bool) {
            super.viewWillDisappear(animated)
            scanner.stopScanning()
        }
    }

    final class Coordinator: NSObject, DataScannerViewControllerDelegate {
        var view: CameraView
        private var didFind = false

        init(_ view: CameraView) { self.view = view }

        private func inspect(_ items: [RecognizedItem], in scanner: DataScannerViewController) {
            for case .barcode(let code) in items {
                guard !didFind, let text = code.payloadStringValue else { continue }
                if view.onRead(text) {
                    didFind = true
                    scanner.stopScanning()
                }
            }
        }

        func dataScanner(
            _ scanner: DataScannerViewController, didAdd added: [RecognizedItem], allItems: [RecognizedItem]
        ) {
            inspect(added, in: scanner)
        }

        func dataScanner(
            _ scanner: DataScannerViewController, didUpdate updated: [RecognizedItem], allItems: [RecognizedItem]
        ) {
            inspect(updated, in: scanner)
        }

        func dataScanner(
            _ scanner: DataScannerViewController,
            becameUnavailableWithError error: DataScannerViewController.ScanningUnavailable
        ) {
            if !didFind { view.onFailure() }
        }
    }
}
