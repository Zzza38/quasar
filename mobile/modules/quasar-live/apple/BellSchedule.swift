import Foundation

// Only display data crosses into WidgetKit. Never persist the workspace or its credential.
struct BellPeriod: Codable, Hashable {
  let title: String
  let room: String
  let color: String
  let start: Double
  let end: Double
  let startsAt: String
  let endsAt: String

  var startDate: Date { Date(timeIntervalSince1970: start) }
  var endDate: Date { Date(timeIntervalSince1970: end) }
  var progressInterval: ClosedRange<Date> { min(startDate, endDate)...endDate }
  var range: String { "\(startsAt) – \(endsAt)" }
  var summary: String { [title, room, startsAt].filter { !$0.isEmpty }.joined(separator: " · ") }
}

// A locked phone can keep displaying the card until iOS lets the app run.
// This is a preview, never another period in today's activity.
struct NextSchoolDay: Codable, Hashable {
  let dateLabel: String
  let title: String
  let room: String
  let start: Double
  let startsAt: String

  var startDate: Date { Date(timeIntervalSince1970: start) }
  var detail: String { [dateLabel, room].filter { !$0.isEmpty }.joined(separator: " · ") }
}

struct BellState: Codable, Hashable {
  let period: BellPeriod
  let next: BellPeriod?
  let active: Bool
  let sample: Bool
  // Only ActivityKit needs the rest of the day. A nil tail also decodes
  // activities created before the app was upgraded.
  var later: [BellPeriod]?
  var truncated: Bool?
  var finalBell: Date?
  var nextDay: NextSchoolDay?

  var deadline: Date { active ? period.endDate : period.startDate }
  // iOS can archive a later class before it starts. A Text timer with a
  // future lower bound can stay at the full duration until halfway through
  // that class. Keep the clock running behind the mask, as for passing time.
  // Only the progress bar needs the actual class start.
  var countdownInterval: ClosedRange<Date> {
    deadline.addingTimeInterval(-86_400)...deadline
  }

  var lessons: [BellPeriod] { [period] + [next].compactMap { $0 } + (later ?? []) }

  // A short archive can end hours before the real final bell.
  var lastArchivedBell: Date { (later?.last ?? next ?? period).endDate }
  var dismissalDate: Date? { finalBell ?? (truncated == true ? nil : lastArchivedBell) }

  // Replacing the ActivityKit snapshot at the bell can freeze the outgoing
  // countdown at 0:01. Let the archived card switch first, then retire its
  // timers with a static snapshot. Dismissal still runs at the real bell.
  var staleDate: Date { lastArchivedBell.addingTimeInterval(10) }

  func hasEnded(at date: Date) -> Bool {
    guard let dismissalDate else { return false }
    return date >= dismissalDate
  }

  func accessibleSchedule(at date: Date) -> String {
    if hasEnded(at: date) {
      guard let nextDay else { return "Open Quasar for your next school day" }
      return [nextDay.detail, nextDay.title, nextDay.startsAt].joined(separator: ". ")
    }
    if truncated == true, date >= lastArchivedBell { return "Open Quasar for more classes" }
    return lessons.map { $0.summary + " to " + $0.endsAt }.joined(separator: ". ")
  }

  // iOS can prepare a stale snapshot before the last bell. It must not
  // depend on a timer mask to hide an expired class. A partial archive
  // also expires here even though the school day hasn't ended yet.
  func showsClasses(at date: Date, isStale: Bool) -> Bool {
    !isStale && date < lastArchivedBell
  }

  // The running snapshot includes the last change to the next-day card
  // so it can switch on time even when the stale snapshot arrives late.
  var upcomingPhases: [BellPhase] {
    let schedule = BellSchedule(sample: sample, periods: lessons)
    var dates = schedule.changes(after: period.startDate)
    if !active { dates.insert(period.startDate, at: 0) }
    return dates.map { BellPhase(start: $0, state: schedule.state(at: $0)) }
  }
}

struct BellPhase {
  let start: Date
  let state: BellState?

  // Finish at the bell, even if iOS samples the exact instant the old
  // countdown hits zero. No representable Date can show a partial fill.
  var revealInterval: ClosedRange<Date> {
    Date(timeIntervalSinceReferenceDate: start.timeIntervalSinceReferenceDate.nextDown)...start
  }
}

struct BellSchedule: Codable, Equatable {
  let sample: Bool
  let periods: [BellPeriod]
  var upcomingLabel: String?
  var nextDay: NextSchoolDay?
  private var finalBell: Date? { periods.map(\.endDate).max() }

  // Earlier builds could leave a demo in App Groups or Watch Connectivity.
  static func synced(from data: Data) -> BellSchedule? {
    guard let day = try? JSONDecoder().decode(Self.self, from: data), !day.sample else { return nil }
    return day
  }

  // A weekend sync can prefill the widget for Monday. Never carry Friday's
  // Live Activity over to a different school day.
  func liveState(at date: Date) -> BellState? {
    guard upcomingLabel == nil, var snapshot = state(at: date) else { return nil }
    // ActivityKit limits dynamic data to 4 KB. Keep the nearest bells and
    // reserve space for encoding overhead, including multibyte room names.
    let remaining = periods.drop(while: { $0.endDate <= date })
    snapshot.later = Array(remaining.dropFirst(2).prefix(14))
    snapshot.truncated = remaining.count > snapshot.lessons.count
    snapshot.finalBell = finalBell
    if snapshot.truncated != true { snapshot.nextDay = nextDay }
    let encoder = JSONEncoder()
    while (try? encoder.encode(snapshot).count) ?? Int.max > 3600 {
      // Keep all of today's classes ahead of the optional next-day preview.
      if snapshot.nextDay != nil {
        snapshot.nextDay = nil
        continue
      }
      guard let last = snapshot.later, !last.isEmpty else { return nil }
      snapshot.later = Array(last.dropLast())
      snapshot.truncated = true
    }
    return snapshot
  }

  func displayDate(at date: Date) -> String? {
    guard let first = periods.first, first.startDate.timeIntervalSince(date) > 7200 else { return nil }
    return upcomingLabel
  }

  // The widget and Watch can still show the next morning while offline.
  // Once class starts, the preview alone can't tell us what's happening.
  func preview(at date: Date) -> NextSchoolDay? {
    guard let nextDay, let finalBell, date >= finalBell, date < nextDay.startDate else { return nil }
    return nextDay
  }

  func state(at date: Date) -> BellState? {
    guard let index = periods.firstIndex(where: { $0.endDate > date }) else { return nil }
    let period = periods[index]
    return BellState(period: period, next: periods.dropFirst(index + 1).first,
                     active: date >= period.startDate, sample: sample)
  }

  // Include gaps, adjacent lessons and a final entry to clear the last class.
  func changes(after now: Date) -> [Date] {
    var dates = periods.flatMap { [$0.startDate, $0.endDate] }
    if upcomingLabel != nil, let first = periods.first {
      dates.append(first.startDate.addingTimeInterval(-7200))
    }
    if let nextDay { dates.append(nextDay.startDate) }
    return Set(dates.filter { $0 > now }).sorted()
  }
}
