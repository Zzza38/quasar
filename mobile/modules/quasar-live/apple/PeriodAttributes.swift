import ActivityKit
import Foundation

struct PeriodAttributes: ActivityAttributes {
  struct ContentState: Codable, Hashable {
    let title: String
    let room: String
    let next: String
    let color: String
    let active: Bool
    let start: Double
    let end: Double

    var interval: ClosedRange<Date> {
      Date(timeIntervalSince1970: start)...Date(timeIntervalSince1970: end)
    }
  }
}
