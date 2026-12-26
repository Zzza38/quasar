import ActivityKit
import SwiftUI
import WidgetKit

// System date text continues to change even when iOS defers the stale view.
// After the bell it can still tell the student how far away the next start is.
private struct NextBell: View {
  let period: BellPeriod

  var body: some View {
    if #available(iOS 18.0, *) {
      Text(.currentDate, format: .reference(to: period.startDate, allowedFields: [.hour, .minute, .second], maxFieldCount: 1))
        .font(.caption.weight(.semibold)).monospacedDigit().lineLimit(1)
        .multilineTextAlignment(.trailing).frame(width: 102, alignment: .trailing)
    } else {
      Text(period.startsAt).font(.caption.bold())
    }
  }
}

private struct LockCard: View {
  let state: BellState
  let stale: Bool

  var body: some View {
    let lesson = stale ? state.handoff : state.period
    VStack(alignment: .leading, spacing: 7) {
      HStack {
        Label(state.sample ? "SAMPLE DAY" : "QUASAR", systemImage: "sparkle.magnifyingglass")
        Spacer()
        Text(stale ? "SCHEDULED" : state.active ? "ENDS IN" : "STARTS IN")
      }.font(.caption2.bold()).tracking(1)
      if let lesson {
        HStack(spacing: 8) {
          if #available(iOS 17.0, *) {
            Button(intent: RefreshPeriod()) {
              Label("Refresh class countdown", systemImage: "arrow.clockwise")
                .labelStyle(.iconOnly).font(.headline).frame(width: 32, height: 32)
            }.buttonStyle(.bordered).buttonBorderShape(.circle).tint(.white)
          }
          VStack(alignment: .leading, spacing: 1) {
            Text(lesson.title).font(.title3.bold())
            if !lesson.room.isEmpty { Text(lesson.room).font(.subheadline) }
          }
          Spacer(minLength: 4)
          if stale {
            NextBell(period: lesson)
          } else {
            Countdown(state: state).font(.title.bold()).frame(width: 115)
          }
        }
        if stale {
          Text(lesson.range).font(.subheadline.weight(.semibold))
        } else {
          if state.active {
            ProgressView(timerInterval: state.interval, countsDown: false)
              .labelsHidden().tint(.white)
          }
          if let next = state.next {
            Divider().overlay(.white.opacity(0.25))
            HStack {
              Text(state.active ? "NEXT" : "THEN").font(.caption2.bold()).tracking(1)
              Text([next.title, next.room].filter { !$0.isEmpty }.joined(separator: " · "))
                .font(.subheadline.weight(.semibold))
              Spacer(minLength: 2)
              NextBell(period: next)
            }
          }
        }
      } else {
        Text("School's out").font(.title3.bold())
      }
    }.lineLimit(1).minimumScaleFactor(0.75).foregroundStyle(.white).padding(16)
      .activityBackgroundTint(lesson?.tint ?? Color(red: 0.08, green: 0.09, blue: 0.12))
      .activitySystemActionForegroundColor(.white)
  }
}

@available(iOS 18.0, *)
private struct ActivityCard: View {
  @Environment(\.activityFamily) private var family
  let state: BellState
  let stale: Bool

  var body: some View {
    if family == .small {
      // The Watch Smart Stack has room for two rows.
      if let lesson = stale ? state.handoff : state.period {
        VStack(alignment: .leading, spacing: 2) {
          HStack {
            Circle().fill(lesson.tint).frame(width: 8, height: 8)
            Text(lesson.title).font(.headline)
            Spacer(minLength: 1)
            Text(lesson.room).font(.caption2)
          }
          if stale {
            Text(lesson.range).font(.caption)
          } else {
            HStack {
              Text(state.active ? "Ends in" : "Starts in")
              Countdown(state: state).bold()
            }.font(.caption)
          }
        }.lineLimit(1).minimumScaleFactor(0.7)
      } else {
        Text("School's out")
      }
    } else {
      LockCard(state: state, stale: stale)
    }
  }
}

@available(iOS 18.0, *)
struct WatchEnabledActivity: Widget {
  var body: some WidgetConfiguration {
    QuasarActivity().body.supplementalActivityFamilies([.small])
  }
}

struct QuasarActivity: Widget {
  var body: some WidgetConfiguration {
    ActivityConfiguration(for: PeriodAttributes.self) { context in
      if #available(iOS 18.0, *) {
        ActivityCard(state: context.state, stale: context.isStale)
      } else {
        LockCard(state: context.state, stale: context.isStale)
      }
    } dynamicIsland: { context in
      let lesson = context.isStale ? context.state.handoff : context.state.period
      return DynamicIsland {
        DynamicIslandExpandedRegion(.leading) {
          Text(lesson?.title ?? "School's out").bold().lineLimit(1)
        }
        DynamicIslandExpandedRegion(.trailing) {
          if context.isStale {
            Text(lesson?.room ?? "").lineLimit(1)
          } else {
            Countdown(state: context.state).frame(width: 86)
          }
        }
        DynamicIslandExpandedRegion(.bottom) {
          Text(context.isStale ? lesson?.range ?? "" : context.state.next?.summary ?? "").lineLimit(1)
        }
      } compactLeading: {
        Image(systemName: "sparkle")
      } compactTrailing: {
        if !context.isStale { Countdown(state: context.state).frame(width: 54).minimumScaleFactor(0.65) }
      } minimal: {
        Image(systemName: "sparkle")
      }
    }
  }
}
