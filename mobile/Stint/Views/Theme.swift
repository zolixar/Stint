import SwiftUI

/// Soft-Tactile Graphite Design System tokens (Section 13.3).
enum DS {
    enum Colors {
        static let groundDark = Color(hex: 0x1F1F23)
        static let raisedDark = Color(hex: 0x2B2B30)
        static let sheetDark = Color(hex: 0x2C2C30)
        static let wellDark = Color(hex: 0x3A3A40)

        static let groundLight = Color(hex: 0xF2F2F7)
        static let raisedLight = Color(hex: 0xFFFFFF)
        static let wellLight = Color(hex: 0xE4E4E9)

        // Semantic Accents
        static let green = Color(hex: 0x22C55E)
        static let iosGreen = Color(hex: 0x30D158)
        static let greenLift = Color(hex: 0x6EE7A0)
        static let amber = Color(hex: 0xFF9F0A)
        static let orange = Color(hex: 0xFF9230)
        static let red = Color(hex: 0xFF453A)
        static let destructive = Color(hex: 0xFF5A52)
        static let gold = Color(hex: 0xF5B301)

        // Categorical Accents
        static let blue = Color(hex: 0x3B82F6)
        static let cyan = Color(hex: 0x06B6D4)
        static let teal = Color(hex: 0x14B8A6)
        static let sage = Color(hex: 0x5FC69A)
        static let coral = Color(hex: 0xF0735F)
        static let purple = Color(hex: 0xA855F7)
        static let indigo = Color(hex: 0x6366F1)
        static let slate = Color(hex: 0x64748B)
    }

    enum Radius {
        static let heatmapCell: CGFloat = 2.73
        static let microIcon: CGFloat = 6
        static let iconTile: CGFloat = 10
        static let action: CGFloat = 14
        static let popover: CGFloat = 15.5
        static let well: CGFloat = 20
        static let sheet: CGFloat = 22
        static let card: CGFloat = 24
        static let heroCard: CGFloat = 28
    }

    enum Motion {
        static let standard = Animation.spring(response: 0.42, dampingFraction: 0.82)
        static let card = Animation.spring(response: 0.45, dampingFraction: 0.90)
        static let progress = Animation.spring(response: 0.42, dampingFraction: 0.78)
    }
}

extension Color {
    init(hex: UInt32, opacity: Double = 1.0) {
        self.init(
            .sRGB,
            red: Double((hex >> 16) & 0xFF) / 255,
            green: Double((hex >> 8) & 0xFF) / 255,
            blue: Double(hex & 0xFF) / 255,
            opacity: opacity
        )
    }

    /// Adaptive Soft-Tactile Graphite tokens (Dark `#1F1F23`/`#2B2B30`/`#3A3A40`, Light `#F2F2F7`/`#FFFFFF`/`#E4E4E9`).
    static let paper = Color(light: 0xF2F2F7, dark: 0x1F1F23)
    static let sheet = Color(light: 0xFFFFFF, dark: 0x2B2B30)
    static let well = Color(light: 0xE4E4E9, dark: 0x3A3A40)
    static let ink = Color(light: 0x1C1C1E, dark: 0xF3F4F6)
    static let graphite = Color(light: 0x55565E, dark: 0xA1A3AC)
    static let inkFaint = Color(light: 0x84848B, dark: 0x71737C)
    static let bluePencil = Color(light: 0x2563EB, dark: 0x60A5FA)
    static let redPencil = Color(light: 0xDC2626, dark: 0xFF5A52)
    static let lockAmber = Color(light: 0xC2410C, dark: 0xFF9F0A)
    static let greenLift = Color(light: 0x15803D, dark: 0x6EE7A0)
    static let hairSoft = Color(uiColor: UIColor { traits in
        traits.userInterfaceStyle == .dark
            ? UIColor.white.withAlphaComponent(0.06)
            : UIColor.black.withAlphaComponent(0.06)
    })

    private init(light: UInt32, dark: UInt32) {
        self.init(uiColor: UIColor { traits in
            let hex = traits.userInterfaceStyle == .dark ? dark : light
            return UIColor(
                red: CGFloat(hex >> 16 & 0xFF) / 255,
                green: CGFloat(hex >> 8 & 0xFF) / 255,
                blue: CGFloat(hex & 0xFF) / 255,
                alpha: 1
            )
        })
    }
}

