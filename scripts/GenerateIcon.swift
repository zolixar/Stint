import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

// The icon is drawn once, as desktop/icons-src/stint.png: 1024 pixels with the margin and shadow of
// a Mac icon. mobile/Stint/Assets.xcassets/AppIcon.appiconset/icon.png is the same picture as a
// full square, because iOS rounds the corners itself. After changing them, run
//
//     swift scripts/GenerateIcon.swift        from any folder, for the mark inside the apps
//     pnpm icon                               in desktop/, for the sizes of the Mac app

/// The checkout this script is in, wherever it is run from.
let repository = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()

func fail(_ message: String) -> Never {
    FileHandle.standardError.write(Data("GenerateIcon: \(message)\n".utf8))
    exit(1)
}

func read(_ path: String) -> CGImage {
    guard let file = CGImageSourceCreateWithURL(repository.appending(path: path) as CFURL, nil),
          let image = CGImageSourceCreateImageAtIndex(file, 0, nil)
    else { fail("couldn’t read \(path)") }
    return image
}

/// The rounded square without the Mac's margin and shadow, for next to the name "stint".
func writeMark(from icon: CGImage, pixels: Int, to paths: [String]) {
    guard let sRGB = CGColorSpace(name: CGColorSpace.sRGB),
          let context = CGContext(
            data: nil, width: pixels, height: pixels, bitsPerComponent: 8, bytesPerRow: 0,
            space: sRGB, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
    else { fail("couldn’t make a canvas of \(pixels) pixels") }
    // A hair of room around it, so the rounded edge isn't cut. Inside a Mac icon of 1024 pixels the
    // square is 824 wide, in the middle.
    let square = CGRect(x: 0, y: 0, width: pixels, height: pixels).insetBy(dx: 4, dy: 4)
    let scale = square.width / 824
    let radius = square.width * 0.225
    context.addPath(CGPath(roundedRect: square, cornerWidth: radius, cornerHeight: radius, transform: nil))
    context.clip()
    context.interpolationQuality = .high
    context.draw(
        icon,
        in: CGRect(
            x: square.minX - 100 * scale, y: square.minY - 100 * scale, width: 1024 * scale, height: 1024 * scale))
    guard let image = context.makeImage() else { fail("couldn’t draw the mark") }
    for path in paths {
        let url = repository.appending(path: path)
        guard let file = CGImageDestinationCreateWithURL(url as CFURL, UTType.png.identifier as CFString, 1, nil)
        else { fail("couldn’t write \(path)") }
        CGImageDestinationAddImage(file, image, nil)
        guard CGImageDestinationFinalize(file) else { fail("couldn’t write \(path)") }
    }
}

let icon = read("desktop/icons-src/stint.png")
guard icon.width == 1024, icon.height == 1024 else { fail("the icon has to be 1024 pixels wide and high") }
writeMark(
    from: icon, pixels: 192,
    to: [
        "web/src/app/icon.png",
        "desktop/src/icon.png",
        "mobile/Stint/Assets.xcassets/BrandMark.imageset/mark.png",
    ])
