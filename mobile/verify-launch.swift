// Check the actual simulator pixels. A process ID alone also passes for a blank window.
import CoreGraphics
import CryptoKit
import Foundation
import ImageIO
import Vision

guard CommandLine.arguments.count >= 3 else { exit(2) }
let image = URL(fileURLWithPath: CommandLine.arguments[1])
let locating = CommandLine.arguments[2] == "--point"
guard !locating || CommandLine.arguments.count >= 4 else { exit(2) }
struct Line: Codable {
  let string: String
  let boundingBox: CGRect
}

// One Vision pass on a loaded Mac can take over a minute. The clock,
// countdown and tap coordinates must all describe the same screenshot.
// simctl reuses filenames, so key the runner's cache by the actual pixels.
func recognize(_ data: Data) throws -> [Line] {
  let cache = ProcessInfo.processInfo.environment["RUNNER_TEMP"].map { directory in
    let digest = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    return URL(fileURLWithPath: directory).appendingPathComponent("vision-\(digest).json")
  }
  if let cache, let saved = try? Data(contentsOf: cache),
     let lines = try? JSONDecoder().decode([Line].self, from: saved) { return lines }

  let request = VNRecognizeTextRequest()
  request.recognitionLevel = .accurate
  request.recognitionLanguages = ["en-US"]
  try VNImageRequestHandler(data: data, options: [:]).perform([request])
  let lines = (request.results ?? []).compactMap { observation in
    observation.topCandidates(1).first.map { Line(string: $0.string, boundingBox: observation.boundingBox) }
  }
  if let cache { try? JSONEncoder().encode(lines).write(to: cache, options: .atomic) }
  return lines
}

func normalized(_ value: String) -> String { value.lowercased().filter { $0.isLetter || $0.isNumber } }

func screenshot() -> CGImage? {
  guard let source = CGImageSourceCreateWithURL(image as CFURL, nil),
        let pixels = CGImageSourceCreateImageAtIndex(source, 0, nil),
        pixels.height > pixels.width else { return nil }
  return pixels
}

// On the simulator's default wallpaper, Always On hides the white Wi-Fi
// and battery icons even when SpringBoard hasn't drawn the activity yet.
// Only use this hint after recognizing the large Lock Screen clock.
func statusIconsVisible() -> Bool? {
  guard let pixels = screenshot() else { return nil }
  let area = CGRect(x: pixels.width * 7 / 10, y: 0, width: pixels.width / 4, height: pixels.height / 16)
  guard let strip = pixels.cropping(to: area) else { return nil }
  var samples = [UInt8](repeating: 0, count: strip.width * strip.height)
  return samples.withUnsafeMutableBytes { buffer in
    guard let gray = CGContext(data: buffer.baseAddress, width: strip.width, height: strip.height,
                               bitsPerComponent: 8, bytesPerRow: strip.width, space: CGColorSpaceCreateDeviceGray(),
                               bitmapInfo: CGImageAlphaInfo.none.rawValue) else { return nil }
    gray.draw(strip, in: CGRect(x: 0, y: 0, width: strip.width, height: strip.height))
    // The icons cover about 4% of this strip. A few bright pixels alone
    // can't establish that a missing card was actually dismissed.
    let bright = buffer.filter { $0 >= 180 }.count
    if bright == 0 { return false }
    return bright * 100 >= buffer.count ? true : nil
  }
}

let observations = try recognize(Data(contentsOf: image))
if locating {
  // Vision reports normalized rectangles with a bottom-left origin. AXe
  // takes points measured from the top left. All supported portrait iPhone
  // simulators with fewer than 1000 pixels across have a 2x display.
  let targets = CommandLine.arguments.dropFirst(3).map(normalized)
  let matches = observations.filter { observation in
    let label = normalized(observation.string)
    // Require one match across all alternatives. "Don't Allow" must never
    // match either "Allow" or "Always Allow".
    return targets.contains { target in
      label == target || (target == "continuewithemail" && label.hasSuffix(target))
    }
  }
  guard matches.count == 1, let pixels = screenshot() else { exit(1) }
  let bounds = matches[0].boundingBox
  let scale: CGFloat = pixels.width < 1000 ? 2 : 3
  print(Int(bounds.midX * CGFloat(pixels.width) / scale), Int((1 - bounds.midY) * CGFloat(pixels.height) / scale))
  exit(0)
}
let text = observations.map(\.string).joined(separator: " ")
let screen = normalized(text)
for term in CommandLine.arguments.dropFirst(2) {
  if term == "--lock-clock" || term == "--dimmed-lock" || term == "--awake-lock" {
    let clock = observations.contains { line in
      // A status-bar time on an unlocked phone isn't proof of dismissal.
      let box = line.boundingBox
      guard (0.65...0.94).contains(box.midY), box.height > 0.045 else { return false }
      return line.string.range(of: #"[0-9]{1,2}:[0-5][0-9]"#, options: .regularExpression) != nil
    }
    guard clock else { print("No Lock Screen clock found in \(image.lastPathComponent)."); exit(1) }
    if term != "--lock-clock" && statusIconsVisible() != (term == "--awake-lock") {
      print("Could not verify \(term) in \(image.lastPathComponent).")
      exit(1)
    }
    continue
  }
  let firstHalf = "--first-half="
  if term == "--one-countdown" || term == "--dimmed-countdown" || term.hasPrefix(firstHalf) {
    // Ignore the Lock Screen clock and school-local start times with AM/PM.
    let right = observations.filter { $0.boundingBox.midY < 0.65 && $0.boundingBox.maxX > 0.65 }
      .sorted { $0.boundingBox.midY > $1.boundingBox.midY }
      .map(\.string).joined(separator: " ")
    let value = right.lowercased().filter { !$0.isWhitespace && $0 != "." }
    if term == "--dimmed-countdown" {
      // In Always On the simulator can show "4:--" instead of seconds.
      guard value.range(of: #"[0-9]+:[\p{Pd}\u2212]+"#, options: .regularExpression) != nil else { exit(1) }
      continue
    }
    let times = try NSRegularExpression(pattern: #"[0-9]+:[0-5][0-9](?![ap]m)"#)
    let matches = times.matches(in: value, range: NSRange(value.startIndex..., in: value))
    guard matches.count == 1, let range = Range(matches[0].range, in: value) else {
      print("Expected one countdown in \(image.lastPathComponent). Read: \(text)")
      exit(1)
    }
    if term.hasPrefix(firstHalf) {
      let parts = value[range].split(separator: ":")
      guard let duration = Int(term.dropFirst(firstHalf.count)),
            let minutes = Int(parts[0]), minutes < 60, let seconds = Int(parts[1]) else { exit(2) }
      let remaining = minutes * 60 + seconds
      guard remaining > duration / 2, remaining < duration else {
        print("Expected the countdown to have started in the first half of \(image.lastPathComponent). Read: \(text)")
        exit(1)
      }
    }
    continue
  }
  if term == "--no-footer" {
    // Don't match text like "the new" in an unrelated notification.
    guard !observations.contains(where: { line in
      guard line.boundingBox.minX < 0.28 else { return false }
      return line.string.uppercased().range(of: #"^\s*(NEXT|THEN)\b"#, options: .regularExpression) != nil
    }) else { print("Found a footer after the last class in \(image.lastPathComponent)."); exit(1) }
    continue
  }
  let excluded = term.hasPrefix("!")
  guard screen.contains(normalized(term)) != excluded else {
    print("Expected \(term) in \(image.lastPathComponent). Read: \(text)")
    exit(1)
  }
}
print("Verified \(image.lastPathComponent): \(text)")
