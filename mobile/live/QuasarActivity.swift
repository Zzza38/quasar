import ActivityKit
import SwiftUI
import WidgetKit

private typealias Period = PeriodAttributes.ContentState

private struct Countdown: View {
  let period: Period

  var body: some View {
    Text(timerInterval: period.interval, countsDown: true)
      .monospacedDigit().multilineTextAlignment(.trailing).lineLimit(1)
  }
}

private struct LockCard: View {
  let period: Period
  let stale: Bool

  var tint: Color {
    let rgb = Int(period.color.dropFirst(), radix: 16) ?? 0x26365b
    return Color(red: Double(rgb >> 16) / 255, green: Double(rgb >> 8 & 255) / 255,
                 blue: Double(rgb & 255) / 255)
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      HStack {
        Label("QUASAR", systemImage: "sparkle.magnifyingglass")
        Spacer()
        Text(stale ? "OPEN TO REFRESH" : period.active ? "ENDS IN" : "STARTS IN")
      }.font(.caption2.bold()).tracking(1)
      if stale {
        Text(period.active ? "Period ended" : "Class started").font(.headline)
      } else {
        HStack {
          VStack(alignment: .leading, spacing: 1) {
            Text(period.title).font(.title3.bold())
            if !period.room.isEmpty { Text(period.room).font(.subheadline) }
          }
          Spacer(minLength: 4)
          Countdown(period: period).font(.title.bold()).frame(width: 115)
        }
        if period.active {
          ProgressView(timerInterval: period.interval, countsDown: false)
            .labelsHidden().tint(.white)
        }
      }
      if !period.next.isEmpty {
        Divider().overlay(.white.opacity(0.25))
        HStack {
          Text(period.active ? "NEXT" : "THEN").font(.caption2.bold()).tracking(1)
          Text(period.next).font(.subheadline.weight(.semibold))
        }
      }
    }.lineLimit(1).minimumScaleFactor(0.75).foregroundStyle(.white).padding(16)
      .activityBackgroundTint(tint).activitySystemActionForegroundColor(.white)
  }
}

@main
struct QuasarActivity: Widget {
  var body: some WidgetConfiguration {
    ActivityConfiguration(for: PeriodAttributes.self) { context in
      LockCard(period: context.state, stale: context.isStale)
    } dynamicIsland: { context in
      DynamicIsland {
        DynamicIslandExpandedRegion(.leading) {
          Text(context.isStale ? "Quasar" : context.state.title).bold().lineLimit(1)
        }
        DynamicIslandExpandedRegion(.trailing) {
          if !context.isStale { Countdown(period: context.state).frame(width: 86) }
        }
        DynamicIslandExpandedRegion(.bottom) {
          Text(context.isStale ? "Open Quasar to refresh" : context.state.next).lineLimit(1)
        }
      } compactLeading: {
        Image(systemName: "sparkle")
      } compactTrailing: {
        if !context.isStale { Countdown(period: context.state).frame(width: 54).minimumScaleFactor(0.65) }
      } minimal: {
        Image(systemName: "sparkle")
      }
    }
  }
}
