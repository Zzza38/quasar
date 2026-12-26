import SwiftUI
import WidgetKit

@main
enum QuasarWidgets {
  @MainActor static func main() {
    if #available(iOS 18.0, *) {
      WatchWidgets.main()
    } else {
      PhoneWidgets.main()
    }
  }
}

@available(iOS 18.0, *)
private struct WatchWidgets: WidgetBundle {
  var body: some Widget {
    WatchEnabledActivity()
    ScheduleWidget()
  }
}

private struct PhoneWidgets: WidgetBundle {
  var body: some Widget {
    QuasarActivity()
    ScheduleWidget()
  }
}

private struct ScheduleEntry: TimelineEntry {
  let date: Date
  let state: BellState?
  var hasGroup = true
  var upcomingLabel: String?
}

private struct ScheduleProvider: TimelineProvider {
  func placeholder(in context: Context) -> ScheduleEntry {
    let now = Date()
    let period = BellPeriod(title: "Algebra", room: "Room 101", color: "#1179ac",
                            start: now.timeIntervalSince1970 - 1380, end: now.timeIntervalSince1970 + 2220,
                            startsAt: "8:00 AM", endsAt: "9:00 AM")
    let next = BellPeriod(title: "English", room: "Room 204", color: "#4f46e5",
                          start: period.end + 600, end: period.end + 4200,
                          startsAt: "9:10 AM", endsAt: "10:10 AM")
    return ScheduleEntry(date: now, state: BellState(period: period, next: next, active: true, sample: true))
  }

  func getSnapshot(in context: Context, completion: @escaping (ScheduleEntry) -> Void) {
    if context.isPreview { return completion(placeholder(in: context)) }
    let now = Date()
    let shared = ScheduleStore.shared
    let schedule = shared.flatMap(ScheduleStore.read)
    completion(ScheduleEntry(date: now, state: schedule?.state(at: now),
                             hasGroup: shared != nil, upcomingLabel: schedule?.displayDate(at: now)))
  }

  func getTimeline(in context: Context, completion: @escaping (Timeline<ScheduleEntry>) -> Void) {
    let now = Date()
    let shared = ScheduleStore.shared
    let schedule = shared.flatMap(ScheduleStore.read)
    let dates = [now] + (schedule?.changes(after: now) ?? [])
    let entries = dates.map { date in
      ScheduleEntry(date: date, state: schedule?.state(at: date), hasGroup: shared != nil,
                    upcomingLabel: schedule?.displayDate(at: date))
    }
    // Quasar explicitly reloads the widget when the user syncs, jumps or signs out.
    completion(Timeline(entries: entries, policy: .never))
  }
}

private struct ScheduleView: View {
  @Environment(\.widgetFamily) private var family
  let entry: ScheduleEntry

  private var background: some View {
    LinearGradient(colors: [entry.state?.period.tint ?? Color(red: 0.08, green: 0.09, blue: 0.12),
                            Color(red: 0.04, green: 0.05, blue: 0.09)],
                   startPoint: .topLeading, endPoint: .bottomTrailing)
  }

  private var content: some View {
    VStack(alignment: .leading, spacing: 4) {
      if let state = entry.state {
        if family == .accessoryRectangular {
          Text(state.period.title).font(.headline)
          if let label = entry.upcomingLabel {
            Text(label + " · " + state.period.startsAt).font(.caption)
          } else {
            HStack {
              Text(state.period.room.isEmpty ? (state.active ? "Ends in" : "Starts in") : state.period.room)
              Countdown(state: state)
            }.font(.caption)
          }
        } else {
          HStack {
            Text(state.sample ? "SAMPLE" : state.active ? "RIGHT NOW" : "UP NEXT").tracking(1)
            Spacer(minLength: 2)
            Image(systemName: "sparkle.magnifyingglass")
          }.font(.caption2.bold())
          Text(state.period.title).font(.title2.bold())
          if !state.period.room.isEmpty { Text(state.period.room).font(.subheadline) }
          Spacer(minLength: 1)
          if let label = entry.upcomingLabel {
            Text(label).font(.caption)
            Text(state.period.startsAt).font(.headline)
          } else {
            HStack {
              Text(state.active ? "Ends in" : "Starts in").font(.caption)
              Countdown(state: state).font(.headline)
            }
          }
          if family == .systemMedium, let next = state.next {
            Divider().overlay(.white.opacity(0.3))
            Text((state.active ? "Next  " : "Then  ") + next.summary).font(.caption.bold())
          }
        }
      } else {
        Label("Quasar", systemImage: "sparkle.magnifyingglass").font(.headline)
        Text(entry.hasGroup ? "Open Quasar for today's schedule" : "Widget sharing unavailable")
          .font(.caption).lineLimit(2)
      }
    }.privacySensitive().lineLimit(1).minimumScaleFactor(0.72)
      .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
  }

  var body: some View {
    if #available(iOS 17.0, *) {
      content.foregroundStyle(.white).containerBackground(for: .widget) { background }
    } else if family == .accessoryRectangular {
      content
    } else {
      content.foregroundStyle(.white).padding().background(background)
    }
  }
}

private struct ScheduleWidget: Widget {
  var body: some WidgetConfiguration {
    StaticConfiguration(kind: ScheduleStore.widgetKind, provider: ScheduleProvider()) { entry in
      ScheduleView(entry: entry)
    }
    .configurationDisplayName("Class schedule")
    .description("See the current class, time remaining and where to go next.")
    .supportedFamilies([.systemSmall, .systemMedium, .accessoryRectangular])
  }
}
