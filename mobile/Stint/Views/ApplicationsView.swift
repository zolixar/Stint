import SwiftUI

struct ApplicationsView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var search = ""
    @State private var showsClosed = false
    /// A code read in Settings, kept until that sheet is gone: iOS shows one at a time.
    @State private var toPair: PairingLink?

    private var trimmedSearch: String { search.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        @Bindable var model = model
        let all = model.applications
        let filtered = trimmedSearch.isEmpty
            ? all
            : all.filter { $0.matches(search: trimmedSearch) }
        let due = filtered
            .filter { app in
                !app.isSample
                    && (app.activeFollowUp.map { Calendar.current.days(from: model.today, to: $0) <= 1 } ?? false)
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
                                    Button {
                                        Task { await model.allowReminders() }
                                    } label: {
                                        Label("Remind me on this iPhone", systemImage: "bell.badge")
                                            .textRole(.secondary)
                                            .fontWeight(.medium)
                                    }
                                }
                            } header: {
                                SectionTitle("Follow up", count: due.count)
                            }
                        }
                        if trimmedSearch.isEmpty {
                            Section {
                                PipelineSummary(applications: all)
                            }
                        }
                        ForEach(ApplicationStatus.byProgress.filter { !$0.isClosed }, id: \.self) { status in
                            stage(status, from: filtered)
                        }
                        closedSection(from: filtered)
                    }
                }
                .paperRows()
            }
            .onAppCanvas()
            .navigationTitle("Applications")
            .navigationDestination(for: Int.self) { ApplicationView(id: $0) }
            .searchable(text: $search, prompt: "Company, role, or keyword")
            .refreshable {
                // Its own task: SwiftUI cancels this one when the list changes underneath it.
                await Task { await model.sync() }.value
            }
            .toolbar {
                wordmark
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Settings", systemImage: "gearshape") { model.isShowingSettings = true }
                }
            }
            .sheet(isPresented: $model.isShowingSettings) {
                if let toPair { model.pairingRequest = toPair }
                toPair = nil
            } content: {
                SettingsView { toPair = $0 }
            }
        }
    }

    /// The name, not a button, so it doesn't sit in the glass of one.
    @ToolbarContentBuilder
    private var wordmark: some ToolbarContent {
        let name = Text("stint")
            .textRole(.heading)
            .foregroundStyle(DS.Colors.ink)
            .fixedSize()
        if #available(iOS 26, *) {
            ToolbarItem(placement: .topBarLeading) { name }.sharedBackgroundVisibility(.hidden)
        } else {
            ToolbarItem(placement: .topBarLeading) { name }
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
                    .buttonStyle(PrimaryButtonStyle())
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
                SectionTitle(status.label, count: applications.count, dot: status.color)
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
                        Button("Hide closed") {
                            withAnimation(reduceMotion ? DS.Motion.fade : DS.Motion.slide) { showsClosed = false }
                        }
                        .textRole(.secondary)
                        .fontWeight(.medium)
                        .foregroundStyle(DS.Colors.inkMuted)
                    }
                } else {
                    Button("Show \(applications.count) closed") {
                        withAnimation(reduceMotion ? DS.Motion.fade : DS.Motion.slide) { showsClosed = true }
                    }
                    .textRole(.secondary)
                    .fontWeight(.medium)
                }
            } header: {
                SectionTitle("Closed", count: applications.count, dot: DS.Stage.ghosted)
            }
        }
    }

    private func sorted(_ applications: [JobApplication]) -> [JobApplication] {
        applications.sorted { $0.updatedAt > $1.updatedAt }
    }
}

/// How many applications are open, and a tick or more for each stage in its own colour.
private struct PipelineSummary: View {
    let applications: [JobApplication]

    private var open: [JobApplication] { applications.filter { !$0.status.isClosed } }
    private var interviews: Int { applications.filter { $0.status == .interview }.count }
    private var offers: Int { applications.filter { $0.status == .offer }.count }

