import SwiftUI

extension BellPeriod {
  fileprivate var rgb: Int { Int(color.dropFirst(), radix: 16) ?? 0x26365b }

  var tint: Color {
    let rgb = self.rgb
    return Color(red: Double(rgb >> 16) / 255, green: Double(rgb >> 8 & 255) / 255,
                 blue: Double(rgb & 255) / 255)
  }
}

extension BellState {
  var footerTint: Color {
    let top = period.rgb
    let channels = [16, 8, 0]
    if let next, channels.contains(where: { abs((top >> $0 & 255) - (next.rgb >> $0 & 255)) >= 32 }) {
      return next.tint
    }
    // Keep consecutive classes with similar colors visually distinct.
    let dark = channels.allSatisfy { (top >> $0 & 255) < 80 }
    return dark ? Color.white.opacity(0.16) : Color.black.opacity(0.26)
  }
}

struct Countdown: View {
  let state: BellState

  var body: some View {
    Text(timerInterval: state.countdownInterval, countsDown: true)
      .monospacedDigit().multilineTextAlignment(.trailing).lineLimit(1)
  }
}
