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
    precondition(!early.active && early.period == math && early.deadline == time(100))
    precondition(early.countdown(to: writing.startDate).upperBound == time(230))
    let during = day.state(at: time(100))!
    precondition(during.active && during.next == writing && during.interval == time(100)...time(200))
    precondition(during.countdown(to: writing.startDate) == time(100)...time(230))
    let gap = day.state(at: time(200))!
    precondition(!gap.active && gap.period == writing && gap.deadline == time(230))
    precondition(gap.countdown(to: lunch.startDate).upperBound == time(350))
    let adjacent = day.state(at: time(230))!
    precondition(adjacent.active && adjacent.next == lunch)
    precondition(adjacent.countdown(to: lunch.startDate) == adjacent.interval)
    let last = day.state(at: time(350))!
    precondition(last.active && last.period == lunch && last.next == nil)
    // A one-class day has no following row before or during that class.
    let single = BellSchedule(sample: false, periods: [math]).liveState(at: time(90))!
    let singlePhases = single.phases(at: time(90)).compactMap(\.state)
    precondition(singlePhases.map(\.active) == [false, true])
    precondition(singlePhases.allSatisfy { $0.next == nil })
    precondition(day.state(at: time(400)) == nil && day.changes(after: time(400)).isEmpty)
    precondition(BellSchedule(sample: true, periods: []).state(at: .now) == nil)
    let future = BellSchedule(sample: false, periods: [math], upcomingLabel: "Monday, Sep 7")
    precondition(future.liveState(at: time(-7201)) == nil)
    precondition(future.displayDate(at: time(-7201)) == "Monday, Sep 7")
    precondition(future.displayDate(at: time(-7100)) == nil)
    precondition(future.changes(after: time(-86400)) == [-7100, 100, 200].map(time))
    precondition(future.state(at: time(100))?.active == true)
    // The app submits a single snapshot. Test every transition from that
    // serialized snapshot without asking the running app for another one.
    let live = day.liveState(at: time(80))!
    let archived = try JSONDecoder().decode(BellState.self, from: JSONEncoder().encode(live))
    precondition(archived.staleDate == nil && archived.deadline == math.startDate)
    let steps = archived.phases(at: time(90))
    precondition(steps.map(\.start) == [90, 100, 200, 230, 350, 400].map(time))
    for index in steps.indices {
      let step = steps[index]
      precondition(step.state == day.state(at: step.start))
      if let state = step.state { precondition(state.deadline == steps[index + 1].start) }
    }
    precondition(archived.phases(at: time(250)).first?.state?.period == writing)
    precondition(archived.phases(at: time(350)).first?.state?.period == lunch)
    precondition(archived.phases(at: time(401)).first?.state == nil)
    let synced = day.liveState(at: time(201))!
    precondition(synced.lessons == [writing, lunch] && synced.truncated == false)
    precondition(synced.staleDate == nil && synced.deadline == writing.startDate)
    let many = (0..<30).map { i in
      lesson(String(repeating: "🌟", count: 80), Double(i) * 60, Double(i + 1) * 60)
    }
    let limited = BellSchedule(sample: true, periods: many).liveState(at: time(0))!
    let limitedData = try JSONEncoder().encode(limited)
    precondition(limited.truncated == true && limitedData.count <= 3600 && limited.next == many[1])
    precondition(limited.lessons == Array(many.prefix(limited.lessons.count)))
    precondition(limited.staleDate == limited.lessons.last!.endDate && limited.staleDate != limited.deadline)
    precondition(limited.phases(at: limited.staleDate!).first?.state == nil)
    let data = try JSONEncoder().encode(day)
    let decoded = try JSONDecoder().decode(BellSchedule.self, from: data)
    precondition(decoded == day)
    let demo = try JSONEncoder().encode(BellSchedule(sample: true, periods: [math]))
    precondition(BellSchedule.synced(from: demo) == nil)
    precondition(BellSchedule.synced(from: Data()) == nil)
    precondition(BellSchedule.synced(from: data) == day)
    print("Verified class starts, timer intervals across gaps and shared bells, last bell and empty days.")
  }
}
