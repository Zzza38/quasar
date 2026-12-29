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
guard let track = try await asset.loadTracks(withMediaType: .video).first else { exit(1) }

// The simulator's video timestamps and the host clock have differed by
// over 13 seconds. Use the time of the interrupt only as an estimate.
let estimate = duration.seconds - elapsed
guard estimate > 0, estimate + 3 * phase < duration.seconds else {
  print("Recording missed a bell. Duration \(duration.seconds)s, estimated first bell \(estimate)s.")
  exit(1)
}

enum RecordingError: Error {
  case unreadableFrame(Double)
  case incomplete(AVAssetReader.Status, Error?)
  case missingBell(Double)
}

@MainActor
func decode(from start: Double, to end: Double?, across bell: Double, sequential: Bool) throws -> [BellEdges] {
  let reader = try AVAssetReader(asset: asset)
  let output = AVAssetReaderTrackOutput(track: track, outputSettings: [
    kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA,
  ])
  output.alwaysCopiesSampleData = false
  reader.add(output)
  if !sequential {
    // Let AVFoundation read through EOF. Rounding the movie's duration
    // and the seek time separately can put the end outside the track.
    let length = end.map { CMTime(seconds: $0 - start, preferredTimescale: 600) } ?? .positiveInfinity
    reader.timeRange = CMTimeRange(start: CMTime(seconds: start, preferredTimescale: 600), duration: length)
  }
  guard reader.startReading() else { throw RecordingError.incomplete(reader.status, reader.error) }
  var edges = [BellEdges]()
  while let sample = output.copyNextSampleBuffer() {
    let time = CMSampleBufferGetPresentationTimeStamp(sample).seconds
    guard time >= start && time < (end ?? .infinity) else { continue }
    guard let image = CMSampleBufferGetImageBuffer(sample),
          CVPixelBufferLockBaseAddress(image, .readOnly) == kCVReturnSuccess else {
      throw RecordingError.unreadableFrame(time)
    }
    defer { CVPixelBufferUnlockBaseAddress(image, .readOnly) }
    guard let base = CVPixelBufferGetBaseAddress(image) else { throw RecordingError.unreadableFrame(time) }
    edges.append(BellEdges(time: time, bytes: base.assumingMemoryBound(to: UInt8.self),
                           width: CVPixelBufferGetWidth(image), height: CVPixelBufferGetHeight(image),
                           rowBytes: CVPixelBufferGetBytesPerRow(image)))
  }
  print("Read \(edges.count) frames from \(edges.first?.time ?? -1)s to \(edges.last?.time ?? -1)s.")
  guard reader.status == .completed else { throw RecordingError.incomplete(reader.status, reader.error) }
  guard let before = edges.first, let after = edges.last, before.time < bell, after.time > bell else {
    throw RecordingError.missingBell(bell)
  }
  return edges
}

@MainActor
func samples(from start: Double, to end: Double? = nil, across bell: Double) -> [BellEdges] {
  do {
    return try decode(from: start, to: end, across: bell, sequential: false)
  } catch {
    print("Seek at \(start)s failed: \(error). Retrying from frame zero.")
  }
  do {
    return try decode(from: start, to: end, across: bell, sequential: true)
  } catch {
    print("::error::Sequential read for the bell at \(bell)s failed: \(error)")
    return []
  }
}

