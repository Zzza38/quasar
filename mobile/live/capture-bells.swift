// Extract the original Lock Screen frames after recording. A single simctl
// screenshot on a loaded runner can take longer than a whole test class.
import AVFoundation
import Foundation
import ImageIO
import UniformTypeIdentifiers

guard CommandLine.arguments.count == 4,
      let elapsed = Double(CommandLine.arguments[2]),
      let phase = Double(CommandLine.arguments[3]), phase > 0 else { exit(2) }
let movie = URL(fileURLWithPath: CommandLine.arguments[1])
let asset = AVURLAsset(url: movie)
let duration = try await asset.load(.duration)
// simctl can take several seconds to start encoding. Count back from the
// interrupt sent by the test instead of assuming when frame zero landed.
let first = duration.seconds - elapsed
let last = first + 3 * phase
guard first > 0, last < duration.seconds else {
  print("Recording missed a bell. Duration \(duration.seconds)s, first \(first)s, last \(last)s.")
  exit(1)
}
let generator = AVAssetImageGenerator(asset: asset)
generator.appliesPreferredTrackTransform = true
generator.requestedTimeToleranceBefore = CMTime(seconds: 1, preferredTimescale: 600)
generator.requestedTimeToleranceAfter = generator.requestedTimeToleranceBefore
let frames = [
  ("current", max(0, first - phase / 2)),
  ("passing", first + phase / 2),
  // A timer can be stuck at the full class length until the midpoint.
  // Check the first quarter as well as the usual midpoint images.
  ("next-early", first + 1.25 * phase),
  ("next", first + 1.5 * phase),
  ("adjacent-early", first + 2.25 * phase),
  ("adjacent", first + 2.5 * phase),
  ("finished", (last + duration.seconds) / 2),
]
for (name, seconds) in frames {
  let frame = try await generator.image(at: CMTime(seconds: seconds, preferredTimescale: 600))
  let url = movie.deletingLastPathComponent().appendingPathComponent("bell-\(name).png")
  guard let file = CGImageDestinationCreateWithURL(url as CFURL, UTType.png.identifier as CFString, 1, nil)
    else { exit(1) }
  CGImageDestinationAddImage(file, frame.image, nil)
  guard CGImageDestinationFinalize(file) else { exit(1) }
  print("Captured \(name) at \(frame.actualTime.seconds)s of \(duration.seconds)s. First bell at \(first)s.")
}
