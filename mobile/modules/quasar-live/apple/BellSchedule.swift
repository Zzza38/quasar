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
  var range: String { "\(startsAt) – \(endsAt)" }
  var summary: String { [title, room, startsAt].filter { !$0.isEmpty }.joined(separator: " · ") }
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

  var deadline: Date { active ? period.endDate : period.startDate }
  var interval: ClosedRange<Date> { countdown(to: deadline) }

  // Use the same starting point for both timers. Adjacent classes then
  // share an identical interval, and a passing period adds only its real gap.
  func countdown(to bell: Date) -> ClosedRange<Date> {
    let from = active ? period.startDate : deadline.addingTimeInterval(-86400)
    return min(from, bell)...bell
  }

  var lessons: [BellPeriod] { [period] + [next].compactMap { $0 } + (later ?? []) }

  // The archived cards already include passing time and the end of the day.
  // Only a partial day needs fresh data when its last saved class ends.
  var staleDate: Date? { truncated == true ? lessons.last?.endDate : nil }

  // Build each scene at its own bell, including passing time. Once archived
  // the extension doesn't have to execute Swift at the start of each lesson.
  func phases(at date: Date) -> [BellPhase] {
    let schedule = BellSchedule(sample: sample, periods: lessons)
    let dates = [date] + schedule.changes(after: date)
    return dates.map { BellPhase(start: $0, state: schedule.state(at: $0)) }
  }
}

struct BellPhase {
  let start: Date
  let state: BellState?
}

struct BellSchedule: Codable, Equatable {
  let sample: Bool
  let periods: [BellPeriod]
  var upcomingLabel: String?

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
    let encoder = JSONEncoder()
    while (try? encoder.encode(snapshot).count) ?? Int.max > 3600 {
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
    return Set(dates.filter { $0 > now }).sorted()
  }
}
