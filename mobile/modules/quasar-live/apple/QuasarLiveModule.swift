import ActivityKit
import ExpoModulesCore
import Foundation
import WidgetKit

public class QuasarLiveModule: Module {
  typealias Countdown = Activity<PeriodAttributes>

  public func definition() -> ModuleDefinition {
    Name("QuasarLive")

    AsyncFunction("sync") { (json: String?, start: Bool) async throws -> Bool in
      #if targetEnvironment(simulator)
      // The launch check can exercise a full day in a few minutes. No
      // fixture is compiled into a device build or put in shared storage.
      if json == nil, let fixture = ProcessInfo.processInfo.environment["QUASAR_BELL_CHECK"] {
        return try await Self.update(JSONDecoder().decode(BellSchedule.self, from: Data(fixture.utf8)), start: true)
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
