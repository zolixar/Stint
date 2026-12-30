import SwiftUI

struct ApplicationsView: View {
    @Environment(AppModel.self) private var model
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
                    if !all.isEmpty && trimmedSearch.isEmpty {
                        Section {
                            PipelineSummaryCard(applications: all)
                        }
                        .listRowBackground(Color.clear)
                        .listRowInsets(.init(top: 4, leading: 0, bottom: 4, trailing: 0))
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
                                            .font(.system(.subheadline, design: .rounded, weight: .semibold))
                                    }
                                }
                            } header: {
                                SectionTitle("Follow up", count: due.count, dotColor: DS.Colors.amber)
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
            .searchable(text: $search, prompt: "Company, role, or keyword")
            .refreshable {
                // Its own task: SwiftUI cancels this one when the list changes underneath it.
                await Task { await model.sync() }.value
            }
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Text("stint")
                        .font(.system(size: 15, weight: .bold, design: .monospaced))
                        .foregroundStyle(.ink)
                }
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
                    .buttonStyle(TactilePrimaryButtonStyle())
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
                SectionTitle(status.label, count: applications.count, dotColor: status.accentColor)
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
                            withAnimation(DS.Motion.card) { showsClosed = false }
                        }
                        .font(.system(.subheadline, design: .rounded, weight: .semibold))
                        .foregroundStyle(.graphite)
                    }
                } else {
                    Button("Show \(applications.count) closed") {
                        withAnimation(DS.Motion.card) { showsClosed = true }
                    }
                    .font(.system(.subheadline, design: .rounded, weight: .semibold))
                }
            } header: {
                SectionTitle("Closed", count: applications.count, dotColor: Color.inkFaint)
            }
        }
    }

    private func sorted(_ applications: [JobApplication]) -> [JobApplication] {
        applications.sorted { $0.updatedAt > $1.updatedAt }
    }
}

/// Top-lit graphite summary card showing open counts and categorical progress slivers.
private struct PipelineSummaryCard: View {
    let applications: [JobApplication]

    private var open: [JobApplication] { applications.filter { !$0.status.isClosed } }
    private var interviews: Int { applications.filter { $0.status == .interview }.count }
    private var offers: Int { applications.filter { $0.status == .offer }.count }

    var body: some View {
        let total = max(1, applications.count)
        let activeStages: [ApplicationStatus] = [.offer, .interview, .assessment, .applied, .saved]
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .firstTextBaseline) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("ACTIVE PIPELINE")
                        .font(.system(size: 10.5, weight: .bold, design: .rounded))
                        .tracking(0.8)
                        .foregroundStyle(.inkFaint)
                    Text("\(open.count) open")
                        .font(.system(.title2, design: .rounded, weight: .bold))
                        .monospacedDigit()
                        .foregroundStyle(.ink)
                }
                Spacer()
                HStack(spacing: 6) {
                    if interviews > 0 {
                        Text("\(interviews) interview")
                            .font(.system(.caption2, design: .rounded, weight: .bold))
                            .monospacedDigit()
                            .foregroundStyle(.lockAmber)
                            .padding(.horizontal, 8)
                            .padding(.vertical, 4)
                            .background(DS.Colors.amber.opacity(0.15), in: Capsule())
                    }
                    if offers > 0 {
                        Text("\(offers) offer")
                            .font(.system(.caption2, design: .rounded, weight: .bold))
                            .monospacedDigit()
                            .foregroundStyle(.greenLift)
                            .padding(.horizontal, 8)
                            .padding(.vertical, 4)
                            .background(DS.Colors.green.opacity(0.15), in: Capsule())
                    }
                }
            }
            GeometryReader { geo in
                HStack(spacing: 3) {
                    ForEach(activeStages, id: \.self) { stage in
                        let count = applications.filter { $0.status == stage }.count
                        let ratio = count > 0 ? CGFloat(count) / CGFloat(total) : 0.015
                        Capsule()
                            .fill(stage.accentColor.opacity(count > 0 ? 1 : 0.25))
                            .frame(width: max(6, (geo.size.width - 12) * ratio))
                    }
                }
            }
            .frame(height: 6)
        }
        .padding(18)
        .topLitCard(radius: DS.Radius.card, accent: offers > 0 ? DS.Colors.green : nil)
    }
}

/// How fresh the copy on this phone is, and whether anything still has to reach the Mac.
struct SyncLine: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        TimelineView(.everyMinute) { context in
            HStack(spacing: 6) {
                Circle()
                    .fill(dotColor)
                    .frame(width: 7, height: 7)
                Text(text(now: context.date))
                    .font(.system(.footnote, design: .rounded, weight: .medium))
                    .monospacedDigit()
                    .foregroundStyle(.graphite)
            }
        }
    }

    private var dotColor: Color {
        switch model.syncState {
        case .syncing: DS.Colors.blue
        case .failed: DS.Colors.amber
        case .idle: model.syncedAt == nil ? Color.inkFaint : DS.Colors.green
        }
    }

    private func text(now: Date) -> String {
        let count = model.pendingChanges.count
        let unsent = count == 0 ? "" : " \(count) \(count == 1 ? "change" : "changes") waiting."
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

    var body: some View {
        NavigationLink(value: application.id) {
            HStack(spacing: 12) {
                let late = application.nextFollowUpAt.map { Calendar.current.days(from: model.today, to: $0) < 0 } ?? false
                TintedIconTile(
                    systemName: late ? "exclamationmark.clock.fill" : "clock.fill",
                    color: late ? DS.Colors.red : DS.Colors.amber
                )
                VStack(alignment: .leading, spacing: 3) {
                    Text(application.company)
                        .font(.system(.headline, design: .rounded, weight: .semibold))
                        .foregroundStyle(.ink)
                    if let date = application.nextFollowUpAt {
                        Text(DayText.followUp(date, now: model.today))
                            .font(.system(.subheadline, design: .rounded, weight: .medium))
                            .monospacedDigit()
                            .foregroundStyle(late ? .redPencil : .lockAmber)
                    }
                    if application.isSample {
                        Text("Sample").font(.footnote).foregroundStyle(.graphite)
                    }
                }
            }
            .padding(.vertical, 2)
        }
        .swipeActions {
            Button("Done", systemImage: "checkmark") { model.setFollowUp(application.id, to: nil) }
                .tint(DS.Colors.green)
            Button("In 3 days", systemImage: "clock") {
                model.setFollowUp(application.id, to: Calendar.current.morning(inDays: 3, from: .now))
            }
            .tint(DS.Colors.amber)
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
                        .font(.system(.headline, design: .rounded, weight: .semibold))
                        .foregroundStyle(.ink)
                    if application.isSample {
                        Text("SAMPLE")
                            .font(.system(size: 9.5, weight: .heavy, design: .rounded))
                            .tracking(0.6)
                            .foregroundStyle(.graphite)
                            .padding(.horizontal, 6)
                            .padding(.vertical, 2)
                            .background(Color.well, in: Capsule())
                    }
                }
                Text(application.role)
                    .font(.subheadline)
                    .foregroundStyle(.graphite)
                if model.hasPendingChange(application.id) {
                    Label("Change waiting to sync", systemImage: "arrow.triangle.2.circlepath")
                        .font(.system(.caption, design: .rounded, weight: .medium))
                        .foregroundStyle(.lockAmber)
                }
            }
            .padding(.vertical, 2)
        }
    }
}
