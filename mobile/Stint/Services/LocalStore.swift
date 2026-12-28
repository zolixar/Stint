import CryptoKit
import Foundation

/// Everything the phone keeps for offline use. It can all be fetched again from the Mac, so it
/// is left out of iCloud and computer backups: resumes stay on your own devices.
struct LocalStore: Sendable {
    struct Snapshot: Codable, Equatable, Sendable {
        var applications: [JobApplication] = []
        var etag: String?
        var syncedAt: Date?
    }

    struct WrongContent: Error {}

    /// Serializes PDF writes against `erase()` so a detached download can never recreate files
    /// on disk after the user unpairs or the Mac revokes this phone.
    private final class Gate: @unchecked Sendable {
        private let lock = NSLock()
        private var currentGeneration = 0

        func generation() -> Int {
            lock.withLock { currentGeneration }
        }

        func withLock<T>(_ body: (inout Int) throws -> T) rethrows -> T {
            try lock.withLock { try body(&currentGeneration) }
        }
    }

    private let folder: URL
    private let gate = Gate()

    init(folder: URL) { self.folder = folder }

    static var standard: LocalStore {
        LocalStore(folder: .applicationSupportDirectory.appending(path: "Stint", directoryHint: .isDirectory))
    }

    var generation: Int { gate.generation() }

    var hasFiles: Bool { FileManager.default.fileExists(atPath: folder.path(percentEncoded: false)) }

    private var snapshotURL: URL { folder.appending(path: "applications.json") }
    private var outboxURL: URL { folder.appending(path: "outbox.json") }
    private var pdfFolder: URL { folder.appending(path: "pdfs", directoryHint: .isDirectory) }

    private func prepare() throws {
        try FileManager.default.createDirectory(at: pdfFolder, withIntermediateDirectories: true)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        var folder = folder
        try folder.setResourceValues(values)
    }

    private func read<T: Decodable>(_ url: URL) -> T? {
        (try? Data(contentsOf: url)).flatMap { try? JSONDecoder().decode(T.self, from: $0) }
    }

    private func write(_ value: some Encodable, to url: URL) throws {
        try gate.withLock { _ in
            try prepare()
            // Plain JSON, not the backend's snake_case: that turns applicationID into applicationId.
            try JSONEncoder().encode(value).write(
                to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        }
    }

    func loadSnapshot() -> Snapshot { read(snapshotURL) ?? Snapshot() }
    func save(_ snapshot: Snapshot) throws { try write(snapshot, to: snapshotURL) }

    func loadOutbox() -> [PendingChange] { read(outboxURL) ?? [] }
    func save(_ outbox: [PendingChange]) throws { try write(outbox, to: outboxURL) }

    /// Where the PDF is, or nil if it hasn't been downloaded.
    func pdf(_ sha256: String) -> URL? {
        let url = pdfFolder.appending(path: "\(sha256).pdf")
        return FileManager.default.fileExists(atPath: url.path(percentEncoded: false)) ? url : nil
    }

    /// Keeps a PDF only if it is byte for byte the one that was asked for, and no `erase()`
    /// happened since `expectedGeneration` was captured.
    func savePDF(_ data: Data, sha256: String, expectedGeneration: Int? = nil) throws {
        guard SHA256.hash(data: data).hex == sha256 else { throw WrongContent() }
        try gate.withLock { gen in
            if let expectedGeneration, gen != expectedGeneration { return }
            try prepare()
            try data.write(
                to: pdfFolder.appending(path: "\(sha256).pdf"),
                options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        }
    }

    /// A saved PDF that can't be opened is worth nothing, and would never be fetched again.
    func removePDF(_ sha256: String) {
        gate.withLock { _ in
            try? FileManager.default.removeItem(at: pdfFolder.appending(path: "\(sha256).pdf"))
        }
    }

    func removePDFs(except kept: Set<String>) {
        gate.withLock { _ in
            let files = (try? FileManager.default.contentsOfDirectory(
                at: pdfFolder, includingPropertiesForKeys: nil)) ?? []
            for file in files where !kept.contains(file.deletingPathExtension().lastPathComponent) {
                try? FileManager.default.removeItem(at: file)
            }
        }
    }

    func erase() {
        gate.withLock { gen in
            gen += 1
            try? FileManager.default.removeItem(at: folder)
        }
    }
}
