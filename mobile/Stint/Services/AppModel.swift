import Foundation
import Observation

/// The app's state. The screen always shows the local copy; syncing happens behind it.
@MainActor
@Observable
final class AppModel {
    enum SyncState: Equatable {
        case idle, syncing
        case failed(String)
    }

    private(set) var connection: MacConnection?
    private(set) var syncState = SyncState.idle
    /// Nil until iOS has answered, so nothing offers to turn on what is already on.
    private(set) var permission: ReminderPermission?
    private(set) var pendingChanges: [PendingChange]
    private var snapshot: LocalStore.Snapshot
    /// Bumped when a PDF is saved, so views look at the disk again.
    private var pdfRevision = 0
    /// The day the relative dates on screen are counted from.
    private(set) var today: Date

    /// Applications on the navigation stack.
    var path: [Int] = []
    /// A scanned code waiting for confirmation.
    var pairingRequest: PairingLink?
    /// Tracked on the model so RootView defers alerts until the Settings sheet is dismissed.
    var isShowingSettings = false
    /// Queue of user-facing notices so back-to-back conflicts never overwrite each other.
    private var noticeQueue: [String] = []
    var notice: String? {
        get { noticeQueue.first }
        set {
            if let value = newValue {
                if noticeQueue.last != value { noticeQueue.append(value) }
            } else if !noticeQueue.isEmpty {
                noticeQueue.removeFirst()
            }
        }
    }

    private let store: LocalStore
    private let connections: any ConnectionStore
    private let reminders: any ReminderScheduler
    private let makeAPI: @Sendable (MacConnection) -> any MacAPI
    private let now: @Sendable () -> Date
    private var api: (any MacAPI)?
    /// The sync under way, and which one it is: an older one may still be ending.
    private var syncWork: (id: Int, task: Task<Void, Never>)?
    private var syncCount = 0
    private var syncAgain = false
    /// The keychain couldn't be read, which isn't the same as not being paired.
    private var mustLoadAgain = false
    private var reminderWork: Task<Void, Never>?
    /// Changes the Mac didn't take because its own were newer, until they have been told about.
    private var refused: [(change: PendingChange, message: String)] = []

    init(
        store: LocalStore = .standard,
        connections: any ConnectionStore = KeychainConnectionStore(),
        reminders: any ReminderScheduler = NotificationReminders(),
        makeAPI: @escaping @Sendable (MacConnection) -> any MacAPI = { MacClient($0) },
        now: @escaping @Sendable () -> Date = { .now }
    ) {
        self.store = store
        self.connections = connections
        self.reminders = reminders
        self.makeAPI = makeAPI
        self.now = now
        today = now()
        snapshot = LocalStore.Snapshot()
        pendingChanges = []
        load()
    }

    private func load() {
        do {
            connection = try connections.load()
            mustLoadAgain = false
        } catch {
            mustLoadAgain = true
            return
        }
        guard let connection else {
            store.erase()  // without a pairing, leftovers on disk belong to nobody
            return
        }
        api = makeAPI(connection)
        snapshot = store.loadSnapshot()
        pendingChanges = store.loadOutbox()
    }

    /// The app came to the front. The reminders come from the copy on this phone, so they don't
    /// wait for a Mac that may not answer.
    func becameActive() async {
        if mustLoadAgain { load() }
        dayMayHaveChanged()
        async let reminders: Void = refreshReminders()
        async let copies: Void = sync()
        _ = await (reminders, copies)
    }

    func dayMayHaveChanged() { today = now() }

    // MARK: - Reading

    var applications: [JobApplication] { snapshot.applications.map { $0.applying(pendingChanges) } }
    var syncedAt: Date? { snapshot.syncedAt }

    func application(_ id: Int) -> JobApplication? {
        snapshot.applications.first { $0.id == id }?.applying(pendingChanges)
    }

    func hasPendingChange(_ id: Int) -> Bool {
        pendingChanges.contains { $0.applicationID == id }
    }

    /// Whether the stage, or the reminder, was changed here and the Mac doesn't know yet.
    func isWaiting(_ id: Int, followUp: Bool) -> Bool {
        pendingChanges.contains { $0.applicationID == id && $0.isFollowUp == followUp }
    }

    func pdfURL(_ document: Document) -> URL? {
        _ = pdfRevision
        return store.pdf(document.sha256)
    }

    /// Forget a PDF that can't be opened, so the next sync downloads it again.
    /// Pass `notify: false` when deleting immediately while the error screen is still visible.
    func discardPDF(_ document: Document, notify: Bool = true) {
        store.removePDF(document.sha256)
        if notify { pdfRevision += 1 }
    }

    // MARK: - Changing

    func setStatus(_ id: Int, to status: ApplicationStatus) {
        guard let current = application(id)?.status, current != status else { return }
        add(PendingChange(applicationID: id, madeAt: now(), kind: .status(from: current, to: status)))
    }

