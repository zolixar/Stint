import SwiftUI

struct ApplicationView: View {
    let id: Int
    @Environment(AppModel.self) private var model

    var body: some View {
        if let application = model.application(id) {
            ApplicationDetail(application: application)
        } else {
            ContentUnavailableView(
                "Not here any more", systemImage: "tray",
                description: Text("This application was deleted on your Mac."))
                .background(DS.Colors.canvasApp)
        }
    }
}

private struct ApplicationDetail: View {
    let application: JobApplication
    @Environment(AppModel.self) private var model
    @State private var picksDate = false
    @State private var hapticCount = 0

    private var calendar: Calendar { .current }

    var body: some View {
        List {
            Group {
                Section {
                    VStack(alignment: .leading, spacing: 8) {
                        HStack(spacing: 8) {
                            Chip(application.status.label, dot: application.status.color, onCanvas: true)
                            if application.isSample {
                                Chip("Sample", onCanvas: true)
                            }
                        }
                        Text(application.company)
                            .textRole(.hero)
                            .foregroundStyle(DS.Colors.ink)
                            .accessibilityAddTraits(.isHeader)
                        Text(application.role)
                            .textRole(.row)
                            .foregroundStyle(DS.Colors.inkMuted)
                        if application.isSample {
                            Text("Sample data from your Mac. Stint won't remind you about it.")
                                .textRole(.caption)
                                .foregroundStyle(DS.Colors.inkMuted)
                        }
                    }
                    .listRowBackground(Color.clear)
                    .listRowInsets(.init(top: 4, leading: 4, bottom: 4, trailing: 4))
                }
                papers
                Section {
                    Picker(selection: status) {
                        ForEach(ApplicationStatus.allCases, id: \.self) { Text($0.label).tag($0) }
                    } label: {
                        ChangeLabel("Stage", isWaiting: model.isWaiting(application.id, followUp: false))
                    }
                    if !application.status.isClosed {
                        followUp
                        if !application.isSample, application.nextFollowUpAt != nil, model.permission == .notAsked {
                            Button("Turn on notifications on this iPhone") {
                                Task { await model.allowReminders() }
                            }
                            .textRole(.secondary)
                            .fontWeight(.medium)
                        }
                    }
                }
                if application.status == .interview { afterInterview }
                if !application.history.isEmpty { history }
            }
            .paperRows()
        }
        .onAppCanvas()
        .navigationTitle(application.company)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .principal) { Text("").accessibilityHidden(true) }
        }
        .sensoryFeedback(.success, trigger: hapticCount)
        .sheet(isPresented: $picksDate) {
            FollowUpPicker(start: application.nextFollowUpAt) {
                model.setFollowUp(application.id, to: $0)
            }
        }
    }

    private var status: Binding<ApplicationStatus> {
        Binding(
            get: { application.status },
            set: { next in
                if next != application.status {
                    model.setStatus(application.id, to: next)
                    if next != .rejected && next != .ghosted { hapticCount += 1 }
                }
            })
    }

    private func remind(inDays days: Int) {
        model.setFollowUp(application.id, to: calendar.morning(inDays: days, from: .now))
    }

    private var followUp: some View {
        LabeledContent {
            Menu {
                Button("In 3 days") { remind(inDays: 3) }
                Button("In a week") { remind(inDays: 7) }
                Button("Pick a date…") { picksDate = true }
                if application.nextFollowUpAt != nil {
                    Button("Clear", role: .destructive) { model.setFollowUp(application.id, to: nil) }
                }
            } label: {
                if let date = application.nextFollowUpAt {
                    let late = calendar.days(from: model.today, to: date) < 0
                    Text("\(date.formatted(.dateTime.month().day())), \(DayText.relative(date, now: model.today))")
                        .textRole(.secondary)
                        .monospacedDigit()
                        .fontWeight(late ? .semibold : .medium)
                        .foregroundStyle(late ? AnyShapeStyle(DS.Colors.alert) : AnyShapeStyle(.tint))
                } else {
                    Text("Set a reminder")
                        .textRole(.secondary)
                        .fontWeight(.medium)
                }
            }
        } label: {
            ChangeLabel("Follow up", isWaiting: model.isWaiting(application.id, followUp: true))
        }
    }

    private var afterInterview: some View {
        Section {
            Button("Waiting to hear back, remind me in 5 days") { remind(inDays: 5) }
                .textRole(.row)
            Button("They made an offer") {
                model.setStatus(application.id, to: .offer)
                hapticCount += 1
            }
            .textRole(.row)
            Button("They said no") { model.setStatus(application.id, to: .rejected) }
                .textRole(.row)
        } header: {
            SectionTitle("How did the interview go?", dot: DS.Stage.interview)
        }
    }

    /// What you'd open in the lobby, so it comes first: the newest resume, the brief and the job.
    private var papers: some View {
        Section {
            if let newest = application.documents.first {
                row(newest)
            } else {
                Text("You haven't made a resume for this job yet. You can do that in Stint on your Mac.")
                    .foregroundStyle(DS.Colors.inkMuted)
            }
            if application.status == .interview, let brief = application.brief {
                NavigationLink {
                    BriefView(company: application.company, brief: brief)
                } label: {
                    HStack(spacing: 12) {
                        RowIcon("checklist")
                        Text("Interview brief")
                            .textRole(.row)
                    }
                }
            }
            if application.documents.count > 1 {
                DisclosureGroup("Earlier files (\(application.documents.count - 1))") {
                    ForEach(application.documents.dropFirst()) { row($0) }
                }
            }
            if let description = application.description, !description.isEmpty {
                NavigationLink {
                    JobDescriptionView(company: application.company, markdown: description)
                } label: {
                    HStack(spacing: 12) {
                        RowIcon("doc.text")
                        Text("Job description")
                            .textRole(.row)
                    }
                }
            } else {
                Text("You haven't saved the job description on your Mac.").foregroundStyle(DS.Colors.inkMuted)
            }
            if let url = application.listingURL {
                Link(destination: url) {
                    HStack(spacing: 12) {
                        RowIcon("safari")
                        Text("Open the listing in Safari")
                            .textRole(.row)
                    }
                }
            }
        }
    }

    /// Opens also without the file: the screen can get it. Were the link to come and go with the
    /// file, downloading it again would close that screen.
    private func row(_ document: Document) -> some View {
        NavigationLink {
            PDFScreen(document: document)
        } label: {
            DocumentRow(document: document, isSaved: model.pdfURL(document) != nil)
        }
    }

    private var history: some View {
        Section {
            ForEach(Array(application.history.enumerated().reversed()), id: \.offset) { _, item in
                LabeledContent {
                    Text(item.changedAt, format: .dateTime.month().day())
                        .textRole(.secondary)
                        .monospacedDigit()
                        .foregroundStyle(DS.Colors.inkMuted)
                } label: {
                    HStack(spacing: 8) {
                        Circle()
                            .fill(item.toStatus.color)
                            .frame(width: 7, height: 7)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(item.toStatus.label)
                                .textRole(.row)
                            if item.source == .email {
                                Text("From an email")
                                    .textRole(.caption)
                                    .foregroundStyle(DS.Colors.inkMuted)
                            }
                        }
                    }
                }
            }
        } header: {
            SectionTitle("History")
        }
    }
}

