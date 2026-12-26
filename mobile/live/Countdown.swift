import SwiftUI

extension BellPeriod {
  var tint: Color {
    let rgb = Int(color.dropFirst(), radix: 16) ?? 0x26365b
    return Color(red: Double(rgb >> 16) / 255, green: Double(rgb >> 8 & 255) / 255,
                 blue: Double(rgb & 255) / 255)
  }
}

struct Countdown: View {
  let state: BellState

  var body: some View {
    Text(timerInterval: state.interval, countsDown: true)
      .monospacedDigit().multilineTextAlignment(.trailing).lineLimit(1)
  }
}
