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
                        Text("Allow it in Settings, or scan the code with the Camera app instead.")
                    } actions: {
                        Button("Open Settings") {
                            if let url = URL(string: UIApplication.openSettingsURLString) { openURL(url) }
                        }
                    }
                }
            }
            .background(Color.paper)
            .navigationTitle("Scan the code")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
            }
        }
        .task { mayUseCamera = await AVCaptureDevice.requestAccess(for: .video) }
    }

    private var hint: some View {
        Text(sawAnotherCode
            ? "That isn't a Stint code. On your Mac, open Phone and choose Pair an iPhone."
            : "Point this at the code on your Mac.")
            .multilineTextAlignment(.center)
            .padding(.horizontal, 18)
            .padding(.vertical, 12)
            .background(.regularMaterial, in: .rect(cornerRadius: 12))
            .padding(24)
    }

    private func read(_ text: String) {
        guard let link = URL(string: text).flatMap(PairingLink.init) else {
            sawAnotherCode = true
            return
        }
        onFound(link)
        dismiss()
    }
}

private struct CameraView: UIViewControllerRepresentable {
    let onRead: @MainActor (String) -> Void
    let onFailure: @MainActor () -> Void

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIViewController(context: Context) -> DataScannerViewController {
        let scanner = DataScannerViewController(
            recognizedDataTypes: [.barcode(symbologies: [.qr])], isHighlightingEnabled: true)
        scanner.delegate = context.coordinator
        return scanner
    }

    func updateUIViewController(_ scanner: DataScannerViewController, context: Context) {
        guard !scanner.isScanning else { return }
        do { try scanner.startScanning() } catch {
            // Not while SwiftUI is still updating this view.
            Task { onFailure() }
        }
    }

    static func dismantleUIViewController(_ scanner: DataScannerViewController, coordinator: Coordinator) {
        scanner.stopScanning()
    }

    final class Coordinator: NSObject, DataScannerViewControllerDelegate {
        private let view: CameraView

        init(_ view: CameraView) { self.view = view }

        func dataScanner(
            _ scanner: DataScannerViewController, didAdd added: [RecognizedItem], allItems: [RecognizedItem]
        ) {
            for case .barcode(let code) in added {
                if let text = code.payloadStringValue { view.onRead(text) }
            }
        }

        func dataScanner(
            _ scanner: DataScannerViewController,
            becameUnavailableWithError error: DataScannerViewController.ScanningUnavailable
        ) {
            view.onFailure()
        }
    }
}