private struct DocumentRow: View {
    let document: Document
    let isSaved: Bool

    var body: some View {
        HStack(spacing: 12) {
            RowIcon(isSaved ? "doc.richtext" : "arrow.down.doc")
            VStack(alignment: .leading, spacing: 3) {
                Text(document.title)
                    .textRole(.row)
                Group {
                    Text(document.origin)
                    Text(isSaved ? "Saved on this iPhone" : "Sync to download")
                }
                .textRole(.caption)
                .monospacedDigit()
                .foregroundStyle(DS.Colors.inkMuted)
            }
            .foregroundStyle(isSaved ? DS.Colors.ink : DS.Colors.inkMuted)
        }
    }
}

/// What you can change, with a word below it while the Mac doesn't have your change yet.
private struct ChangeLabel: View {
    let title: String
    let isWaiting: Bool

    init(_ title: String, isWaiting: Bool) {
        self.title = title
        self.isWaiting = isWaiting
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title)
            if isWaiting {
                Text("Waiting to sync")
                    .textRole(.caption)
                    .foregroundStyle(DS.Colors.inkMuted)
            }
        }
    }
}

private struct FollowUpPicker: View {
    let onSave: (Date) -> Void
    private let earliest: Date
    @Environment(\.dismiss) private var dismiss
    @State private var date: Date

    init(start: Date?, onSave: @escaping (Date) -> Void) {
        self.onSave = onSave
        earliest = Calendar.current.nextMorning(after: .now)
        _date = State(initialValue: max(start ?? earliest, earliest))
    }

    var body: some View {
        NavigationStack {
            DatePicker(
                "Follow up on", selection: $date,
                in: earliest..., displayedComponents: .date
            )
            .datePickerStyle(.graphical)
            .padding(.horizontal)
            .frame(maxHeight: .infinity, alignment: .top)
            .background(DS.Colors.canvasApp)
            .navigationTitle("Follow up on")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Set reminder") {
                        onSave(Calendar.current.morning(of: date))
                        dismiss()
                    }
                    .fontWeight(.semibold)
                }
            }
        }
        .presentationDetents([.medium, .large])
    }
}
