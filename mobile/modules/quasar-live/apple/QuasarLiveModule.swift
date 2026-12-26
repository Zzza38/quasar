import ActivityKit
import ExpoModulesCore
import Foundation

public class QuasarLiveModule: Module {
  typealias Countdown = Activity<PeriodAttributes>

  public func definition() -> ModuleDefinition {
    Name("QuasarLive")

    AsyncFunction("sync") { (json: String?, start: Bool) async throws -> Bool in
      let activities = Countdown.activities
      guard let json else {
        for activity in activities { await activity.end(nil, dismissalPolicy: .immediate) }
        return false
      }
      let state = try JSONDecoder().decode(PeriodAttributes.ContentState.self, from: Data(json.utf8))
      guard state.end > state.start, state.end > Date().timeIntervalSince1970 else { return false }
      let content = ActivityContent(state: state, staleDate: state.interval.upperBound)
      if let activity = activities.first {
        if activity.content.state != state { await activity.update(content) }
      } else if start {
        guard ActivityAuthorizationInfo().areActivitiesEnabled else { return false }
        _ = try Countdown.request(attributes: PeriodAttributes(), content: content)
      } else {
        return false
      }
      return true
    }
  }
}
