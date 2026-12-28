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
                    VStack(alignment: .leading, spacing: 6) {
                        Text(application.company)
                            .font(.system(.largeTitle, design: .serif, weight: .semibold))
                            .accessibilityAddTraits(.isHeader)
                        Text(application.role).foregroundStyle(.graphite)
                        if application.isSample {
                            Text("Sample data from your Mac. Stint won't remind you about it.")
                                .font(.footnote)
                                .foregroundStyle(.graphite)
                        }
                    }
                    .listRowBackground(Color.clear)
                    .listRowInsets(.init(top: 0, leading: 4, bottom: 0, trailing: 4))
                }
                papers
                Section {
                    Picker("Stage", selection: status) {
                        ForEach(ApplicationStatus.allCases, id: \.self) { Text($0.label).tag($0) }
                    }
                    if !application.status.isClosed {
                        followUp
                        if application.nextFollowUpAt != nil, model.permission == .notAsked {
                            Button("Turn on notifications on this iPhone") {
                                Task { await model.allowReminders() }
                            }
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
            // The company is already the page's own title.
            ToolbarItem(placement: .principal) { Text("") .accessibilityHidden(true) }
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
                        .foregroundStyle(late ? .redPencil : .bluePencil)
                } else {
                    Text("Set a reminder")
                }
            }
        }
    }

    private var afterInterview: some View {
        Section {
            Button("Waiting to hear back, remind me in 5 days") { remind(inDays: 5) }
            Button("They made an offer") {
                model.setStatus(application.id, to: .offer)
                hapticCount += 1
            }
            Button("They said no") { model.setStatus(application.id, to: .rejected) }
                .foregroundStyle(.redPencil)
        } header: {
            SectionTitle("How did the interview go?")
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
                NavigationLink("Interview brief") {
                    BriefView(company: application.company, brief: brief)
                }
            }
            if let description = application.description, !description.isEmpty {
                NavigationLink("Job description") {
                    JobDescriptionView(company: application.company, markdown: description)
                }
            } else {
                Text("You haven't saved the job description on your Mac.").foregroundStyle(.graphite)
            }
            if let url = application.listingURL {
                Link("Open the listing in Safari", destination: url)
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
                } label: {
                    Text(item.toStatus.label)
                    if item.source == .email { Text("From an email") }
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
        VStack(alignment: .leading, spacing: 3) {
            Text(document.title)
            Text(detail).font(.footnote).foregroundStyle(.graphite)
        }
        .foregroundStyle(isSaved ? .ink : .graphite)
    }

    private var detail: String {
        let date = document.createdAt.formatted(.dateTime.month().day())
        return isSaved ? "From \(date), saved on this iPhone" : "From \(date), not downloaded yet"
    }
}

private struct FollowUpPicker: View {
    let onSave: (Date) -> Void
    /// Reminders come at 9 am, so today only while that is ahead.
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
                }
            }
        }
        .presentationDetents([.medium, .large])
    }
}
