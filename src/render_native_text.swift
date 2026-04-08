import AppKit
import CoreText
import Foundation

struct Options {
    var text: String = "A"
    var fontFamily: String?
    var fontSize: CGFloat = 96
    var output: String = "/tmp/tui-font-native.png"
    var foreground = NSColor.white
    var canvasHeight: CGFloat = 64
    var targetGlyphHeight: CGFloat = 24
    var paddingX: CGFloat = 4
}

func parseArgs() -> Options {
    var options = Options()
    let args = Array(CommandLine.arguments.dropFirst())
    var index = 0

    while index < args.count {
        let arg = args[index]
        switch arg {
        case "--text":
            index += 1
            if index < args.count { options.text = args[index] }
        case "--font-family":
            index += 1
            if index < args.count { options.fontFamily = args[index] }
        case "--font-size":
            index += 1
            if index < args.count, let value = Double(args[index]) { options.fontSize = CGFloat(value) }
        case "--output":
            index += 1
            if index < args.count { options.output = args[index] }
        case "--canvas-height":
            index += 1
            if index < args.count, let value = Double(args[index]) { options.canvasHeight = CGFloat(value) }
        case "--target-glyph-height":
            index += 1
            if index < args.count, let value = Double(args[index]) { options.targetGlyphHeight = CGFloat(value) }
        case "--padding-x":
            index += 1
            if index < args.count, let value = Double(args[index]) { options.paddingX = CGFloat(value) }
        default:
            break
        }
        index += 1
    }

    if let envFamily = ProcessInfo.processInfo.environment["TUI_FONT_FAMILY"], !envFamily.isEmpty, options.fontFamily == nil {
        options.fontFamily = envFamily
    }

    return options
}

func fontSupportsText(_ font: NSFont, text: NSString) -> Bool {
    let scalars = Array((text as String).utf16)
    if scalars.isEmpty { return true }

    var glyphs = Array(repeating: CGGlyph(), count: scalars.count)
    return CTFontGetGlyphsForCharacters(font as CTFont, scalars, &glyphs, scalars.count)
}

func findInstalledFontSupportingText(size: CGFloat, text: NSString) -> NSFont? {
    for postScriptName in NSFontManager.shared.availableFonts {
        guard let candidate = NSFont(name: postScriptName, size: size) else { continue }
        if fontSupportsText(candidate, text: text) {
            return candidate
        }
    }
    return nil
}

func resolveFont(_ options: Options, size: CGFloat, text: NSString) -> NSFont {
    if let family = options.fontFamily {
        if let exact = NSFont(name: family, size: size), fontSupportsText(exact, text: text) {
            return exact
        }

        if let familyFont = NSFontManager.shared.font(withFamily: family, traits: [], weight: 5, size: size),
           fontSupportsText(familyFont, text: text) {
            return familyFont
        }

        if let members = NSFontManager.shared.availableMembers(ofFontFamily: family) {
            for member in members {
                guard let postScriptName = member.first as? String,
                      let candidate = NSFont(name: postScriptName, size: size) else { continue }
                if fontSupportsText(candidate, text: text) {
                    return candidate
                }
            }
        }
    }

    let system = NSFont.monospacedSystemFont(ofSize: size, weight: .regular)
    if fontSupportsText(system, text: text) {
        return system
    }

    if let fallback = CTFontCreateForString(system as CTFont, text, CFRange(location: 0, length: text.length)) as NSFont? {
        if fontSupportsText(fallback, text: text) {
            return fallback
        }
    }

    if let installed = findInstalledFontSupportingText(size: size, text: text) {
        return installed
    }

    return system
}

func measure(_ text: NSString, font: NSFont) -> CGSize {
    let paragraph = NSMutableParagraphStyle()
    paragraph.lineBreakMode = .byClipping
    let attributes: [NSAttributedString.Key: Any] = [
        .font: font,
        .paragraphStyle: paragraph,
    ]
    return text.size(withAttributes: attributes)
}

func fittedFont(for text: NSString, options: Options) -> (NSFont, CGSize) {
    let minSize: CGFloat = 4
    let maxSize: CGFloat = max(options.fontSize, options.targetGlyphHeight * 4)
    var low = minSize
    var high = maxSize
    var bestFont = resolveFont(options, size: options.fontSize, text: text)
    var bestSize = measure(text, font: bestFont)

    for _ in 0..<20 {
        let candidate = (low + high) / 2
        let font = resolveFont(options, size: candidate, text: text)
        let size = measure(text, font: font)

        if size.height <= options.targetGlyphHeight {
            bestFont = font
            bestSize = size
            low = candidate
        } else {
            high = candidate
        }
    }

    return (bestFont, bestSize)
}

func render(_ options: Options) throws {
    let text = options.text as NSString
    let (font, rawSize) = fittedFont(for: text, options: options)
    let paragraph = NSMutableParagraphStyle()
    paragraph.lineBreakMode = .byClipping

    let attributes: [NSAttributedString.Key: Any] = [
        .font: font,
        .foregroundColor: options.foreground,
        .paragraphStyle: paragraph,
    ]

    let width = Int(ceil(rawSize.width + options.paddingX * 2))
    let height = Int(ceil(options.canvasHeight))

    let image = NSImage(size: NSSize(width: width, height: height))
    image.lockFocusFlipped(false)

    NSColor.clear.setFill()
    NSRect(x: 0, y: 0, width: width, height: height).fill()

    let x = options.paddingX
    let y = max(0, (options.canvasHeight - rawSize.height) / 2)
    text.draw(at: NSPoint(x: x, y: y), withAttributes: attributes)

    image.unlockFocus()

    guard let tiff = image.tiffRepresentation,
          let rep = NSBitmapImageRep(data: tiff),
          let png = rep.representation(using: .png, properties: [:]) else {
        throw NSError(domain: "render_native_text", code: 1, userInfo: [NSLocalizedDescriptionKey: "Failed to create PNG"])
    }

    try png.write(to: URL(fileURLWithPath: options.output))
}

do {
    try render(parseArgs())
} catch {
    FileHandle.standardError.write(Data("\(error.localizedDescription)\n".utf8))
    exit(1)
}
