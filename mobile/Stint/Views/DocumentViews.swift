import CoreTransferable
import PDFKit
import SwiftUI

struct PDFScreen: View {
    let document: Document
    let url: URL
    @Environment(AppModel.self) private var model
    /// Read once, when the screen opens.
    @State private var pdf: PDFDocument?
    @State private var isBroken = false

    var body: some View {
        Group {
            if let pdf {
                PDFPages(pdf: pdf).ignoresSafeArea(edges: .bottom)
            } else if isBroken {
                ContentUnavailableView(
                    "Couldn't open this PDF", systemImage: "doc.text",
                    description: Text("Pull down on Applications to download it again from your Mac."))
                    .background(Color.paper)
            } else {
                Color.paper
            }
        }
        .onAppear {
            guard pdf == nil else { return }
            pdf = PDFDocument(url: url)
            isBroken = pdf == nil
        }
        // Only on the way out: without the file, the link to this screen goes away.
        .onDisappear { if isBroken { model.discardPDF(document) } }
        .navigationTitle(document.kind == .compiled ? "Your resume" : document.name)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if pdf != nil {
                ShareLink(
                    item: SharedPDF(name: document.name, url: url),
                    preview: SharePreview(document.name))
            }
        }
    }
}

private struct PDFPages: UIViewRepresentable {
    let pdf: PDFDocument

    func makeUIView(context: Context) -> PDFView {
        let view = PDFView()
        view.autoScales = true
        view.backgroundColor = UIColor(Color.paper)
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
                        ForEach(brief.notes, id: \.self) { Text($0).foregroundStyle(.graphite) }
                    }
                }
                group(.missing, "Gaps", "They ask for these and your resume doesn't show them. Have an honest answer ready.")
                group(.cut, "Left out of this version", "These are in your full resume, so you can bring them up.")
                group(.shown, "On your resume", "Expect questions about each of these.")
            }
            .listRowBackground(Color.sheet)
        }
        .onPaper()
        .navigationTitle("Interview at \(company)")
        .navigationBarTitleDisplayMode(.inline)
    }

    @ViewBuilder
    private func group(_ coverage: InterviewBrief.Coverage, _ title: String, _ hint: String) -> some View {
        let points = brief.points.filter { $0.coverage == coverage }
        if !points.isEmpty {
            Section {
                ForEach(points, id: \.keyword) { point in
                    VStack(alignment: .leading, spacing: 3) {
                        Text(point.keyword).font(.headline)
                        if let evidence = point.evidence {
                            Text(evidence).font(.system(.subheadline, design: .serif)).foregroundStyle(.graphite)
                        }
                    }
                    .accessibilityElement(children: .combine)
                }
            } header: {
                SectionTitle(title)
            } footer: {
                Text(hint)
            }
        }
    }
}

struct JobDescriptionView: View {
    let company: String
    let markdown: String

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 12) {
                ForEach(Array(ListingText.blocks(markdown).enumerated()), id: \.offset) { _, block in
                    switch block {
                    case .heading(let text):
                        Text(ListingText.inline(text))
                            .font(.system(.title3, design: .serif, weight: .semibold))
                            .padding(.top, 8)
                            .accessibilityAddTraits(.isHeader)
                    case .bullet(let text, let marker):
                        HStack(alignment: .firstTextBaseline, spacing: 8) {
                            Text(marker).foregroundStyle(.graphite)
                            Text(ListingText.inline(text))
                        }
                    case .paragraph(let text):
                        Text(ListingText.inline(text))
                    }
                }
            }
            .foregroundStyle(.ink)
            .textSelection(.enabled)
            .frame(maxWidth: 640, alignment: .leading)
            .padding(20)
            .frame(maxWidth: .infinity)
        }
        .background(Color.paper)
        .navigationTitle(company)
        .navigationBarTitleDisplayMode(.inline)
    }
}
