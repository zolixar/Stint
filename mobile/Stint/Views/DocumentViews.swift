import CoreTransferable
import PDFKit
import SwiftUI

struct PDFScreen: View {
    let document: Document
    @Environment(AppModel.self) private var model
    /// Read once, when the file is there.
    @State private var pdf: PDFDocument?
    @State private var problem: Problem?
    @State private var isLoading = false

    private enum Problem { case missing, broken, unavailable(String) }

    var body: some View {
        Group {
            if let pdf {
                PDFPages(pdf: pdf).ignoresSafeArea(edges: .bottom)
            } else if let problem {
                unavailable(problem)
            } else {
                DS.Colors.canvasApp
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(DS.Colors.canvasApp)
        .onAppear(perform: open)
        .navigationTitle(document.kind == .compiled ? "Your resume" : document.name)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if pdf != nil, let url = model.pdfURL(document) {
                ShareLink(
                    item: SharedPDF(name: document.name, url: url),
                    preview: SharePreview(document.name))
            }
        }
    }

    private func unavailable(_ problem: Problem) -> some View {
        ContentUnavailableView {
            Label(
                { if case .broken = problem { "Couldn't open this PDF" } else { "Not on this iPhone yet" } }(),
                systemImage: "doc.text")
        } description: {
            switch problem {
            case .missing: Text("Download it while this iPhone is on your Mac's Wi-Fi.")
            case .broken: Text("The copy on this iPhone is damaged. Download it again from your Mac.")
            case .unavailable(let reason): Text(reason)
            }
        } actions: {
            Button {
                Task { await download() }
            } label: {
                if isLoading { ProgressView() } else { Text("Sync to download") }
            }
            .buttonStyle(PrimaryButtonStyle())
            .disabled(isLoading)
        }
    }

    private func open() {
        guard pdf == nil else { return }
        guard let url = model.pdfURL(document) else {
            if problem == nil { problem = .missing }
            return
        }
        pdf = PDFDocument(url: url)
        if pdf == nil {
            problem = .broken
            model.discardPDF(document)  // so that the next sync downloads it
        } else {
            problem = nil
        }
    }

    private func download() async {
        isLoading = true
        await model.sync()
        isLoading = false
        open()
        guard pdf == nil, model.pdfURL(document) == nil else { return }
        if case .broken = problem, model.syncState == .idle { return }
        if case .failed(let reason) = model.syncState {
            problem = .unavailable("\(reason). Open Stint on your Mac, then try again.")
        } else {
            problem = .unavailable("Your Mac doesn't have this file any more.")
        }
    }
}

private struct PDFPages: UIViewRepresentable {
    let pdf: PDFDocument

    func makeUIView(context: Context) -> PDFView {
        let view = PDFView()
        view.autoScales = true
        view.backgroundColor = UIColor(DS.Colors.canvasApp)
        view.document = pdf
        return view
    }

    func updateUIView(_ view: PDFView, context: Context) {
        if view.document !== pdf { view.document = pdf }
    }
}

/// Files are stored under their hash; give them their real name back when they leave the app.
private struct SharedPDF: Transferable {
    let name: String
    let url: URL

    static var transferRepresentation: some TransferRepresentation {
        FileRepresentation(exportedContentType: .pdf) { SentTransferredFile($0.url) }
            .suggestedFileName { $0.name.lowercased().hasSuffix(".pdf") ? $0.name : "\($0.name).pdf" }
    }
}

/// What to have in mind in the lobby. The same three groups as the brief on the Mac.
struct BriefView: View {
    let company: String
    let brief: InterviewBrief

    var body: some View {
        List {
            Group {
                if !brief.notes.isEmpty {
                    Section {
                        ForEach(brief.notes, id: \.self) { Label($0, systemImage: "exclamationmark.triangle") }
                    }
                }
                group(.shown, "Evidence", "Lines of your resume that show what they ask for. Expect questions about each.")
                group(.cut, "Left out of this version", "These are in your full resume, so you can bring them up.")
                group(.missing, "Gaps", "They ask for these and your resume doesn't show them. Have an honest answer ready.")
            }
            .paperRows()
        }
        .onAppCanvas()
        .navigationTitle("Interview at \(company)")
        .navigationBarTitleDisplayMode(.inline)
    }

    @ViewBuilder
    private func group(_ coverage: InterviewBrief.Coverage, _ title: String, _ hint: String) -> some View {
        let points = brief.points.filter { $0.coverage == coverage }
        if !points.isEmpty {
            Section {
                ForEach(points, id: \.keyword) { point in
                    VStack(alignment: .leading, spacing: 5) {
                        Text(point.keyword)
                            .textRole(.heading)
                            .foregroundStyle(DS.Colors.ink)
                        ForEach(point.evidenceLines, id: \.self) { line in
                            Text(line)
                                .textRole(.secondary)
                                .foregroundStyle(DS.Colors.inkMuted)
                        }
                    }
                    .padding(.vertical, 2)
                    .accessibilityElement(children: .combine)
                }
            } header: {
                SectionTitle(title, count: points.count)
            } footer: {
                SectionNote(hint)
            }
        }
    }
}

struct JobDescriptionView: View {
    let company: String
    let markdown: String
    /// Kept, so that the text is taken apart once and not each time the screen is drawn. Not done in
    /// `init`: the page that links here makes this view again and again without showing it.
    @State private var blocks: [ListingText.Block] = []

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 12) {
                ForEach(Array(blocks.enumerated()), id: \.offset) { _, block in
                    switch block {
                    case .heading(let text):
                        Text(ListingText.inline(text))
                            .textRole(.heading)
                            .padding(.top, 8)
                            .accessibilityAddTraits(.isHeader)
                    case .bullet(let text, let marker):
                        HStack(alignment: .firstTextBaseline, spacing: 8) {
                            Text(marker).foregroundStyle(DS.Colors.inkMuted)
                            Text(ListingText.inline(text))
                        }
                    case .paragraph(let text):
                        Text(ListingText.inline(text))
                    }
                }
            }
            .foregroundStyle(DS.Colors.ink)
            .textSelection(.enabled)
            .padding(20)
            .paperCard()
            .frame(maxWidth: 640, alignment: .leading)
            .padding(16)
            .frame(maxWidth: .infinity)
        }
        .background(DS.Colors.canvasApp)
        .onChange(of: markdown, initial: true) { blocks = ListingText.blocks(markdown) }
        .navigationTitle(company)
        .navigationBarTitleDisplayMode(.inline)
    }
}
