import Foundation

@main
struct CheckSchedule {
  static func main() throws {
    func time(_ seconds: Double) -> Date { Date(timeIntervalSince1970: seconds) }
    func lesson(_ name: String, _ start: Double, _ end: Double) -> BellPeriod {
      BellPeriod(title: name, room: "Room 101", color: "#1179ac", start: start, end: end,
                 startsAt: "8:00 AM", endsAt: "9:00 AM")
    }
    let math = lesson("Algebra", 100, 200)
    let writing = lesson("English", 230, 350)
    let lunch = lesson("Lunch", 350, 400)
    let day = BellSchedule(sample: false, periods: [math, writing, lunch])
    precondition(day.changes(after: time(90)) == [100, 200, 230, 350, 400].map(time))
    precondition(day.changes(after: time(200)) == [230, 350, 400].map(time))
    let early = day.state(at: time(99))!
    precondition(!early.active && early.handoff == math && early.deadline == time(100))
    let during = day.state(at: time(100))!
    precondition(during.active && during.handoff == writing && during.interval == time(100)...time(200))
    let gap = day.state(at: time(200))!
    precondition(!gap.active && gap.period == writing && gap.deadline == time(230))
    precondition(day.state(at: time(230))?.active == true)
    let last = day.state(at: time(350))!
    precondition(last.active && last.period == lunch && last.handoff == nil)
    precondition(day.state(at: time(400)) == nil && day.changes(after: time(400)).isEmpty)
    precondition(BellSchedule(sample: true, periods: []).state(at: .now) == nil)
    let future = BellSchedule(sample: false, periods: [math], upcomingLabel: "Monday, Sep 7")
    precondition(future.liveState(at: time(-7201)) == nil)
    precondition(future.displayDate(at: time(-7201)) == "Monday, Sep 7")
    precondition(future.displayDate(at: time(-7100)) == nil)
    precondition(future.changes(after: time(-86400)) == [-7100, 100, 200].map(time))
    precondition(future.state(at: time(100))?.active == true)
    precondition(day.liveState(at: time(100))?.active == true)
    let data = try JSONEncoder().encode(day)
    let decoded = try JSONDecoder().decode(BellSchedule.self, from: data)
    precondition(decoded == day)
    print("Verified class starts, gaps, handoffs, adjacent periods, last bell and empty days.")
  }
}
