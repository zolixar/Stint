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
                .background(Color.paper)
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
                            Text(application.status.label.uppercased())
                                .font(.system(size: 10.5, weight: .heavy, design: .rounded))
                                .tracking(0.8)
                                .foregroundStyle(application.status.accentColor)
                                .padding(.horizontal, 9)
                                .padding(.vertical, 4)
                                .background(application.status.accentColor.opacity(0.15), in: Capsule())
                            if application.isSample {
                                Text("SAMPLE")
                                    .font(.system(size: 10.5, weight: .heavy, design: .rounded))
                                    .tracking(0.8)
                                    .foregroundStyle(.graphite)
                                    .padding(.horizontal, 9)
                                    .padding(.vertical, 4)
                                    .background(Color.well, in: Capsule())
                            }
                        }
                        Text(application.company)
                            .font(.system(.largeTitle, design: .rounded, weight: .bold))
                            .foregroundStyle(.ink)
                            .accessibilityAddTraits(.isHeader)
                        Text(application.role)
                            .font(.system(.body, design: .rounded, weight: .medium))
                            .foregroundStyle(.graphite)
                        if application.isSample {
                            Text("Sample data from your Mac. Stint won't remind you about it.")
                                .font(.footnote)
                                .foregroundStyle(.inkFaint)
                        }
                    }
                    .listRowBackground(Color.clear)
                    .listRowInsets(.init(top: 4, leading: 4, bottom: 4, trailing: 4))
                }
                papers
                Section {
                    Picker("Stage", selection: status) {
                        ForEach(ApplicationStatus.allCases, id: \.self) { Text($0.label).tag($0) }
                    }
                    .font(.system(.body, design: .rounded, weight: .medium))
                    if !application.status.isClosed {
                        followUp
                        if !application.isSample, application.nextFollowUpAt != nil, model.permission == .notAsked {
                            Button("Turn on notifications on this iPhone") {
                                Task { await model.allowReminders() }
                            }
                            .font(.system(.subheadline, design: .rounded, weight: .semibold))
                        }
                    }
                } footer: {
                    if model.hasPendingChange(application.id) {
                        Text("Not sent to your Mac yet. It will go out on your next sync.")
                    }
                }
                if application.status == .interview { afterInterview }
                if !application.history.isEmpty { history }
            }
            .listRowBackground(Color.sheet)
        }
        .onPaper()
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
        LabeledContent("Follow up") {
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
                        .font(.system(.subheadline, design: .rounded, weight: .semibold))
                        .monospacedDigit()
                        .foregroundStyle(late ? .redPencil : .greenLift)
                } else {
                    Text("Set a reminder")
                        .font(.system(.subheadline, design: .rounded, weight: .semibold))
                }
            }
        }
    }

    private var afterInterview: some View {
        Section {
            Button("Waiting to hear back, remind me in 5 days") { remind(inDays: 5) }
                .font(.system(.body, design: .rounded, weight: .medium))
            Button("They made an offer") {
                model.setStatus(application.id, to: .offer)
                hapticCount += 1
            }
            .font(.system(.body, design: .rounded, weight: .semibold))
            .foregroundStyle(DS.Colors.green)
            Button("They said no") { model.setStatus(application.id, to: .rejected) }
                .font(.system(.body, design: .rounded, weight: .medium))
                .foregroundStyle(.redPencil)
        } header: {
            SectionTitle("How did the interview go?", dotColor: DS.Colors.amber)
        }
    }

    /// What you'd open in the lobby, so it comes first: the resume you sent and the job.
    private var papers: some View {
        Section {
            if let newest = application.documents.first {
                row(newest)
                if application.documents.count > 1 {
                    DisclosureGroup("Earlier files") {
                        ForEach(application.documents.dropFirst()) { row($0) }
                    }
                }
            } else {
                Text("You haven't made a resume for this job yet. You can do that in Stint on your Mac.")
                    .foregroundStyle(.graphite)
            }
            if application.status == .interview, let brief = application.brief {
                NavigationLink {
                    BriefView(company: application.company, brief: brief)
                } label: {
                    HStack(spacing: 12) {
                        TintedIconTile(systemName: "checklist", color: DS.Colors.amber)
                        Text("Interview brief")
                            .font(.system(.body, design: .rounded, weight: .semibold))
                    }
                }
            }
            if let description = application.description, !description.isEmpty {
                NavigationLink {
                    JobDescriptionView(company: application.company, markdown: description)
                } label: {
                    HStack(spacing: 12) {
                        TintedIconTile(systemName: "doc.text", color: DS.Colors.blue)
                        Text("Job description")
                            .font(.system(.body, design: .rounded, weight: .semibold))
                    }
                }
            } else {
                Text("You haven't saved the job description on your Mac.").foregroundStyle(.graphite)
            }
            if let url = application.listingURL {
                Link(destination: url) {
                    HStack(spacing: 12) {
                        TintedIconTile(systemName: "safari", color: DS.Colors.teal)
                        Text("Open the listing in Safari")
                            .font(.system(.body, design: .rounded, weight: .medium))
                    }
                }
            }
        }
    }

    @ViewBuilder
    private func row(_ document: Document) -> some View {
        if let url = model.pdfURL(document) {
            NavigationLink {
                PDFScreen(document: document, url: url)
            } label: {
                DocumentRow(document: document, isSaved: true)
            }
        } else {
            DocumentRow(document: document, isSaved: false)
        }
    }

    private var history: some View {
        Section {
            ForEach(Array(application.history.enumerated().reversed()), id: \.offset) { _, item in
                LabeledContent {
                    Text(item.changedAt, format: .dateTime.month().day())
                        .font(.system(.subheadline, design: .rounded, weight: .medium))
                        .monospacedDigit()
                        .foregroundStyle(.graphite)
                } label: {
                    HStack(spacing: 8) {
                        Circle()
                            .fill(item.toStatus.accentColor)
                            .frame(width: 7, height: 7)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(item.toStatus.label)
                                .font(.system(.body, design: .rounded, weight: .semibold))
                            if item.source == .email {
                                Text("From an email")
                                    .font(.caption)
                                    .foregroundStyle(.graphite)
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
            TintedIconTile(
                systemName: isSaved ? "doc.richtext.fill" : "arrow.down.doc",
                color: isSaved ? DS.Colors.green : DS.Colors.slate
            )
            VStack(alignment: .leading, spacing: 3) {
                Text(document.title)
                    .font(.system(.body, design: .rounded, weight: .semibold))
                Text(detail)
                    .font(.footnote)
                    .monospacedDigit()
                    .foregroundStyle(.graphite)
            }
            .foregroundStyle(isSaved ? .ink : .graphite)
        }
    }

    private var detail: String {
        let date = document.createdAt.formatted(.dateTime.month().day())
        return isSaved ? "From \(date), saved on this iPhone" : "From \(date), not downloaded yet"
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
            .background(Color.paper)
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