var verified = true
var firstChange: Double?
var lunchChange: Double?
for offset in [0.0, 2 * phase] {
  // Find each change independently. A late first paint must not shift
  // the Lunch window or hide flicker at the end of the day.
  let bell = estimate + offset
  let radius = phase / 2
  let edges = samples(from: max(0, bell - radius), to: bell + radius, across: bell)
  // The visible countdown changes every second. Multiple seconds of
  // missing video cannot establish a clean transition, even on a retry.
  if let (a, b) = zip(edges, edges.dropFirst()).first(where: { $0.1.time - $0.0.time >= 1.5 }) {
    print("::error::Recording gap from \(a.time)s to \(b.time)s during the countdown.")
    verified = false
  }
  guard let change = BellEdges.transition(in: edges, around: bell) else {
    print("::error::Could not identify a change in class color around \(bell)s.")
    verified = false
    continue
  }
  print("Checked \(edges.count) frames. Expected bell at \(bell)s, observed at \(change.time)s.")
  // A translucent stack can still switch on time, but its background
  // mixes several class colors even when Vision misses the faint text.
  let outgoing = offset == 0 ? BellEdges.algebra : BellEdges.english
  let incoming = offset == 0 ? BellEdges.english : BellEdges.lunch
  if edges.first?.shows(outgoing, tolerance: 24) != true || edges.last?.shows(incoming, tolerance: 24) != true {
    print("::error::Unexpected class background around \(change.time)s. Check for overlapping cards.")
    verified = false
  } else if offset == 0 {
    firstChange = change.time
  } else {
    lunchChange = change.time
  }
  if let frame = change.mixed.first {
    print("::error::Two class colors across the same row in \(change.mixed.count) frames starting at \(frame.time)s.")
    verified = false
  }
}

