import ActivityKit
import ExpoModulesCore
import Foundation
import WidgetKit
#if targetEnvironment(simulator)
import UIKit
#endif

public class QuasarLiveModule: Module {
  typealias Countdown = Activity<PeriodAttributes>

  public func definition() -> ModuleDefinition {
    Name("QuasarLive")

    AsyncFunction("sync") { (json: String?, start: Bool) async throws -> Bool in
      #if targetEnvironment(simulator)
      // The launch check can exercise a full day in a few minutes. No
      // fixture is compiled into a device build or put in shared storage.
      if json == nil, let fixture = ProcessInfo.processInfo.environment["QUASAR_BELL_CHECK"] {
        return try await Self.startFixture(fixture)
      }
      #endif
      let data = json.map { Data($0.utf8) }
      let schedule = try data.map { try JSONDecoder().decode(BellSchedule.self, from: $0) }
      // Watch Connectivity also works without a shared App Group.
      if UserDefaults.standard.data(forKey: ScheduleStore.key) != data {
        UserDefaults.standard.set(data, forKey: ScheduleStore.key)
      }
      if let shared = ScheduleStore.shared, shared.data(forKey: ScheduleStore.key) != data {
        shared.set(data, forKey: ScheduleStore.key)
        WidgetCenter.shared.reloadTimelines(ofKind: ScheduleStore.widgetKind)
      }
      WatchPublisher.shared.publish()
      return try await Self.update(schedule, start: start)
    }

    AsyncFunction("stop") {
      await Self.stop()
    }

    // On cold launch or resume, don't wait for a successful network refresh.
    OnCreate {
      Task { await FinalBell.dismissExpired() }
    }

    OnAppEntersForeground {
      Task { await FinalBell.dismissExpired() }
    }
  }

  #if targetEnvironment(simulator)
  @MainActor private static var preparedFixture = false

  // ActivityKit can take a moment to publish additions and removals.
  @MainActor
  private static func waitForActivities(_ matches: ([Countdown]) -> Bool) async throws -> Bool {
    for _ in 0..<20 {
      if matches(Countdown.activities) { return true }
      try await Task.sleep(for: .milliseconds(250))
    }
    return matches(Countdown.activities)
  }

  // The sign-in screen can render before the native request finishes.
  // Tell the launch check when it can lock the simulator without racing
  // ActivityKit. The test still verifies the actual Lock Screen pixels.
  @MainActor
  private static func startFixture(_ fixture: String) async throws -> Bool {
    func report(_ status: String) {
      FileHandle.standardError.write(Data("QUASAR_BELL_CHECK \(status)\n".utf8))
    }
    do {
      let day = try JSONDecoder().decode(BellSchedule.self, from: Data(fixture.utf8))
      for _ in 0..<60 {
        if UIApplication.shared.applicationState == .active { break }
        try await Task.sleep(for: .milliseconds(500))
      }
      guard UIApplication.shared.applicationState == .active else {
        report("inactive")
        return false
      }
      // A reboot or process restart can leave an old card registered.
      // Clear it once per test launch, never on a foreground refresh.
      if !preparedFixture {
        let retained = Countdown.activities.count
        FileHandle.standardError.write(Data("QUASAR_BELL_TRACE retained=\(retained)\n".utf8))
        if retained > 0 {
          await stop()
          guard try await waitForActivities({ $0.isEmpty }) else {
            report("retained")
            return false
          }
        }
        preparedFixture = true
      }
      guard try await update(day, start: true), let end = day.liveState(at: .now)?.dismissalDate else {
        report("unavailable")
        return false
      }
      let active = try await waitForActivities { activities in
        activities.count == 1 && activities[0].activityState == .active &&
          activities[0].content.state.dismissalDate == end
      }
      report(active ? "ready" : "unconfirmed")
      return active
    } catch {
      let failure = error as NSError
      report("failed \(failure.domain) \(failure.code)")
      throw error
    }
  }
  #endif

  private static func stop() async {
    await FinalBell.cancel()
    for activity in Countdown.activities { await activity.end(nil, dismissalPolicy: .immediate) }
  }

  private static func update(_ schedule: BellSchedule?, start: Bool) async throws -> Bool {
    guard let state = schedule?.liveState(at: Date()), let end = state.dismissalDate else {
      await stop()
      return false
    }
    await FinalBell.dismissExpired()
    let content = ActivityContent(state: state, staleDate: state.staleDate)
    if let activity = Countdown.activities.first {
      if activity.content.state != state || activity.content.staleDate != state.staleDate || activity.activityState == .stale {
        await activity.update(content)
      }
    } else if start {
      guard ActivityAuthorizationInfo().areActivitiesEnabled else { return false }
      _ = try Countdown.request(attributes: PeriodAttributes(), content: content)
    } else {
      return false
    }
    await FinalBell.schedule(end)
    return true
  }
}
