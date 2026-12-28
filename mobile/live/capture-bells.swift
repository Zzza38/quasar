// Extract the original Lock Screen frames after recording. A single simctl
// screenshot on a loaded runner can take longer than a whole test class.
import AVFoundation
import CoreVideo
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

// At these two bells the card changes color. A static screenshot misses a
// half-revealed card, so check the original frames on both sides of the bell.
guard let track = try await asset.loadTracks(withMediaType: .video).first else { exit(1) }
for bell in [first, first + 2 * phase] {
  let reader = try AVAssetReader(asset: asset)
  let output = AVAssetReaderTrackOutput(track: track, outputSettings: [
    kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA,
  ])
  output.alwaysCopiesSampleData = false
  reader.add(output)
  let window = min(5, phase / 3, first / 2)
  reader.timeRange = CMTimeRange(start: CMTime(seconds: bell - window, preferredTimescale: 600),
                                 duration: CMTime(seconds: 2 * window, preferredTimescale: 600))
  guard reader.startReading() else { exit(1) }
  var edges = [BellEdges]()
  while let sample = output.copyNextSampleBuffer() {
    guard let image = CMSampleBufferGetImageBuffer(sample),
          CVPixelBufferLockBaseAddress(image, .readOnly) == kCVReturnSuccess else { exit(1) }
    defer { CVPixelBufferUnlockBaseAddress(image, .readOnly) }
    guard let base = CVPixelBufferGetBaseAddress(image) else { exit(1) }
    edges.append(BellEdges(time: CMSampleBufferGetPresentationTimeStamp(sample).seconds,
                           bytes: base.assumingMemoryBound(to: UInt8.self),
                           width: CVPixelBufferGetWidth(image), height: CVPixelBufferGetHeight(image),
                           rowBytes: CVPixelBufferGetBytesPerRow(image)))
  }
  guard reader.status == .completed, let before = edges.first, let after = edges.last,
        before.time < bell, after.time > bell else {
    print("Could not read both sides of bell at \(bell)s.")
    exit(1)
  }
  let rows = before.changedRows(to: after)
  guard rows.count >= 6 else {
    print("Could not identify a change in class color around \(bell)s.")
    exit(1)
  }
  let mixed = edges.filter { $0.isSplit(from: before, to: after, at: rows) }
  if let frame = mixed.first {
    print("::error::Two class colors across the same row in \(mixed.count) frames starting at \(frame.time)s.")
    exit(1)
  }
  print("Checked \(edges.count) frames for a split card around \(bell)s.")
}

struct BellEdges {
  struct Pixel {
    let b, g, r: Int
    func distance(_ other: Pixel) -> Int {
      abs(b - other.b) + abs(g - other.g) + abs(r - other.r)
    }
  }

  let time: Double
  let rows: [(Pixel, Pixel)]

  init(time: Double, bytes: UnsafePointer<UInt8>, width: Int, height: Int, rowBytes: Int) {
    self.time = time
    // Sample the label and timer columns. The card can move vertically
    // depending on the other notifications on the Lock Screen.
    rows = stride(from: height * 2 / 5, to: height * 9 / 10, by: 6).map { y in
      func pixel(_ x: Int) -> Pixel {
        let offset = y * rowBytes + x * 4
        return Pixel(b: Int(bytes[offset]), g: Int(bytes[offset + 1]), r: Int(bytes[offset + 2]))
      }
      return (pixel(width / 8), pixel(width * 7 / 8))
    }
  }

  func changedRows(to after: Self) -> [Int] {
    // Compare only rows with a uniform background at each end of the
    // window. Ignore text, moving digits and the two-tone footer boundary.
    guard rows.count == after.rows.count else { return [] }
    return rows.indices.filter { i in
      let (a, b) = rows[i], (c, d) = after.rows[i]
      return a.distance(b) < 24 && c.distance(d) < 24 && a.distance(c) > 80
    }
  }

  func isSplit(from before: Self, to after: Self, at indices: [Int]) -> Bool {
    guard rows.count == before.rows.count else { return true }
    var mixed = 0
    for i in indices {
      let (oldLeft, oldRight) = before.rows[i], (newLeft, newRight) = after.rows[i]
      let (left, right) = rows[i]
      if (left.distance(newLeft) < 24 && right.distance(oldRight) < 24) ||
         (left.distance(oldLeft) < 24 && right.distance(newRight) < 24) { mixed += 1 }
    }
    return mixed >= 6
  }
}
