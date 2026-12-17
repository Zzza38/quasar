// Check the actual simulator pixels. A process ID alone also passes for a blank window.
import Foundation
import Vision

let image = URL(fileURLWithPath: CommandLine.arguments[1])
let request = VNRecognizeTextRequest()
request.recognitionLevel = .accurate
request.recognitionLanguages = ["en-US"]
try VNImageRequestHandler(url: image, options: [:]).perform([request])
let text = (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }.joined(separator: " ")
guard text.localizedCaseInsensitiveContains("Algebra") && text.localizedCaseInsensitiveContains("English") else {
  print("Expected the current and following classes on Today. Read: \(text)")
  exit(1)
}
print("Today rendered both sample classes.")