extension ShapeStyle where Self == Color {
    static var paper: Color { Color.paper }
    static var sheet: Color { Color.sheet }
    static var well: Color { Color.well }
    static var ink: Color { Color.ink }
    static var graphite: Color { Color.graphite }
    static var inkFaint: Color { Color.inkFaint }
    static var bluePencil: Color { Color.bluePencil }
    static var redPencil: Color { Color.redPencil }
    static var lockAmber: Color { Color.lockAmber }
    static var greenLift: Color { Color.greenLift }
}

extension ApplicationStatus {
    var accentColor: Color {
        switch self {
        case .saved: DS.Colors.slate
        case .applied: DS.Colors.blue
        case .assessment: DS.Colors.purple
        case .interview: DS.Colors.amber
        case .offer: DS.Colors.green
        case .ghosted: Color.inkFaint
        case .rejected: DS.Colors.coral
        }
    }
}

struct TopLitCardModifier: ViewModifier {
    @Environment(\.colorScheme) private var scheme
    var cornerRadius: CGFloat = DS.Radius.card
    var accent: Color?

    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
        content
            .background(
                ZStack {
                    shape.fill(scheme == .dark ? DS.Colors.raisedDark : DS.Colors.raisedLight)
                    if scheme == .dark {
                        shape.fill(
                            LinearGradient(
                                colors: [Color.white.opacity(0.055), .clear],
                                startPoint: .top,
                                endPoint: UnitPoint(x: 0.5, y: 0.55)
                            )
                        )
                    }
                }
            )
            .overlay(
                shape.strokeBorder(
                    LinearGradient(
                        colors: borderColors,
                        startPoint: .top,
                        endPoint: .bottom
                    ),
                    lineWidth: 1
                )
            )
    }

    private var borderColors: [Color] {
        if let accent {
            return [accent.opacity(0.45), accent.opacity(0.18)]
        }
        return scheme == .dark
            ? [Color.white.opacity(0.11), Color.white.opacity(0.02)]
            : [Color(hex: 0x14161C).opacity(0.06), Color(hex: 0x14161C).opacity(0.13)]
    }
}

/// 32x32 category-tinted rounded icon tile (`10pt` continuous corners, 16% tint fill).
struct TintedIconTile: View {
    let systemName: String
    let color: Color
    var size: CGFloat = 32

    var body: some View {
        Image(systemName: systemName)
            .font(.system(size: size * 0.46, weight: .semibold))
            .foregroundStyle(color)
            .frame(width: size, height: size)
            .background(
                color.opacity(0.16),
                in: RoundedRectangle(cornerRadius: DS.Radius.iconTile, style: .continuous)
            )
    }
}

/// Tactile primary brand action button (`#22C55E`, 14pt continuous radius, rounded bold label).
struct TactilePrimaryButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(.body, design: .rounded, weight: .bold))
            .foregroundStyle(Color(hex: 0x0B1F12))
            .padding(.horizontal, 18)
            .padding(.vertical, 13)
            .background(
                DS.Colors.green.opacity(configuration.isPressed ? 0.85 : 1),
                in: RoundedRectangle(cornerRadius: DS.Radius.action, style: .continuous)
            )
            .scaleEffect(configuration.isPressed ? 0.985 : 1)
            .animation(DS.Motion.standard, value: configuration.isPressed)
    }
}

/// Section headers: rounded bold display typography with optional trailing tabular count capsule.
struct SectionTitle: View {
    let text: String
    var count: Int?
    var dotColor: Color?

    init(_ text: String, count: Int? = nil, dotColor: Color? = nil) {
        self.text = text
        self.count = count
        self.dotColor = dotColor
    }

    var body: some View {
        HStack(spacing: 8) {
            if let dotColor {
                Circle()
                    .fill(dotColor)
                    .frame(width: 8, height: 8)
            }
            Text(text)
                .font(.system(.headline, design: .rounded, weight: .bold))
                .foregroundStyle(.ink)
                .textCase(nil)
            Spacer()
            if let count {
                Text(count, format: .number)
                    .font(.system(.caption2, design: .rounded, weight: .bold))
                    .monospacedDigit()
                    .foregroundStyle(.graphite)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 3)
                    .background(Color.well, in: Capsule())
            }
        }
    }
}

extension View {
    func topLitCard(radius: CGFloat = DS.Radius.card, accent: Color? = nil) -> some View {
        modifier(TopLitCardModifier(cornerRadius: radius, accent: accent))
    }

    /// Lists sit on flat graphite ground (`#1F1F23` / `#F2F2F7`) instead of system grey.
    func onPaper() -> some View {
        scrollContentBackground(.hidden)
            .background(Color.paper)
            .listRowSeparatorTint(Color.hairSoft)
    }
}
