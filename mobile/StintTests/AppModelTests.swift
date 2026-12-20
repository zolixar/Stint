import CryptoKit
import Foundation
import Testing

@testable import Stint

/// A Mac in memory, with the same rules as the backend.
actor FakeMac: MacAPI {
    var applications: [JobApplication]
    var files: [String: Data] = [:]
    var failure: APIError?
    var version = 1
    private(set) var received: [PendingChange] = []
    private(set) var downloads = 0

    init(_ applications: [JobApplication]) { self.applications = applications }

    func set(failure: APIError?) { self.failure = failure }
    func set(files: [String: Data]) { self.files = files }
    func replace(_ applications: [JobApplication]) {
        self.applications = applications
        version += 1
    }

    private func answer() throws(APIError) {
        if let failure { throw failure }
    }

    func sync(etag: String?) async throws(APIError) -> SyncPayload? {
        try answer()
        return etag == "\(version)" ? nil : SyncPayload(applications: applications, etag: "\(version)")
    }

    func pdf(_ sha256: String) async throws(APIError) -> Data {
        try answer()
        downloads += 1
        guard let data = files[sha256] else { throw .gone }
        return data
    }

    func send(_ change: PendingChange) async throws(APIError) -> JobApplication {
        try answer()
        received.append(change)
        guard let index = applications.firstIndex(where: { $0.id == change.applicationID }) else {
            throw .gone
        }
        if case .status(let from, let to) = change.kind,
           applications[index].status != from, applications[index].status != to {
            throw .conflict("Already moved to \(applications[index].status.rawValue).")
        }
        applications[index] = applications[index].applying([change])
        version += 1
        return applications[index]
    }

    private(set) var unpaired = false
    func unpair() async throws(APIError) {
        try answer()
        unpaired = true
    }
}

final class MemoryConnections: ConnectionStore, @unchecked Sendable {
    struct SaveFailure: Error {}
    var saved: MacConnection?
    var failNextSave = false
    init(_ saved: MacConnection?) { self.saved = saved }
    func load() -> MacConnection? { saved }
    func save(_ connection: MacConnection) throws {
        if failNextSave {
            failNextSave = false
            throw SaveFailure()
        }
        saved = connection
    }
    func delete() { saved = nil }
}

@MainActor
final class FakeReminders: ReminderScheduler {
    var scheduled: [Reminder] = []
    var currentPermission: ReminderPermission = .allowed
    private(set) var clearedCount = 0
    func permission() async -> ReminderPermission { currentPermission }
    func askPermission() async {}
    func schedule(_ reminders: [Reminder]) async { scheduled = reminders }
    func clearAll() async {
        clearedCount += 1
        scheduled = []
    }
}

@MainActor
final class AppModelTests {
    static func mac(token: String = "t1") -> MacConnection {
        MacConnection(name: "Mac", hosts: ["mac.local"], port: 8010, fingerprint: "ff", token: token)
    }

    // A space in the path, like the real Application Support folder.
    let folder = URL.temporaryDirectory.appending(path: "Stint Tests \(UUID())", directoryHint: .isDirectory)
    let connections = MemoryConnections(mac())
    let reminders = FakeReminders()
    let now = date("2026-12-19T20:00:00Z")

    deinit { try? FileManager.default.removeItem(at: folder) }

    func model(_ mac: FakeMac) -> AppModel {
        AppModel(
            store: LocalStore(folder: folder), connections: connections, reminders: reminders,
            makeAPI: { _ in mac }, now: { [now] in now })
    }

    /// Changes sync on their own; wait until that has settled.
    func settle(_ model: AppModel) async throws {
        for _ in 0..<200 {
            try await Task.sleep(for: .milliseconds(5))
            if model.syncState != .syncing, model.pendingChanges.isEmpty { return }
            if case .failed = model.syncState { return }
        }
        Issue.record("sync didn't settle")
    }

    @Test func keepsWorkingOffline() async throws {
        let data = Data("exact bytes".utf8)
        let sha = SHA256.hash(data: data).hex
        let document = Document(sha256: sha, name: "a.pdf", kind: .folder, sizeBytes: 11, createdAt: now)
        let mac = FakeMac([application(documents: [document])])
        await mac.set(files: [sha: data])
        await model(mac).sync()

        await mac.set(failure: .unreachable)
        let restarted = model(mac)
        await restarted.sync()
        #expect(restarted.syncState == .failed("Can't reach your Mac"))
        #expect(restarted.applications.map(\.company) == ["Quayside"])
        let url = try #require(restarted.pdfURL(document))
        #expect(try Data(contentsOf: url) == data)
    }

