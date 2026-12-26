// Check the actual simulator pixels. A process ID alone also passes for a blank window.
import Foundation
import Vision

let image = URL(fileURLWithPath: CommandLine.arguments[1])
let request = VNRecognizeTextRequest()
request.recognitionLevel = .accurate
request.recognitionLanguages = ["en-US"]
try VNImageRequestHandler(url: image, options: [:]).perform([request])
let text = (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }.joined(separator: " ")
let normalized = text.lowercased().filter { $0.isLetter || $0.isNumber }
for term in CommandLine.arguments.dropFirst(2) {
  let excluded = term.hasPrefix("!")
  let word = term.lowercased().filter { $0.isLetter || $0.isNumber }
  guard normalized.contains(word) != excluded else {
    print("Expected \(term) in \(image.lastPathComponent). Read: \(text)")
    exit(1)
  }
}
print("Verified \(image.lastPathComponent): \(text)")
