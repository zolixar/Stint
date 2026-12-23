import CoreTransferable
import PDFKit
import SwiftUI

struct PDFScreen: View {
    let document: Document
    let url: URL

    var body: some View {
        Group {
            if PDFDocument(url: url) != nil {
                PDFPages(url: url).ignoresSafeArea(edges: .bottom)
            } else {
                ContentUnavailableView(
                    "Couldn't open this PDF", systemImage: "doc.text",
                    description: Text("Pull down on Applications to download it again from your Mac."))
                    .background(Color.paper)
            }
        }
        .navigationTitle(document.kind == .compiled ? "Your resume" : document.name)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ShareLink(
                item: SharedPDF(name: document.name, url: url),
                preview: SharePreview(document.name))
        }
    }
}

private struct PDFPages: UIViewRepresentable {
    let url: URL

    func makeUIView(context: Context) -> PDFView {
        let view = PDFView()
        view.autoScales = true
        view.backgroundColor = UIColor(Color.paper)
        view.document = PDFDocument(url: url)
        return view
    }

    func updateUIView(_ view: PDFView, context: Context) {
        if view.document?.documentURL != url { view.document = PDFDocument(url: url) }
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
