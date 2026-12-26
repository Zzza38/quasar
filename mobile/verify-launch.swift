// Check the actual simulator pixels. A process ID alone also passes for a blank window.
import CoreGraphics
import Foundation
import ImageIO
import Vision

guard CommandLine.arguments.count >= 3 else { exit(2) }
let image = URL(fileURLWithPath: CommandLine.arguments[1])
let locating = CommandLine.arguments[2] == "--point"
guard !locating || CommandLine.arguments.count == 4 else { exit(2) }
let request = VNRecognizeTextRequest()
request.recognitionLevel = .accurate
request.recognitionLanguages = ["en-US"]
try VNImageRequestHandler(url: image, options: [:]).perform([request])
func normalized(_ value: String) -> String { value.lowercased().filter { $0.isLetter || $0.isNumber } }
let observations = request.results ?? []
if locating {
  // Vision reports normalized rectangles with a bottom-left origin. AXe
  // takes points measured from the top left. All supported portrait iPhone
  // simulators with fewer than 1000 pixels across have a 2x display.
  let target = normalized(CommandLine.arguments[3])
  let matches = observations.filter { observation in
    guard let candidate = observation.topCandidates(1).first else { return false }
    let label = normalized(candidate.string)
    // Never mistake "Don't Allow" for "Allow".
    return label == target || (target == "continuewithemail" && label.hasSuffix(target))
  }
  guard matches.count == 1,
        let source = CGImageSourceCreateWithURL(image as CFURL, nil),
        let pixels = CGImageSourceCreateImageAtIndex(source, 0, nil),
        pixels.height > pixels.width else { exit(1) }
  let bounds = matches[0].boundingBox
  let scale: CGFloat = pixels.width < 1000 ? 2 : 3
  print(Int(bounds.midX * CGFloat(pixels.width) / scale), Int((1 - bounds.midY) * CGFloat(pixels.height) / scale))
  exit(0)
}
let text = observations.compactMap { $0.topCandidates(1).first?.string }.joined(separator: " ")
let screen = normalized(text)
for term in CommandLine.arguments.dropFirst(2) {
  let excluded = term.hasPrefix("!")
  guard screen.contains(normalized(term)) != excluded else {
    print("Expected \(term) in \(image.lastPathComponent). Read: \(text)")
    exit(1)
  }
}
print("Verified \(image.lastPathComponent): \(text)")
