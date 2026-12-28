import ActivityKit
import BackgroundTasks
import ExpoModulesCore
import UIKit

// Register at launch, including a cold launch for a background refresh.
public final class FinalBellSubscriber: ExpoAppDelegateSubscriber {
  public func application(_ application: UIApplication,
                          didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
    BGTaskScheduler.shared.register(forTaskWithIdentifier: FinalBell.identifier, using: .main) { task in
      let cleanup = Task {
        await FinalBell.dismissExpired()
        task.setTaskCompleted(success: !Task.isCancelled)
      }
      task.expirationHandler = { cleanup.cancel() }
    }
    return true
  }
}

@MainActor
public enum FinalBell {
  static let identifier = "com.getquasarapp.preview.final-bell"
  private static var scheduled: Date?
  private static var timer: Task<Void, Never>?

  static func cancel() {
    timer?.cancel()
    timer = nil
    scheduled = nil
    BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: identifier)
  }

  static func schedule(_ date: Date) {
    guard scheduled != date else { return }
    cancel()
    scheduled = date
    // iOS can suspend the in-process timer and defer a background refresh.
    // Neither should keep the app awake just to wait for a bell.
    let request = BGAppRefreshTaskRequest(identifier: identifier)
    request.earliestBeginDate = date
    do {
      try BGTaskScheduler.shared.submit(request)
    } catch {
      // Background App Refresh may be disabled or unavailable on a simulator.
      print("Quasar final bell refresh unavailable: \(error.localizedDescription)")
    }
    timer = Task {
      do { try await Task.sleep(for: .seconds(max(0, date.timeIntervalSinceNow))) }
      catch { return }
      await dismissExpired()
    }
  }

  public static func dismissExpired() async {
    // Check the latest content. A delayed wake must never end an extended
    // schedule or a different day's activity.
    for activity in Activity<PeriodAttributes>.activities {
      guard !Task.isCancelled else { return }
      if activity.content.state.hasEnded(at: .now) {
        await activity.end(nil, dismissalPolicy: .immediate)
      }
    }
  }
}
