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

  var deadline: Date { active ? period.endDate : period.startDate }
  var interval: ClosedRange<Date> {
    // Before class there is no progress bar. Only the upper bound matters to the countdown.
    let from = active ? period.startDate : deadline.addingTimeInterval(-86400)
    return min(from, deadline)...deadline
  }

  // Once iOS marks the activity stale it may leave this view on screen for hours.
  // Show a dated scheduled period without claiming it's still in progress.
  var handoff: BellPeriod? { active ? next : period }
}

struct BellSchedule: Codable, Equatable {
  let sample: Bool
  let periods: [BellPeriod]
  var upcomingLabel: String?

  // A weekend sync can prefill the widget for Monday. Never carry Friday's
  // Live Activity over to a different school day.
  func liveState(at date: Date) -> BellState? {
    upcomingLabel == nil ? state(at: date) : nil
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
