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
    let monday = NextSchoolDay(dateLabel: "Monday, Mar 9", title: "Physics", room: "Room 303", start: 86400, startsAt: "8:00 AM")
    let day = BellSchedule(sample: false, periods: [math, writing, lunch], nextDay: monday)
    precondition(day.changes(after: time(90)) == [100, 200, 230, 350, 400, 86400].map(time))
    precondition(day.changes(after: time(200)) == [230, 350, 400, 86400].map(time))
    let early = day.state(at: time(99))!
    precondition(!early.active && early.period == math && early.deadline == time(100))
    precondition(early.countdownInterval.upperBound == math.startDate && early.next == writing)
    let during = day.state(at: time(100))!
    precondition(during.active && during.next == writing && during.period.progressInterval == time(100)...time(200))
    precondition(during.countdownInterval.upperBound < writing.startDate)
    let gap = day.state(at: time(200))!
    precondition(!gap.active && gap.period == writing && gap.deadline == time(230))
    precondition(gap.countdownInterval.upperBound == writing.startDate && gap.next == lunch)
    let adjacent = day.state(at: time(230))!
    precondition(adjacent.active && adjacent.next == lunch)
    precondition(adjacent.countdownInterval.upperBound == lunch.startDate)
    let last = day.state(at: time(350))!
    precondition(last.active && last.period == lunch && last.next == nil)
    // A one-class day has no following row before or during that class.
    let single = BellSchedule(sample: false, periods: [math]).liveState(at: time(90))!
    let singlePhases = [single] + single.upcomingPhases.compactMap(\.state)
    precondition(singlePhases.map(\.active) == [false, true])
    precondition(singlePhases.allSatisfy { $0.next == nil })
    precondition(!single.hasEnded(at: time(199.99)) && single.hasEnded(at: time(200)))
    precondition(single.lastArchivedBell == math.endDate && single.staleDate > math.endDate)
    precondition(!single.showsClasses(at: math.endDate, isStale: false))
    precondition(single.nextDay == nil && single.accessibleSchedule(at: time(201)).contains("Open Quasar"))
    precondition(day.state(at: time(400)) == nil && day.liveState(at: time(400)) == nil)
    precondition(day.changes(after: time(400)) == [monday.startDate])
    precondition(day.preview(at: time(399)) == nil && day.preview(at: time(400)) == monday)
    precondition(day.preview(at: time(86399)) == monday && day.preview(at: monday.startDate) == nil)
    precondition(day.changes(after: monday.startDate).isEmpty)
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
    precondition(archived.lastArchivedBell == lunch.endDate && archived.deadline == math.startDate)
    precondition(archived.staleDate == time(410))
    precondition(archived.dismissalDate == time(400) && archived.nextDay == monday)
    precondition(!archived.hasEnded(at: time(399.99)) && archived.hasEnded(at: time(400)))
    precondition(archived.accessibleSchedule(at: time(400)) == "Monday, Mar 9 · Room 303. Physics. 8:00 AM")
    precondition(!archived.accessibleSchedule(at: time(399)).contains("Physics"))
    // A refresh requested before a schedule change cannot end the new schedule early.
    let edited = BellSchedule(sample: false, periods: [math, writing, lunch, lesson("Art", 410, 490)])
    let extensionState = edited.liveState(at: time(350))!
    precondition(!extensionState.hasEnded(at: time(400)) && extensionState.hasEnded(at: time(490)))
    let steps = archived.upcomingPhases
    precondition(steps.map(\.start) == [100, 200, 230, 350, 400].map(time))
    precondition(steps.first?.start == archived.deadline && steps.last?.state == nil)
    // Check both the historical fixture and current positive reference
    // dates. A partial fill mixes the old timer with the new class.
    for step in steps + [BellPhase(start: time(1_798_500_000), state: nil)] {
      let interval = step.revealInterval
      precondition(interval.lowerBound < step.start && interval.upperBound == step.start)
      precondition(interval.lowerBound.timeIntervalSinceReferenceDate.nextUp == step.start.timeIntervalSinceReferenceDate)
      let data = try JSONEncoder().encode(interval)
      let restored = try JSONDecoder().decode(ClosedRange<Date>.self, from: data)
      precondition(restored == interval)
    }
    for index in steps.indices {
      let step = steps[index]
      precondition(step.state == day.state(at: step.start))
      if let state = step.state {
        // Every timer must already cover the time the first card was
        // archived, including classes after a gap or an adjacent bell.
        precondition(state.countdownInterval.contains(time(80)))
        precondition(state.countdownInterval.upperBound == steps[index + 1].start)
        if state.active {
          precondition(state.period.progressInterval == step.start...state.deadline)
        }
      }
    }
    // A running snapshot switches at the bell. If iOS prepares its stale
    // replacement early, that snapshot must already be the static fallback.
    for start in [80, 100, 150, 200, 201, 230, 250, 350, 399].map(time) {
      let snapshot = day.liveState(at: start)!
      let overlays = snapshot.upcomingPhases
      precondition(overlays.map(\.start) == steps.filter { $0.start > start }.map(\.start))
      precondition(overlays.first?.start == snapshot.deadline)
      precondition(overlays.last?.start == lunch.endDate && overlays.last?.state == nil)
      precondition(overlays.last?.revealInterval.upperBound == snapshot.dismissalDate)
      for phase in overlays {
        precondition(phase.state == day.state(at: phase.start))
      }
      let restored = try JSONDecoder().decode(BellState.self, from: JSONEncoder().encode(snapshot))
      precondition(restored.upcomingPhases.map(\.start) == overlays.map(\.start))
      precondition(restored.upcomingPhases.map(\.state) == overlays.map(\.state))
      precondition(restored.showsClasses(at: start, isStale: false))
      precondition(restored.showsClasses(at: time(399.99), isStale: false))
      precondition(!restored.showsClasses(at: start, isStale: true))
      // A fresh snapshot rendered between the bell and the stale update
      // must show exactly the same preview as the eventual replacement.
      for end in [400, 401, 409.99, 410, 420].map(time) {
        precondition(!restored.showsClasses(at: end, isStale: false))
        precondition(!restored.showsClasses(at: end, isStale: true))
        precondition(restored.hasEnded(at: end))
        precondition(restored.accessibleSchedule(at: end).contains("Physics"))
      }
    }
    let synced = day.liveState(at: time(201))!
    precondition(synced.lessons == [writing, lunch] && synced.truncated == false)
    precondition(synced.lastArchivedBell == lunch.endDate && synced.deadline == writing.startDate)
    let many = (0..<30).map { i in
      lesson(String(repeating: "🌟", count: 80), Double(i) * 60, Double(i + 1) * 60)
    }
    let limited = BellSchedule(sample: true, periods: many, nextDay: monday).liveState(at: time(0))!
    let limitedData = try JSONEncoder().encode(limited)
    precondition(limited.truncated == true && limitedData.count <= 3600 && limited.next == many[1])
    precondition(limited.lessons == Array(many.prefix(limited.lessons.count)))
    let cutoff = limited.lessons.last!.endDate
    precondition(limited.lastArchivedBell == cutoff && limited.staleDate > cutoff)
    precondition(limited.nextDay == nil && limited.dismissalDate == many.last!.endDate)
    precondition(!limited.hasEnded(at: limited.staleDate) && limited.hasEnded(at: many.last!.endDate))
    precondition(!limited.showsClasses(at: cutoff, isStale: false))
    precondition(!limited.showsClasses(at: time(0), isStale: true))
    precondition(limited.upcomingPhases.last?.start == cutoff && limited.upcomingPhases.last?.state == nil)
    precondition(limited.accessibleSchedule(at: cutoff) == "Open Quasar for more classes")
    var legacy = limited
    legacy.finalBell = nil
    precondition(!legacy.hasEnded(at: limited.staleDate))
    var legacyFull = archived
    legacyFull.finalBell = nil
    precondition(legacyFull.hasEnded(at: lunch.endDate) && !legacyFull.hasEnded(at: time(399.99)))
    let large = NextSchoolDay(dateLabel: "Monday", title: String(repeating: "A", count: 3600), room: "", start: 86400, startsAt: "8 AM")
    let full = BellSchedule(sample: false, periods: day.periods, nextDay: large).liveState(at: time(1))!
    precondition(full.nextDay == nil && full.lessons == day.periods && full.truncated == false)
    precondition(!full.showsClasses(at: time(401), isStale: false))
    precondition(full.accessibleSchedule(at: time(401)) == "Open Quasar for your next school day")
    let data = try JSONEncoder().encode(day)
    let decoded = try JSONDecoder().decode(BellSchedule.self, from: data)
    precondition(decoded == day)
    let demo = try JSONEncoder().encode(BellSchedule(sample: true, periods: [math]))
    precondition(BellSchedule.synced(from: demo) == nil)
    precondition(BellSchedule.synced(from: Data()) == nil)
    precondition(BellSchedule.synced(from: data) == day)
    print("Verified timers, final dismissal deadlines, schedule edits, next school day and partial archives.")
  }
}