    @Test func neverKeepsAPDFWithOtherContent() async {
        let document = Document(
            sha256: String(repeating: "0", count: 64), name: "a", kind: .folder, sizeBytes: 1, createdAt: now)
        let mac = FakeMac([application(documents: [document])])
        await mac.set(files: [document.sha256: Data("tampered".utf8)])
        let model = model(mac)
        await model.sync()
        #expect(model.pdfURL(document) == nil)
        #expect(model.syncState == .idle)
    }

    @Test func downloadsEachPDFOnceAndDropsOldOnes() async {
        let data = Data("one".utf8)
        let sha = SHA256.hash(data: data).hex
        let document = Document(sha256: sha, name: "a", kind: .folder, sizeBytes: 3, createdAt: now)
        let mac = FakeMac([application(documents: [document])])
        await mac.set(files: [sha: data])
        let model = model(mac)
        await model.sync()
        await model.sync()
        #expect(await mac.downloads == 1)
        await mac.replace([application()])
        await model.sync()
        #expect(model.pdfURL(document) == nil)
    }

    @Test func offlineChangeShowsAtOnceAndIsSentLaterWithItsTime() async throws {
        let mac = FakeMac([application()])
        let first = model(mac)
        await first.sync()
        await mac.set(failure: .unreachable)
        first.setStatus(1, to: .interview)
        #expect(first.application(1)?.status == .interview)
        #expect(first.application(1)?.history.last?.toStatus == .interview)
        try await settle(first)

        let restarted = model(mac)  // the app was closed in between
        #expect(restarted.application(1)?.status == .interview)
        await mac.set(failure: nil)
        await restarted.sync()
        #expect(restarted.pendingChanges.isEmpty)
        #expect(await mac.received.map(\.madeAt) == [now])
        #expect(await mac.applications.first?.status == .interview)
    }

    @Test func storageGivesBackExactlyWhatItWasGiven() throws {
        let store = LocalStore(folder: folder)
        let changes = [
            PendingChange(applicationID: 1, madeAt: now, kind: .status(from: .applied, to: .assessment)),
            PendingChange(applicationID: 2, madeAt: now, kind: .followUp(now)),
            PendingChange(applicationID: 3, madeAt: now, kind: .followUp(nil)),
        ]
        try store.save(changes)
        #expect(store.loadOutbox() == changes)
        let document = Document(sha256: "ab", name: "a", kind: .compiled, sizeBytes: 1, createdAt: now)
        let snapshot = LocalStore.Snapshot(
            applications: [application(followUp: now, documents: [document])], etag: "x", syncedAt: now)
        try store.save(snapshot)
        #expect(store.loadSnapshot() == snapshot)
    }

    @Test func aChangeOnTheMacWins() async throws {
        let mac = FakeMac([application()])
        let model = model(mac)
        await model.sync()
        await mac.set(failure: .unreachable)
        model.setStatus(1, to: .interview)
        model.setStatus(1, to: .rejected)
        try await settle(model)
        await mac.replace([application(status: .offer)])
        await mac.set(failure: nil)
        await model.sync()
        #expect(model.application(1)?.status == .offer)
        #expect(model.pendingChanges.isEmpty)
        #expect(model.notice?.contains("Already moved to Offer.") == true)
    }

    @Test func changeToADeletedApplicationIsDropped() async throws {
        let mac = FakeMac([application()])
        let model = model(mac)
        await model.sync()
        await mac.replace([])
        model.setFollowUp(1, to: now.addingTimeInterval(60))
        try await settle(model)
        await model.sync()
        #expect(model.applications.isEmpty)
        #expect(model.notice?.contains("Quayside was deleted") == true)
    }

    @Test func aRefusedChangeDoesNotBlockTheNextOnes() async throws {
        let mac = FakeMac([application(), application(2, company: "Corvid")])
        let model = model(mac)
        await model.sync()
        await mac.set(failure: .rejected("no"))
        model.setStatus(1, to: .interview)
        for _ in 0..<200 where model.notice == nil { try await Task.sleep(for: .milliseconds(5)) }
        #expect(model.notice == "A change wasn't applied: no")
        #expect(model.pendingChanges.isEmpty)
    }