    func setFollowUp(_ id: Int, to date: Date?) {
        guard let current = application(id), current.nextFollowUpAt != date else { return }
        // Only the latest reminder matters; statuses are all kept because they are history.
        pendingChanges.removeAll { $0.applicationID == id && $0.isFollowUp }
        add(
            PendingChange(applicationID: id, madeAt: now(), kind: .followUp(date)),
            askForReminderPermission: date != nil && !current.isSample)
    }

    private func add(_ change: PendingChange, askForReminderPermission: Bool = false) {
        pendingChanges.append(change)
        saveOutbox()
        Task {
            if askForReminderPermission && permission == .notAsked {
                await allowReminders()
            } else {
                await refreshReminders()
            }
            await sync()
        }
    }

    private func saveOutbox() {
        do { try store.save(pendingChanges) } catch {
            notice = "This change couldn't be saved on your iPhone. Check that it has free storage."
        }
    }

    // MARK: - Syncing

    private struct Superseded: Error {}

    /// Send what changed here, fetch what changed on the Mac, then download missing PDFs.
    func sync() async {
        guard let api, let token = connection?.token else { return }
        guard syncWork == nil else {
            syncAgain = true
            return
        }
        syncCount += 1
        let id = syncCount
        syncState = .syncing
        let task = Task {
            await run(api, token)
            // Pairing again starts a sync of its own, which this one must not call finished.
            guard syncWork?.id == id else { return }
            syncWork = nil
            // Asked for again while this one was finishing up.
            if syncAgain {
                syncAgain = false
                await sync()
            }
        }
        syncWork = (id, task)
        await task.value
    }

    private func run(_ api: any MacAPI, _ token: String) async {
        var failedReason: String?
        repeat {
            syncAgain = false
            failedReason = nil
            do {
                try await sendChanges(api, token)
                try await fetchApplications(api, token)
                tellRefused(isFresh: true)
                try await downloadPDFs(api, token)
            } catch is Superseded {
                return
            } catch where connection?.token != token {
                return  // a late failure from a Mac this phone has since left
            } catch APIError.notPaired {
                await forget()
                notice = "This iPhone was removed from Stint on your Mac, so its copies were erased. "
                    + "To use it again, open Phone in Stint on your Mac and pair it."
                return
            } catch {
                failedReason = Self.describe(error)
                syncAgain = false
            }
        } while syncAgain

        tellRefused(isFresh: false)  // the Mac stopped answering before its copy came
        syncState = failedReason.map(SyncState.failed) ?? .idle
        await refreshReminders()
    }

    /// After waiting on the network, make sure the phone is still paired with the same Mac.
    private func check(_ token: String) throws {
        if connection?.token != token { throw Superseded() }
    }

    private func sendChanges(_ api: any MacAPI, _ token: String) async throws {
        while let change = pendingChanges.first {
            do {
                let updated = try await api.send(change)
                try check(token)
                // Remove from outbox as soon as the Mac confirms receipt so a disk write error
                // never leaves an already-applied change stranded in the outbox.
                drop { $0.id == change.id }
                if let index = snapshot.applications.firstIndex(where: { $0.id == updated.id }) {
                    snapshot.applications[index] = updated
                    try store.save(snapshot)
                }
            } catch APIError.conflict(let message) {
                try check(token)
                dropWithDependents(change)
                refused.append((change, message))
            } catch APIError.gone {
                try check(token)
                let company = application(change.applicationID)?.company ?? "That application"
                drop { $0.applicationID == change.applicationID }
                notice = "\(company) was deleted on your Mac, so your change wasn't applied."
            } catch APIError.rejected(let message) {
                try check(token)
                dropWithDependents(change)
                notice = "A change wasn't applied: \(message)"
            }
        }
    }

    /// Names the job and, once the Mac's copy is here, what it says now.
    private func tellRefused(isFresh: Bool) {
        for (change, message) in refused {
            guard isFresh, let job = application(change.applicationID) else {
                notice = "\(message) Your change on this iPhone wasn't applied."
                continue
            }
            let now = change.isFollowUp
                ? job.nextFollowUpAt.map { "The follow-up is \($0.formatted(.dateTime.month().day()))" }
                    ?? "There is no follow-up"
                : "The stage is \(job.status.label)"
            notice = "\(job.company), \(job.role) was changed on your Mac, so your change on this iPhone "
                + "wasn't applied. \(now) now."
        }
        refused = []
    }

    /// Later status changes were built on an earlier one, so they go with it.
    private func dropWithDependents(_ change: PendingChange) {
        drop {
            $0.id == change.id
                || !change.isFollowUp && !$0.isFollowUp && $0.applicationID == change.applicationID
        }
    }

    private func drop(_ matches: (PendingChange) -> Bool) {
        pendingChanges.removeAll(where: matches)
        saveOutbox()
    }

