import SwiftUI

struct ApplicationsView: View {
    @Environment(AppModel.self) private var model
    @State private var search = ""
    @State private var showsSettings = false
    @State private var showsClosed = false
    /// A code read in Settings, kept until that sheet is gone: iOS shows one at a time.
    @State private var toPair: PairingLink?

    private var trimmedSearch: String { search.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        @Bindable var model = model
        let all = model.applications
        let filtered = trimmedSearch.isEmpty
            ? all
            : all.filter {
                $0.company.localizedStandardContains(trimmedSearch)
                    || $0.role.localizedStandardContains(trimmedSearch)
            }
        let due = filtered
            .filter { app in
                app.activeFollowUp.map { Calendar.current.days(from: model.today, to: $0) <= 1 } ?? false
            }
            .sorted { ($0.nextFollowUpAt ?? .now) < ($1.nextFollowUpAt ?? .now) }

        NavigationStack(path: $model.path) {
            List {
                Group {
                    if model.syncedAt != nil {
                        Section { SyncLine() }
                            .listRowBackground(Color.clear)
                            .listRowInsets(.init(top: 0, leading: 4, bottom: 0, trailing: 4))
                    }
                    if all.isEmpty {
                        Section { emptyRow }
                            .listRowBackground(Color.clear)
                    } else if filtered.isEmpty {
                        Section { ContentUnavailableView.search(text: trimmedSearch) }
                            .listRowBackground(Color.clear)
                    } else {
                        if !due.isEmpty {
                            Section {
                                ForEach(due) { FollowUpRow(application: $0) }
                                if model.permission == .notAsked {
                                    Button("Remind me on this iPhone") {
                                        Task { await model.allowReminders() }
                                    }
                                }
                            } header: {
                                SectionTitle("Follow up")
                            }
                        }
                        ForEach(ApplicationStatus.byProgress.filter { !$0.isClosed }, id: \.self) { status in
                            stage(status, from: filtered)
                        }
                        closedSection(from: filtered)
                    }
                }
                .listRowBackground(Color.sheet)
            }
            .onPaper()
            .navigationTitle("Applications")
            .navigationDestination(for: Int.self) { ApplicationView(id: $0) }
            .searchable(text: $search, prompt: "Company or role")
            .refreshable {
                // Its own task: SwiftUI cancels this one when the list changes underneath it.
                await Task { await model.sync() }.value
            }
            .toolbar {
                Button("Settings", systemImage: "gearshape") { showsSettings = true }
            }
            .sheet(isPresented: $showsSettings) {
                if let toPair { model.pairingRequest = toPair }
                toPair = nil
            } content: {
                SettingsView { toPair = $0 }
            }
        }
    }

    @ViewBuilder
    private var emptyRow: some View {
        if model.syncedAt != nil {
            ContentUnavailableView(
                "No applications yet", systemImage: "tray",
                description: Text("Add a job in Stint on your Mac, then pull down to refresh."))
        } else if case .failed(let reason) = model.syncState {
            ContentUnavailableView {
                Label(reason, systemImage: "laptopcomputer.slash")
            } description: {
                Text("Open Stint on your Mac and check that both are on the same Wi-Fi.")
            } actions: {
                Button("Try again") { Task { await model.sync() } }
                    .buttonStyle(.bordered)
            }
        } else {
            HStack { Spacer(); ProgressView("Copying your applications…"); Spacer() }
                .padding(.vertical, 32)
        }
    }

    @ViewBuilder
    private func stage(_ status: ApplicationStatus, from items: [JobApplication]) -> some View {
        let applications = sorted(items.filter { $0.status == status })
        if !applications.isEmpty {
            Section {
                ForEach(applications) { ApplicationRow(application: $0) }
            } header: {
                SectionTitle(status.label)
            }
        }
    }

    @ViewBuilder
    private func closedSection(from items: [JobApplication]) -> some View {
        let applications = sorted(items.filter(\.status.isClosed))
        if !applications.isEmpty {
            Section {
                if showsClosed || !trimmedSearch.isEmpty {
                    ForEach(applications) { ApplicationRow(application: $0) }
                    if showsClosed && trimmedSearch.isEmpty {
                        Button("Hide closed") { showsClosed = false }
                            .foregroundStyle(.graphite)
                    }
                } else {
                    Button("Show \(applications.count) closed") { showsClosed = true }
                }
            } header: {
                SectionTitle("Closed")
            }
        }
    }

    private func sorted(_ applications: [JobApplication]) -> [JobApplication] {
        applications.sorted { $0.updatedAt > $1.updatedAt }
    }
}

/// How fresh the copy on this phone is, and whether anything still has to reach the Mac.
struct SyncLine: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        TimelineView(.everyMinute) { context in
            Text(text(now: context.date)).font(.subheadline).foregroundStyle(.graphite)
        }
    }

    private func text(now: Date) -> String {
        let count = model.pendingChanges.count
        let unsent = count == 0 ? "" : " \(count) \(count == 1 ? "change" : "changes") waiting to be sent."
        switch model.syncState {
        case .syncing: return "Syncing with your Mac…"
        case .failed(let reason):
            guard let date = model.syncedAt else { return "\(reason). Pull down to try again." }
            return "\(reason). Showing the copy from \(DayText.synced(date, now: now)).\(unsent)"
        case .idle:
            guard let date = model.syncedAt else { return "Not synced yet. Pull down to sync." }
            return "Synced \(DayText.synced(date, now: now)).\(unsent)"
        }
    }
}

private struct FollowUpRow: View {
    let application: JobApplication
    @Environment(AppModel.self) private var model

    var body: some View {
        NavigationLink(value: application.id) {
            VStack(alignment: .leading, spacing: 3) {
                Text(application.company).font(.system(.headline, design: .serif))
                if let date = application.nextFollowUpAt {
                    let late = Calendar.current.days(from: model.today, to: date) < 0
                    Text(DayText.followUp(date, now: model.today))
                        .font(.subheadline)
                        .foregroundStyle(late ? .redPencil : .graphite)
                }
            }
        }
        .swipeActions {
            Button("Done", systemImage: "checkmark") { model.setFollowUp(application.id, to: nil) }
                .tint(.bluePencil)
            Button("In 3 days", systemImage: "clock") {
                model.setFollowUp(application.id, to: Calendar.current.morning(inDays: 3, from: .now))
            }
            .tint(.graphite)
        }
    }
}

private struct ApplicationRow: View {
    let application: JobApplication
    @Environment(AppModel.self) private var model

    var body: some View {
        NavigationLink(value: application.id) {
            VStack(alignment: .leading, spacing: 3) {
                Text(application.company).font(.system(.headline, design: .serif))
                Text(application.role).font(.subheadline).foregroundStyle(.graphite)
                if application.isSample {
                    Text("Sample").font(.footnote).foregroundStyle(.graphite)
                }
                if model.hasPendingChange(application.id) {
                    Text("Change not sent yet").font(.footnote).foregroundStyle(.graphite)
                }
            }
        }
    }
}