    @Test func onlyTheLastReminderIsSent() async throws {
        let mac = FakeMac([application()])
        let model = model(mac)
        await model.sync()
        await mac.set(failure: .unreachable)
        model.setFollowUp(1, to: now.addingTimeInterval(60))
        model.setFollowUp(1, to: now.addingTimeInterval(120))
        try await settle(model)
        #expect(model.pendingChanges.count == 1)
        #expect(reminders.scheduled.map(\.date) == [now.addingTimeInterval(120)])
    }

    @Test func beingRemovedErasesEverything() async {
        let mac = FakeMac([application(followUp: now.addingTimeInterval(60))])
        let model = model(mac)
        await model.sync()
        #expect(reminders.scheduled.count == 1)
        await mac.set(failure: .notPaired)
        await model.sync()
        await model.refreshReminders()
        #expect(model.connection == nil)
        #expect(connections.saved == nil)
        #expect(model.applications.isEmpty)
        #expect(reminders.scheduled.isEmpty)
        #expect(!FileManager.default.fileExists(atPath: folder.path(percentEncoded: false)))
        #expect(model.notice?.contains("removed") == true)
    }

    @Test func pairingWithAnotherMacStartsClean() async throws {
        let mac = FakeMac([application()])
        let model = model(mac)
        await model.sync()
        await mac.set(failure: .unreachable)
        model.setStatus(1, to: .offer)
        #expect(model.adopt(Self.mac(token: "t2")) == nil)
        #expect(model.pendingChanges.isEmpty)
        #expect(model.applications.isEmpty)
        #expect(connections.saved?.token == "t2")
    }

    @Test func pairingAgainRetiresTheOldToken() async throws {
        let old = FakeMac([]), new = FakeMac([application()])
        let model = AppModel(
            store: LocalStore(folder: folder), connections: connections, reminders: reminders,
            makeAPI: { $0.token == "t2" ? new : old }, now: { [now] in now })
        #expect(model.adopt(Self.mac(token: "t2")) == nil)
        for _ in 0..<200 where model.applications.isEmpty { try await Task.sleep(for: .milliseconds(5)) }
        #expect(model.applications.count == 1)
        #expect(await old.unpaired)
        #expect(await new.unpaired == false)
    }

    @Test func unpairingOfflineSaysWhatIsLeftToDo() async {
        let mac = FakeMac([application()])
        let model = model(mac)
        await model.sync()
        await mac.set(failure: .unreachable)
        await model.unpair()
        #expect(model.connection == nil)
        #expect(model.notice?.contains("Remove this iPhone") == true)
    }

    @Test func failedKeychainSaveKeepsOldPairingAndRetiresOrphanedToken() async throws {
        let old = FakeMac([application()])
        let new = FakeMac([])
        let model = AppModel(
            store: LocalStore(folder: folder), connections: connections, reminders: reminders,
            makeAPI: { $0.token == "t2" ? new : old }, now: { [now] in now })
        await model.sync()
        connections.failNextSave = true
        let error = model.adopt(Self.mac(token: "t2"))
        #expect(error != nil)
        #expect(model.connection?.token == "t1")
        #expect(model.applications.count == 1)
        for _ in 0..<200 where await !new.unpaired { try await Task.sleep(for: .milliseconds(5)) }
        #expect(await new.unpaired)
        #expect(await old.unpaired == false)
    }

    @Test func forgetClearsRemindersEvenWhenPermissionDenied() async {
        let mac = FakeMac([application(followUp: now.addingTimeInterval(60))])
        let model = model(mac)
        await model.sync()
        reminders.currentPermission = .denied
        await model.unpair()
        #expect(reminders.clearedCount >= 1)
        #expect(reminders.scheduled.isEmpty)
    }

    @Test func noticeQueuePreservesBackToBackNoticesInOrder() {
        let model = model(FakeMac([]))
        model.notice = "First"
        model.notice = "Second"
        #expect(model.notice == "First")
        model.notice = nil
        #expect(model.notice == "Second")
        model.notice = nil
        #expect(model.notice == nil)
    }

    @Test func stalePDFWriteCannotRecreateFilesAfterErase() throws {
        let store = LocalStore(folder: folder)
        let data = Data("%PDF-1.7 test".utf8)
        let sha = SHA256.hash(data: data).hex
        let gen = store.generation
        store.erase()
        try store.savePDF(data, sha256: sha, expectedGeneration: gen)
        #expect(store.pdf(sha) == nil)
        #expect(!FileManager.default.fileExists(atPath: folder.path(percentEncoded: false)))
    }
}