// A recorder startup delay shifts both timestamps equally. A frozen
// card shortens or lengthens the interval between them.
if let firstChange, let lunchChange {
  let spacing = lunchChange - firstChange
  if abs(spacing - 2 * phase) > 2.5 {
    print(String(format: "::error::Class changes were %.3fs apart, expected %.3fs. Check for a stalled countdown.",
                 spacing, 2 * phase))
    verified = false
  }
}
// Keep diagnostic stills aligned to any transition we did recover.
let first = firstChange ?? lunchChange.map { $0 - 2 * phase } ?? estimate
let lunch = lunchChange ?? first + 2 * phase
let english = lunch - phase
let last = lunch + phase
guard last < duration.seconds else {
  print("Recording ended before the final bell at \(last)s.")
  exit(1)
}
// The stale presentation can arrive several seconds after the bell, well
// before or after the still used to verify tomorrow's schedule.
let ending = samples(from: max(0, last - 5), across: last)
if ending.isEmpty {
  print("::error::No frames after the final bell at \(last)s.")
  verified = false
}
let flashes = BellEdges.interruptions(in: ending)
let expired = BellEdges.expiredClasses(in: ending, after: last, until: duration.seconds)
print("Checked \(ending.count) frames around and after the final bell for flicker.")
if let preview = ending.first(where: \.showsNextDay) {
  print(String(format: "Expected final bell at %.3fs. First next-day frame at %.3fs (%+.3fs).",
               last, preview.time, preview.time - last))
}
if let frame = flashes.first {
  print("::error::Next-day card flashed in \(flashes.count) frames starting at \(frame.time)s.")
  verified = false
}
if let frame = expired.first {
  // A single sample may have stayed on screen across the cutoff.
  let replaced = ending.first { $0.time > frame.time }?.time ?? duration.seconds
  print(String(format: "First expired frame was on screen from %.3fs to %.3fs (%.3fs).",
               frame.time, replaced, replaced - frame.time))
  print("::error::Expired class visible in \(expired.count) frames starting at \(frame.time)s.")
  verified = false
}
let generator = AVAssetImageGenerator(asset: asset)
generator.appliesPreferredTrackTransform = true
let frames = [
  ("current", max(0, first - phase / 2)),
  ("passing", (first + english) / 2),
  // A timer can be stuck at the full class length until the midpoint.
  // Check the first quarter as well as the usual midpoint images.
  ("next-early", english + phase / 4),
  ("next", english + phase / 2),
  ("adjacent-early", lunch + phase / 4),
  ("adjacent", lunch + phase / 2),
  ("finished", (last + duration.seconds) / 2),
]
for (name, seconds) in frames {
  // After the last countdown stops, static frames can be seconds apart.
  let tolerance = name == "finished" ? min(4, (duration.seconds - last) / 3) : 1
  generator.requestedTimeToleranceBefore = CMTime(seconds: tolerance, preferredTimescale: 600)
  generator.requestedTimeToleranceAfter = generator.requestedTimeToleranceBefore
  do {
    let frame = try await generator.image(at: CMTime(seconds: seconds, preferredTimescale: 600))
    let url = movie.deletingLastPathComponent().appendingPathComponent("bell-\(name).png")
    guard let file = CGImageDestinationCreateWithURL(url as CFURL, UTType.png.identifier as CFString, 1, nil)
      else { throw CocoaError(.fileWriteUnknown) }
    CGImageDestinationAddImage(file, frame.image, nil)
    guard CGImageDestinationFinalize(file) else { throw CocoaError(.fileWriteUnknown) }
    print("Captured \(name) at \(frame.actualTime.seconds)s of \(duration.seconds)s. First bell at \(first)s.")
  } catch {
    print("::error::Could not capture \(name) at \(seconds)s: \(error)")
    verified = false
  }
}
// Preserve the screenshots for diagnosis even if a transition failed.
if !verified { exit(1) }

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

  static func transition(in frames: [Self], around bell: Double) -> (time: Double, mixed: [Self])? {
    guard let before = frames.first, let after = frames.last,
          before.time < bell, after.time > bell,
          frames.allSatisfy({ $0.rows.count == before.rows.count }) else { return nil }
    let indices = before.changedRows(to: after)
    guard indices.count >= 6 else { return nil }
    // A moving digit can change a few pixels. Wait for both columns of
    // most of the background to match the incoming class.
    guard let incoming = frames.first(where: { frame in
      let matches = indices.filter { i in
        let (left, right) = frame.rows[i]
        let (newLeft, newRight) = after.rows[i]
        return left.distance(newLeft) < 24 && right.distance(newRight) < 24
      }
      return matches.count * 2 > indices.count
    }) else { return nil }
    let mixed = frames.filter { $0.isSplit(from: before, to: after, at: indices) }
    return (incoming.time, mixed)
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

  // Count the background on both sides regardless of vertical position.
  // Fading through old classes tints both sides at once, so the split
  // check alone can't catch that flash.
  func shows(_ background: Pixel, tolerance: Int) -> Bool {
    var matches = 0
    for (left, right) in rows where left.distance(background) < tolerance && right.distance(background) < tolerance {
      matches += 1
      if matches >= 20 { return true }
    }
    return false
  }

  var showsNextDay: Bool { shows(Pixel(b: 31, g: 23, r: 20), tolerance: 18) }

  static let algebra = Pixel(b: 172, g: 121, r: 17)
  static let english = Pixel(b: 229, g: 70, r: 79)
  static let lunch = Pixel(b: 83, g: 115, r: 19)

  static func interruptions(in frames: [Self]) -> [Self] {
    // A temporary loss of the background can be a fade through old cards.
    guard let first = frames.firstIndex(where: \.showsNextDay),
          let last = frames.lastIndex(where: \.showsNextDay) else { return [] }
    return frames[first...last].filter { !$0.showsNextDay }
  }

  static func expiredClasses(in frames: [Self], after bell: Double, until end: Double) -> [Self] {
    // A stale snapshot can also bring back the first class permanently.
    // Allow for clock drift only until tomorrow is visible. A dismissed
    // card has none of the three class colors from check-lock.sh.
    let cutoff = min(bell + 5, frames.first(where: \.showsNextDay)?.time ?? .infinity)
    guard end > cutoff else { return [] }
    // Static screens can go seconds between samples. Include the frame
    // still on screen at the cutoff, even if it started before then.
    let start = frames.lastIndex { $0.time <= cutoff } ?? frames.startIndex
    let colors = [algebra, english, lunch]
    return frames[start...].filter { frame in
      colors.contains { frame.shows($0, tolerance: 24) }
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
