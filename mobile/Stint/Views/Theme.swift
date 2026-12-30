import SwiftUI

/// Black, white and grey, with the same values as the tokens in web/src/app/globals.css.
/// Colour is content: the stage of an application, errors, and the accent you choose.
enum DS {
    enum Colors {
        // Surfaces, from the back to the front
        static let canvas = Color(light: 0xE9E9ECFF, dark: 0x0B0B0CFF)
        static let paper = Color(light: 0xFFFFFFFF, dark: 0x1A1A1CFF)
        static let fill = Color(light: 0xEEEEF0FF, dark: 0x2A2A2DFF)

        // Ink. With Increase Contrast, muted text becomes ink and lines become the control line.
        static let ink = Color(light: 0x1D1D1FFF, dark: 0xF5F5F7FF)
        static let inkMuted = Color(light: 0x5C5C61FF, dark: 0xAEAEB4FF, highContrast: (light: 0x1D1D1FFF, dark: 0xF5F5F7FF))
        static let alert = Color(light: 0xA3231DFF, dark: 0xFF9C94FF)

        // Controls
        static let signal = Color(light: 0x1D1D1FFF, dark: 0xF5F5F7FF)
        static let onSignal = Color(light: 0xFFFFFFFF, dark: 0x1D1D1FFF)
        static let control = Color(light: 0x85858BFF, dark: 0x7C7C82FF)

        // Lines
        static let hairline = Color(light: 0x1D1D1F1A, dark: 0xFFFFFF1F, highContrast: (light: 0x85858BFF, dark: 0x7C7C82FF))
        static let edge = Color(light: 0x1D1D1F14, dark: 0xFFFFFF1A, highContrast: (light: 0x85858BFF, dark: 0x7C7C82FF))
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
        static let card: CGFloat = 14
        static let panel: CGFloat = 18
    }

    enum Motion {
        /// Presses, and anything that answers a touch.
        static let press = Animation.timingCurve(0.23, 1, 0.32, 1, duration: 0.16)
        /// Something sliding to its new place.
        static let slide = Animation.timingCurve(0.32, 0.72, 0, 1, duration: 0.28)
        /// Used instead of the others with Reduce Motion.
        static let fade = Animation.easeOut(duration: 0.2)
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
        case .green: Color(light: 0x15803DFF, dark: 0x7BD88FFF)
        case .purple: Color(light: 0x7E22CEFF, dark: 0xC9A6FFFF)
        case .pink: Color(light: 0xB0157AFF, dark: 0xFF9FD0FF)
        }
    }

    /// For the system's own controls that always put white on their colour, also in the dark.
    var underWhite: Color {
        switch self {
        case .ink: Color(light: 0x1D1D1FFF, dark: 0x5C5C61FF)
        case .blue: Color(light: 0x1D4ED8FF, dark: 0x1D4ED8FF)
        case .teal: Color(light: 0x0F766EFF, dark: 0x0F766EFF)
        case .green: Color(light: 0x15803DFF, dark: 0x15803DFF)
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
        case .hero: -0.8
        case .title: -0.4
        case .heading: -0.2
        default: 0
        }
    }
}

// MARK: - Surfaces

private struct Glass<S: InsettableShape>: ViewModifier {
    let shape: S

    @ViewBuilder func body(content: Content) -> some View {
        if #available(iOS 26, *) {
            content.glassEffect(.regular, in: shape)
        } else {
            // The shadow belongs to the glass. On `content` it would also fall from the words.
            content
                .background { shape.fill(.regularMaterial).shadow(color: .black.opacity(0.18), radius: 17, y: 8) }
                .overlay(shape.strokeBorder(DS.Colors.edge, lineWidth: 0.5))
        }
    }
}

extension View {
    func textRole(_ role: TextRole) -> some View { font(role.font).tracking(role.tracking) }

    /// For what floats over content. Never behind a list or a page of text.
    func glass<S: InsettableShape>(in shape: S) -> some View { modifier(Glass(shape: shape)) }

    /// For what is read: a sheet of paper on the canvas.
    func paperCard(radius: CGFloat = DS.Radius.panel) -> some View {
        let shape = RoundedRectangle(cornerRadius: radius, style: .continuous)
        return background { shape.fill(DS.Colors.paper).shadow(color: .black.opacity(0.06), radius: 8, y: 4) }
            .overlay(shape.strokeBorder(DS.Colors.edge))
    }

    /// A list or form on the canvas instead of the system's background.
    func onCanvas() -> some View {
        scrollContentBackground(.hidden).background(DS.Colors.canvas)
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
                .fontWeight(.semibold)
                .foregroundStyle(DS.Colors.onSignal)
                .padding(.horizontal, 16)
                .frame(minHeight: 48)
                .background(.tint, in: Capsule())
                .contentShape(Capsule())
                .opacity(!isEnabled ? 0.6 : configuration.isPressed && reduceMotion ? 0.8 : 1)
                .scaleEffect(configuration.isPressed && !reduceMotion ? 0.97 : 1)
                .animation(DS.Motion.press, value: configuration.isPressed)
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
        .padding(.horizontal, 9)
        .padding(.vertical, 3)
        .background(onCanvas ? DS.Colors.paper : DS.Colors.fill, in: Capsule())
    }
}

/// The icon at the start of a row, in ink and in a column of its own.
struct RowIcon: View {
    let systemName: String

    init(_ systemName: String) { self.systemName = systemName }

    var body: some View {
        Image(systemName: systemName)
            .font(.system(.body, weight: .medium))
            .foregroundStyle(DS.Colors.ink)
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