    private func fetchApplications(_ api: any MacAPI, _ token: String) async throws {
        let payload = try await api.sync(etag: snapshot.etag)
        try check(token)
        if let payload {
            snapshot.applications = payload.applications
            snapshot.etag = payload.etag
        }
        snapshot.syncedAt = now()
        try store.save(snapshot)
    }

    private func downloadPDFs(_ api: any MacAPI, _ token: String) async throws {
        let wanted = Set(snapshot.applications.flatMap(\.documents).map(\.sha256))
        store.removePDFs(except: wanted)  // first, to make room for the new ones
        for sha256 in wanted.sorted() where store.pdf(sha256) == nil {
            let generation = store.generation
            do {
                let data = try await api.pdf(sha256)
                try check(token)
                let store = store
                try await Task.detached {
                    try store.savePDF(data, sha256: sha256, expectedGeneration: generation)
                }.value
                try check(token)
                pdfRevision += 1
            } catch APIError.gone {
                continue  // replaced on the Mac since the list was made; the next sync sorts it out
            } catch is LocalStore.WrongContent {
                continue  // never show a file that isn't exactly the one that was sent
            }
        }
    }

    private static func describe(_ error: any Error) -> String {
        switch error as? APIError {
        case .unreachable: "Can't reach your Mac"
        case .wrongComputer: "Your Mac's identity changed. Pair again to keep syncing"
        case .server(let code): "Your Mac answered with an error (\(code))"
        case nil: "This iPhone couldn't save the latest copy. Check its free storage"
        default: "Sync stopped"
        }
    }

    // MARK: - Pairing

    func open(_ url: URL) { openPasted(url.absoluteString) }

    static let notALink = "That isn't a Stint pairing link. In Stint on your Mac, open Phone, choose Pair an "
        + "iPhone and use the link from there."

    func openPasted(_ text: String) {
        if let link = PairingLink(pasted: text) {
            pairingRequest = link
        } else {
            notice = Self.notALink
        }
    }

    /// Returns a message to show when it didn't work.
    func pair(_ link: PairingLink, deviceName: String) async -> String? {
        let new: MacConnection
        do {
            new = try await MacClient.pair(link, deviceName: deviceName)
        } catch {
            return switch error {
            case .unreachable:
                "Can't reach \(link.name). Check that this iPhone is on the same Wi-Fi, that Stint is "
                    + "running, and that Stint may use the local network in Settings."
            case .wrongComputer:
                "The computer that answered isn't the one that made this code. Show a new code and scan it again."
            case .rejected(let message): message
            default: "\(link.name) couldn't finish pairing. Show a new code and try again."
            }
        }
        return adopt(new)
    }

    /// Switch to a newly paired Mac, saving to the keychain first so a keychain failure never
    /// destroys the previous pairing or local copies.
    func adopt(_ new: MacConnection) -> String? {
        let previous = api
        do { try connections.save(new) } catch {
            let orphaned = makeAPI(new)
            Task { try? await orphaned.unpair() }
            return "The pairing couldn't be saved in this iPhone's keychain. Try again."
        }
        if let previous { Task { try? await previous.unpair() } }
        reset(to: new)
        pairingRequest = nil
        Task {
            await clearReminders()
            await sync()
        }
        return nil
    }

    func unpair() async {
        let api = api
        let name = connection?.name ?? "your Mac"
        await forget()
        do { try await api?.unpair() } catch .notPaired { return } catch {
            notice = "This iPhone's copies are erased, but \(name) couldn't be reached. "
                + "Remove this iPhone there too, under Phone."
        }
    }

    private func forget() async {
        connections.delete()
        reset(to: nil)
        await clearReminders()
    }

    /// Start empty with this Mac, or with none.
    private func reset(to new: MacConnection?) {
        // It may be waiting for a Mac that will never answer, and would hold up the next one.
        syncWork?.task.cancel()
        syncWork = nil
        store.erase()
        connection = new
        api = new.map(makeAPI)
        snapshot = LocalStore.Snapshot()
        pendingChanges = []
        refused = []
        path = []
        syncState = .idle
        syncAgain = false
    }

    // MARK: - Reminders

    func allowReminders() async {
        await reminders.askPermission()
        await refreshReminders()
    }

    func refreshReminders() async {
        await updateReminders { [self] in
            permission = await reminders.permission()
            guard permission == .allowed else { return }
            await reminders.schedule(ReminderPlan.make(for: applications, now: now()))
        }
    }

    /// Clear all pending and delivered notifications regardless of current permission state.
    private func clearReminders() async {
        await updateReminders { [self] in
            await reminders.clearAll()
            permission = await reminders.permission()
        }
    }

    /// One at a time, so an older list never lands on top of a newer one.
    private func updateReminders(_ update: @escaping @MainActor () async -> Void) async {
        let previous = reminderWork
        let work = Task {
            await previous?.value
            await update()
        }
        reminderWork = work
        await work.value
    }
}
