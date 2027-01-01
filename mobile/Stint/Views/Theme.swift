import SwiftUI

/// Cloudlight: paper on cool mist and charcoal for what you press, with the same values as the
/// tokens in web/src/app/globals.css. Colour is data: a stage, an error, and the accent you choose.
enum DS {
    enum Colors {
        // Surfaces, from the back to the front
        static let canvasApp = Color(light: 0xF4F6FAFF, dark: 0x121318FF)
        static let paper = Color(light: 0xFFFFFFFF, dark: 0x1B1D24FF)
        static let cloud = Color(light: 0xEBF0F8FF, dark: 0x232630FF)

        // Ink. With Increase Contrast, muted text becomes ink and lines become the control line.
        static let ink = Color(light: 0x1F2025FF, dark: 0xF4F6FAFF)
        static let inkMuted = Color(light: 0x5B5E66FF, dark: 0x9FA4B2FF, highContrast: (light: 0x1F2025FF, dark: 0xF4F6FAFF))
        static let alert = Color(light: 0xB03810FF, dark: 0xFF8A6BFF)

        // Controls
        static let signal = Color(light: 0x1F2025FF, dark: 0xEBF0F8FF)
        static let onSignal = Color(light: 0xEBF0F8FF, dark: 0x1F2025FF)
        static let selection = Color(light: 0x1F20251F, dark: 0xFFFFFF21)
        static let control = Color(light: 0x797E8AFF, dark: 0x7C8291FF)

        // Lines
        static let hairline = Color(light: 0x1F202514, dark: 0xFFFFFF1A, highContrast: (light: 0x797E8AFF, dark: 0x7C8291FF))
        static let shadow = Color(light: 0x1F202512, dark: 0x00000059)
        static let edge = Color(light: 0x1F20250F, dark: 0xFFFFFF17, highContrast: (light: 0x797E8AFF, dark: 0x7C8291FF))
    }

    enum Gradients {
        /// Morning light, behind the top of the first screen.
        static let heroSky = LinearGradient(
            colors: [Color(light: 0xD2E5FFFF, dark: 0x1A2645FF), Color(light: 0xFFF9EEFF, dark: 0x121318FF), Colors.canvasApp],
            startPoint: .top, endPoint: .bottom)
    }

    /// The stage of an application, on its dots and bars only. Its name is always next to them.
    enum Stage {
        static let saved = Color(light: 0x64748BFF, dark: 0x64748BFF)
        static let applied = Color(light: 0x3B82F6FF, dark: 0x3B82F6FF)
        static let assessment = Color(light: 0xA855F7FF, dark: 0xA855F7FF)
        static let interview = Color(light: 0xFF9F0AFF, dark: 0xFF9F0AFF)
        static let offer = Color(light: 0x22C55EFF, dark: 0x22C55EFF)
        static let rejected = Color(light: 0xF0735FFF, dark: 0xF0735FFF)
        static let ghosted = Color(light: 0x84848BFF, dark: 0x71737CFF)
    }

    enum Radius {
        static let tile: CGFloat = 8
        static let media: CGFloat = 18
    }

    enum Motion {
        /// Presses, and anything that answers a touch.
        static let press = Animation.timingCurve(0.23, 1, 0.32, 1, duration: 0.16)
        /// Something sliding to its new place.
        static let slide = Animation.timingCurve(0.32, 0.72, 0, 1, duration: 0.3)
        /// Used instead of the others with Reduce Motion.
        static let fade = Animation.easeOut(duration: 0.18)
    }
}

// MARK: - Accent

/// What can be pressed, in the colour chosen in Settings. The names and values are the web app's.
enum Accent: String, CaseIterable {
    case ink, blue, teal, green, purple, pink

    static let key = "accent"

    var name: String {
        switch self {
        case .ink: "Black and white"
        case .blue: "Blue"
        case .teal: "Teal"
        case .green: "Green"
        case .purple: "Purple"
        case .pink: "Pink"
        }
    }

    /// Text, icons and the main button, whose label is `DS.Colors.onSignal`.
    var color: Color {
        switch self {
        case .ink: DS.Colors.signal
        case .blue: Color(light: 0x1D4ED8FF, dark: 0x93B4FFFF)
        case .teal: Color(light: 0x0F766EFF, dark: 0x6FD6C8FF)
        case .green: Color(light: 0x137A39FF, dark: 0x7BD88FFF)
        case .purple: Color(light: 0x7E22CEFF, dark: 0xC9A6FFFF)
        case .pink: Color(light: 0xB0157AFF, dark: 0xFF9FD0FF)
        }
    }

    /// For the system's own controls that always put white on their colour, also in the dark.
    var underWhite: Color {
        switch self {
        case .ink: Color(light: 0x1F2025FF, dark: 0x5B5E66FF)
        case .blue: Color(light: 0x1D4ED8FF, dark: 0x1D4ED8FF)
        case .teal: Color(light: 0x0F766EFF, dark: 0x0F766EFF)
        case .green: Color(light: 0x137A39FF, dark: 0x137A39FF)
        case .purple: Color(light: 0x7E22CEFF, dark: 0x7E22CEFF)
        case .pink: Color(light: 0xB0157AFF, dark: 0xB0157AFF)
        }
    }
}

