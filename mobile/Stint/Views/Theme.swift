import SwiftUI

/// The web app's "proof room" palette, with a dark counterpart: paper, ink, and two pencils.
/// Blue is for things you can act on, red for what is late or closed.
extension Color {
    static let paper = Color(light: 0xF7F8F6, dark: 0x14181B)
    static let sheet = Color(light: 0xFFFFFF, dark: 0x1F262A)
    static let ink = Color(light: 0x1D2327, dark: 0xECEFEE)
    static let graphite = Color(light: 0x5B6670, dark: 0xA3AEB6)
    static let bluePencil = Color(light: 0x2457C5, dark: 0x8DB0FF)
    static let redPencil = Color(light: 0xC2352B, dark: 0xF28B82)

    private init(light: UInt32, dark: UInt32) {
        self.init(uiColor: UIColor { traits in
            let hex = traits.userInterfaceStyle == .dark ? dark : light
            return UIColor(
                red: CGFloat(hex >> 16 & 0xFF) / 255, green: CGFloat(hex >> 8 & 0xFF) / 255,
                blue: CGFloat(hex & 0xFF) / 255, alpha: 1)
        })
    }
}

extension ShapeStyle where Self == Color {
    static var paper: Color { Color.paper }
    static var sheet: Color { Color.sheet }
    static var ink: Color { Color.ink }
    static var graphite: Color { Color.graphite }
    static var bluePencil: Color { Color.bluePencil }
    static var redPencil: Color { Color.redPencil }
}

/// Section titles are set like the web app's: serif, sentence case, in ink.
struct SectionTitle: View {
    let text: String
    init(_ text: String) { self.text = text }

    var body: some View {
        Text(text)
            .font(.system(.title3, design: .serif, weight: .semibold))
            .foregroundStyle(.ink)
            .textCase(nil)
    }
}

extension View {
    /// Lists sit on paper instead of the system's grey.
    func onPaper() -> some View {
        scrollContentBackground(.hidden).background(Color.paper)
    }
}
