import ActivityKit
import ExpoModulesCore
import Foundation
import WidgetKit

public class QuasarLiveModule: Module {
  typealias Countdown = Activity<PeriodAttributes>

  public func definition() -> ModuleDefinition {
    Name("QuasarLive")

    AsyncFunction("sync") { (json: String?, start: Bool) async throws -> Bool in
      let data = json.map { Data($0.utf8) }
      let schedule = try data.map { try JSONDecoder().decode(BellSchedule.self, from: $0) }
      // Keep an app-local copy for the Lock Screen intent even without App Groups.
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
  }

  public static func refreshFromLockScreen() async throws {
    _ = try await update(ScheduleStore.read(.standard), start: false)
  }

  private static func stop() async {
    for activity in Countdown.activities { await activity.end(nil, dismissalPolicy: .immediate) }
  }

  private static func update(_ schedule: BellSchedule?, start: Bool) async throws -> Bool {
    guard let state = schedule?.liveState(at: Date()) else {
      await stop()
      return false
    }
    let content = ActivityContent(state: state, staleDate: state.deadline)
    if let activity = Countdown.activities.first {
      if activity.content.state != state || activity.activityState == .stale {
        await activity.update(content)
      }
    } else if start {
      guard ActivityAuthorizationInfo().areActivitiesEnabled else { return false }
      _ = try Countdown.request(attributes: PeriodAttributes(), content: content)
    } else {
      return false
    }
    return true
  }
}