// MARK: - Type

/// The system font at Dynamic Type sizes. Titles are set tighter, as on the web.
enum TextRole {
    case hero, title, heading, row, body, secondary, caption

    var font: Font {
        switch self {
        case .hero: .system(.largeTitle, weight: .semibold)
        case .title: .system(.title2, weight: .semibold)
        case .heading: .system(.headline, weight: .semibold)
        case .row: .system(.body, weight: .medium)
        case .body: .system(.body)
        case .secondary: .system(.subheadline)
        case .caption: .system(.footnote)
        }
    }

    var tracking: CGFloat {
        switch self {
        case .hero: -0.9
        case .title: -0.4
        case .heading: -0.2
        default: 0
        }
    }
}

extension TextRole {
    /// The system sets the large title of a screen in bold. Here it is semibold, like every other title.
    @MainActor static func styleLargeTitles() {
        let size = UIFont.preferredFont(forTextStyle: .largeTitle, compatibleWith: .init(preferredContentSizeCategory: .large)).pointSize
        UINavigationBar.appearance().largeTitleTextAttributes = [
            .font: UIFontMetrics(forTextStyle: .largeTitle).scaledFont(for: .systemFont(ofSize: size, weight: .semibold)),
            .kern: TextRole.hero.tracking,
            .foregroundColor: UIColor(DS.Colors.ink),
        ]
    }
}

// MARK: - Surfaces

private struct Glass<S: InsettableShape>: ViewModifier {
    let shape: S
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    @Environment(\.colorSchemeContrast) private var contrast

    @ViewBuilder func body(content: Content) -> some View {
        if #available(iOS 26, *) {
            content.glassEffect(.regular, in: shape)
        } else if reduceTransparency || contrast == .increased {
            // iOS 26 does this by itself.
            content
                .background { shape.fill(DS.Colors.paper).shadow(color: .black.opacity(0.14), radius: 12, y: 4) }
                .overlay(
                    shape.strokeBorder(contrast == .increased ? DS.Colors.control : DS.Colors.edge, lineWidth: 1))
        } else {
            // The shadow belongs to the glass. On `content` it would also fall from the words.
            content
                .background { shape.fill(.regularMaterial).shadow(color: .black.opacity(0.14), radius: 12, y: 4) }
                .overlay(shape.strokeBorder(.white.opacity(0.36), lineWidth: 0.5))
        }
    }
}

extension View {
    func textRole(_ role: TextRole) -> some View { font(role.font).tracking(role.tracking) }

    /// For what floats over content. Never behind a list or a page of text.
    func glass<S: InsettableShape>(in shape: S) -> some View { modifier(Glass(shape: shape)) }

    /// For what is read: a sheet of paper on the canvas.
    func paperCard(radius: CGFloat = DS.Radius.media) -> some View {
        let shape = RoundedRectangle(cornerRadius: radius, style: .continuous)
        return background { shape.fill(DS.Colors.paper).shadow(color: DS.Colors.shadow, radius: 10, y: 4) }
            .overlay(shape.strokeBorder(DS.Colors.edge, lineWidth: 0.5))
    }

    /// A list or form on the mist of the app instead of the system's background.
    func onAppCanvas() -> some View {
        scrollContentBackground(.hidden).background(DS.Colors.canvasApp)
    }

    /// The rows of such a list.
    func paperRows() -> some View {
        listRowBackground(DS.Colors.paper).listRowSeparatorTint(DS.Colors.hairline)
    }
}

// MARK: - Buttons

/// One per screen: the filled capsule, in the accent.
struct PrimaryButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View { Filled(configuration: configuration) }

    private struct Filled: View {
        let configuration: ButtonStyleConfiguration
        @Environment(\.isEnabled) private var isEnabled
        @Environment(\.accessibilityReduceMotion) private var reduceMotion

        var body: some View {
            configuration.label
                .fontWeight(.medium)
                .foregroundStyle(DS.Colors.onSignal)
                .padding(.horizontal, 20)
                .frame(minHeight: 48)
                .background(.tint, in: Capsule())
                .contentShape(Capsule())
                .opacity(!isEnabled ? 0.5 : configuration.isPressed && reduceMotion ? 0.82 : 1)
                .scaleEffect(configuration.isPressed && !reduceMotion ? 0.97 : 1)
                .animation(reduceMotion ? DS.Motion.fade : DS.Motion.press, value: configuration.isPressed)
        }
    }
}

// MARK: - Small parts

extension ApplicationStatus {
    var color: Color {
        switch self {
        case .saved: DS.Stage.saved
        case .applied: DS.Stage.applied
        case .assessment: DS.Stage.assessment
        case .interview: DS.Stage.interview
        case .offer: DS.Stage.offer
        case .ghosted: DS.Stage.ghosted
        case .rejected: DS.Stage.rejected
        }
    }
}

