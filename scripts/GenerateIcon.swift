import CoreGraphics
import CoreText
import Foundation
import ImageIO
import UniformTypeIdentifiers

// Run `swift scripts/GenerateIcon.swift`, from any folder, to redraw the iPhone, Mac and browser
// tab icons, then `pnpm icon` in desktop/ to cut the Mac sizes.
// Same design as Sabit and Lumi: a flat colour, a faint 16 by 16 ledger grid and a Georgia Bold
// initial with a full stop. Stint's letters are white, on its blue pencil.

let blue: UInt32 = 0x2457C5, white: UInt32 = 0xFFFFFF

/// The checkout this script is in, wherever it is run from.
let repository = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()

func fail(_ message: String) -> Never {
    FileHandle.standardError.write(Data("GenerateIcon: \(message)\n".utf8))
    exit(1)
}

func rgb(_ hex: UInt32, alpha: CGFloat = 1) -> CGColor {
    CGColor(
        srgbRed: CGFloat(hex >> 16 & 255) / 255, green: CGFloat(hex >> 8 & 255) / 255,
        blue: CGFloat(hex & 255) / 255, alpha: alpha)
}

/// iOS rounds the corners itself and wants a full square. Mac icons bring their own shape and margin.
func writeIcon(pixels: Int, forMac: Bool = false, to path: String) {
    let full = CGFloat(pixels)
    let alpha: CGImageAlphaInfo = forMac ? .premultipliedLast : .noneSkipLast
    guard let sRGB = CGColorSpace(name: CGColorSpace.sRGB),
          let context = CGContext(
            data: nil, width: pixels, height: pixels, bitsPerComponent: 8, bytesPerRow: 0,
            space: sRGB, bitmapInfo: alpha.rawValue)
    else { fail("couldn’t make a canvas of \(pixels) pixels") }
    var s = full
    if forMac {
        s = full * 824 / 1024
        context.translateBy(x: (full - s) / 2, y: (full - s) / 2)
        let radius = s * 0.225
        context.addPath(
            CGPath(
                roundedRect: CGRect(x: 0, y: 0, width: s, height: s), cornerWidth: radius,
                cornerHeight: radius, transform: nil))
        context.clip()
    }

    context.setFillColor(rgb(blue))
    context.fill(CGRect(x: 0, y: 0, width: s, height: s))

    // At small sizes the grid would only look like dirt.
    if pixels >= 128 {
        context.setStrokeColor(rgb(white, alpha: 0.1))
        context.setLineWidth(max(1, s * 0.002))
        for i in 1..<16 {
            let p = CGFloat(i) * s / 16
            context.strokeLineSegments(between: [
                CGPoint(x: p, y: 0), CGPoint(x: p, y: s), CGPoint(x: 0, y: p), CGPoint(x: s, y: p),
            ])
        }
    }

    // Smaller than the single letters on Sabit and Lumi, so three characters keep their margin.
    let fontSize = s * 0.56
    guard let text = CFAttributedStringCreateMutable(nil, 0) else { fail("couldn’t set the letters") }
    CFAttributedStringReplaceString(text, CFRange(location: 0, length: 0), "St." as CFString)
    let all = CFRange(location: 0, length: 3)
    let font = CTFontCreateWithName("Georgia-Bold" as CFString, fontSize, nil)
    CFAttributedStringSetAttribute(text, all, kCTFontAttributeName, font)
    CFAttributedStringSetAttribute(text, all, kCTForegroundColorAttributeName, rgb(white))
    CFAttributedStringSetAttribute(text, all, kCTKernAttributeName, -fontSize * 0.035 as CFNumber)
    let line = CTLineCreateWithAttributedString(text)
    let bounds = CTLineGetBoundsWithOptions(line, .useGlyphPathBounds)
    context.textPosition = CGPoint(
        x: (s - bounds.width) / 2 - bounds.minX + s * 0.012, y: (s - bounds.height) / 2 - bounds.minY)
    CTLineDraw(line, context)

    let url = repository.appending(path: path)
    do {
        try FileManager.default.createDirectory(
            at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    } catch { fail("couldn’t make the folder of \(path): \(error.localizedDescription)") }
    guard let image = context.makeImage(),
          let file = CGImageDestinationCreateWithURL(
            url as CFURL, UTType.png.identifier as CFString, 1, nil)
    else { fail("couldn’t write \(path)") }
    CGImageDestinationAddImage(file, image, nil)
    guard CGImageDestinationFinalize(file) else { fail("couldn’t write \(path)") }
}

writeIcon(pixels: 1024, to: "mobile/Stint/Assets.xcassets/AppIcon.appiconset/icon.png")
writeIcon(pixels: 1024, forMac: true, to: "desktop/icons-src/stint.png")
writeIcon(pixels: 192, to: "web/src/app/icon.png")