    private var count: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text("Active pipeline")
                .textRole(.caption)
                .foregroundStyle(DS.Colors.inkMuted)
            Text("\(open.count) of \(applications.count) open")
                .textRole(.title)
                .monospacedDigit()
                .foregroundStyle(DS.Colors.ink)
        }
    }

    @ViewBuilder
    private var chips: some View {
        if interviews > 0 { Chip(interviews.counted("interview"), dot: DS.Stage.interview) }
        if offers > 0 { Chip(offers.counted("offer"), dot: DS.Stage.offer) }
    }

    /// The bar in words.
    private var spoken: String {
        let stages = ApplicationStatus.byProgress.filter { !$0.isClosed }.compactMap { stage in
            let count = open.filter { $0.status == stage }.count
            return count == 0 ? nil : "\(count) \(stage.label)"
        }
        let summary = "Active pipeline: \(open.count) of \(applications.count) open."
        return stages.isEmpty ? summary : "\(summary) \(stages.formatted(.list(type: .and)))"
    }

    var body: some View {
        let activeStages: [ApplicationStatus] = [.offer, .interview, .assessment, .applied, .saved]
        VStack(alignment: .leading, spacing: 12) {
            // With large text the chips go below the count.
            ViewThatFits(in: .horizontal) {
                HStack(alignment: .firstTextBaseline) {
                    count
                    Spacer()
                    HStack(spacing: 6) { chips }
                }
                VStack(alignment: .leading, spacing: 8) {
                    count
                    chips
                }
            }
            EnergyBar(
                parts: activeStages.map { stage in
                    .init(
                        id: stage.label,
                        count: applications.filter { $0.status == stage }.count,
                        color: stage.color)
                },
                total: applications.count)
        }
        .padding(.vertical, 4)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(spoken)
    }
}

/// How fresh the copy on this phone is, and whether anything still has to reach the Mac.
struct SyncLine: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        TimelineView(.everyMinute) { context in
            HStack(spacing: 6) {
                Image(systemName: icon)
                    .font(.system(.caption2, weight: .semibold))
                    .foregroundStyle(DS.Colors.ink)
                    .accessibilityHidden(true)
                Text(text(now: context.date))
                    .textRole(.caption)
                    .monospacedDigit()
                    .foregroundStyle(DS.Colors.inkMuted)
            }
        }
    }

    private var icon: String {
        switch model.syncState {
        case .syncing: "arrow.triangle.2.circlepath"
        case .failed: "exclamationmark.triangle"
        case .idle: model.syncedAt == nil ? "circle.dashed" : "checkmark"
        }
    }

    private func text(now: Date) -> String {
        let count = model.pendingChanges.count
        let unsent = count == 0 ? "" : " \(count.counted("change")) waiting."
        switch model.syncState {
        case .syncing: return "Syncing with your Mac…"
        case .failed(let reason):
            guard let date = model.syncedAt else { return "\(reason). Pull down to try again." }
            return "\(reason). Copy from \(DayText.synced(date, now: now)).\(unsent)"
        case .idle:
            guard let date = model.syncedAt else { return "Not synced yet. Pull down to sync." }
            return "Synced \(DayText.synced(date, now: now)).\(unsent)"
        }
    }
}

private struct FollowUpRow: View {
    let application: JobApplication
    @Environment(AppModel.self) private var model
    @AppStorage(Accent.key) private var accent = Accent.ink

    var body: some View {
        NavigationLink(value: application.id) {
            HStack(spacing: 12) {
                let late = application.nextFollowUpAt.map { Calendar.current.days(from: model.today, to: $0) < 0 } ?? false
                RowIcon(late ? "exclamationmark.triangle" : "clock", color: late ? DS.Colors.alert : DS.Colors.ink)
                VStack(alignment: .leading, spacing: 3) {
                    Text(application.company)
                        .textRole(.heading)
                        .foregroundStyle(DS.Colors.ink)
                    Text(application.role)
                        .textRole(.secondary)
                        .foregroundStyle(DS.Colors.inkMuted)
                    if let date = application.nextFollowUpAt {
                        Text(DayText.followUp(date, now: model.today))
                            .textRole(.secondary)
                            .monospacedDigit()
                            .fontWeight(late ? .semibold : .regular)
                            .foregroundStyle(late ? DS.Colors.alert : DS.Colors.inkMuted)
                    }
                    if application.isSample {
                        Text("Sample").textRole(.caption).foregroundStyle(DS.Colors.inkMuted)
                    }
                }
            }
            .padding(.vertical, 2)
        }
        .swipeActions {
            Button("Done", systemImage: "checkmark") { model.setFollowUp(application.id, to: nil) }
                .tint(accent.underWhite)
            Button("In 3 days", systemImage: "clock") {
                model.setFollowUp(application.id, to: Calendar.current.morning(inDays: 3, from: .now))
            }
            .tint(DS.Colors.control)
        }
    }
}

private struct ApplicationRow: View {
    let application: JobApplication
    @Environment(AppModel.self) private var model

    var body: some View {
        NavigationLink(value: application.id) {
            VStack(alignment: .leading, spacing: 4) {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(application.company)
                        .textRole(.heading)
                        .foregroundStyle(DS.Colors.ink)
                    if application.isSample {
                        Chip("Sample")
                    }
                }
                Text(application.role)
                    .textRole(.secondary)
                    .foregroundStyle(DS.Colors.inkMuted)
                if model.hasPendingChange(application.id) {
                    Label("Waiting to sync", systemImage: "arrow.triangle.2.circlepath")
                        .textRole(.caption)
                        .foregroundStyle(DS.Colors.ink)
                }
            }
            .padding(.vertical, 2)
        }
    }
}