/// A fact in a word or two, with the dot of a stage where it names one.
struct Chip: View {
    let text: String
    let dot: Color?
    let onCanvas: Bool

    init(_ text: String, dot: Color? = nil, onCanvas: Bool = false) {
        self.text = text
        self.dot = dot
        self.onCanvas = onCanvas
    }

    var body: some View {
        HStack(spacing: 6) {
            if let dot { Circle().fill(dot).frame(width: 7, height: 7) }
            Text(text)
        }
        .font(.system(.caption, weight: .medium))
        .monospacedDigit()
        .foregroundStyle(DS.Colors.ink)
        .padding(.horizontal, 10)
        .padding(.vertical, 4)
        .background(onCanvas ? DS.Colors.paper : DS.Colors.cloud, in: Capsule())
    }
}

/// How something is divided, as a row of lit ticks. Its words have to say the same.
struct EnergyBar: View {
    struct Part: Identifiable {
        let id: String
        let count: Int
        let color: Color
    }

    let parts: [Part]
    /// What the whole row stands for. Ticks that belong to no part stay unlit.
    let total: Int
    @ScaledMetric(relativeTo: .body) private var height = 20

    private static let tick: CGFloat = 4
    private static let gap: CGFloat = 3

    var body: some View {
        Canvas { context, size in
            let count = max(1, Int((size.width + Self.gap) / (Self.tick + Self.gap)))
            // Spread the ticks so that the last one ends at the edge.
            let step = count > 1 ? (size.width - Self.tick) / CGFloat(count - 1) : 0
            let lit = Self.lit(parts, of: total, ticks: count)
            for index in 0..<count {
                let frame = CGRect(x: CGFloat(index) * step, y: 0, width: Self.tick, height: size.height)
                let color = index < lit.count ? lit[index] : DS.Colors.selection
                context.fill(Capsule().path(in: frame), with: .color(color))
                if index < lit.count {
                    // Light from above, as on the web.
                    context.fill(
                        Capsule().path(in: frame),
                        with: .linearGradient(
                            Gradient(colors: [.white.opacity(0.3), .clear]),
                            startPoint: .zero, endPoint: CGPoint(x: 0, y: size.height)))
                }
            }
        }
        .frame(height: height)
        .accessibilityHidden(true)
    }

    /// The colour of each lit tick. Every part that has something gets at least one.
    nonisolated static func lit(_ parts: [Part], of total: Int, ticks: Int) -> [Color] {
        guard total > 0 else { return [] }
        let colors = parts.filter { $0.count > 0 }.flatMap { part in
            let share = Double(part.count) / Double(total) * Double(ticks)
            return Array(repeating: part.color, count: max(1, Int(share.rounded())))
        }
        return Array(colors.prefix(ticks))
    }
}

/// The icon at the start of a row, in a column of its own.
struct RowIcon: View {
    let systemName: String
    let color: Color

    init(_ systemName: String, color: Color = DS.Colors.ink) {
        self.systemName = systemName
        self.color = color
    }

    var body: some View {
        Image(systemName: systemName)
            .font(.system(.body, weight: .medium))
            .foregroundStyle(color)
            .frame(minWidth: 28)
            .accessibilityHidden(true)
    }
}

/// The name of a section, with how many rows it has.
struct SectionTitle: View {
    let text: String
    var count: Int?
    var dot: Color?

    init(_ text: String, count: Int? = nil, dot: Color? = nil) {
        self.text = text
        self.count = count
        self.dot = dot
    }

    var body: some View {
        HStack(spacing: 8) {
            if let dot { Circle().fill(dot).frame(width: 8, height: 8) }
            Text(text)
                .textRole(.heading)
                .foregroundStyle(DS.Colors.ink)
            Spacer()
            if let count { Chip(count.formatted(), onCanvas: true) }
        }
        .textCase(nil)
    }
}

/// The line under a section. The system's grey is too faint for the canvas.
struct SectionNote: View {
    let text: String

    init(_ text: String) { self.text = text }

    var body: some View { Text(text).foregroundStyle(DS.Colors.inkMuted) }
}

// MARK: - Colour from hex

extension Color {
    /// RGBA hex for the light and dark appearance, and for Increase Contrast where it differs.
    init(light: UInt32, dark: UInt32, highContrast: (light: UInt32, dark: UInt32)? = nil) {
        self.init(uiColor: UIColor { traits in
            let isDark = traits.userInterfaceStyle == .dark
            let pair = traits.accessibilityContrast == .high ? highContrast ?? (light, dark) : (light, dark)
            return UIColor(rgba: isDark ? pair.1 : pair.0)
        })
    }
}

private extension UIColor {
    convenience init(rgba: UInt32) {
        self.init(
            red: CGFloat(rgba >> 24 & 0xFF) / 255,
            green: CGFloat(rgba >> 16 & 0xFF) / 255,
            blue: CGFloat(rgba >> 8 & 0xFF) / 255,
            alpha: CGFloat(rgba & 0xFF) / 255
        )
    }
}
