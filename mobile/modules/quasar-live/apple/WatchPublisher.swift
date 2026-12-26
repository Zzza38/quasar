import Foundation
import WatchConnectivity

// This is the same display-only snapshot the widgets use. Never send a device
// credential or an account workspace over Watch Connectivity.
final class WatchPublisher: NSObject, WCSessionDelegate {
  static let shared = WatchPublisher()

  func publish() {
    guard WCSession.isSupported() else { return }
    let session = WCSession.default
    if session.activationState == .notActivated {
      session.delegate = self
      session.activate()
      return
    }
    guard session.activationState == .activated, session.isPaired, session.isWatchAppInstalled else { return }
    let data = UserDefaults.standard.data(forKey: ScheduleStore.key) ?? Data()
    if session.applicationContext[ScheduleStore.key] as? Data == data { return }
    // Only the newest day matters. A zero-length snapshot clears a signed-out day.
    try? session.updateApplicationContext([ScheduleStore.key: data])
  }

  func session(_ session: WCSession, didReceiveMessage message: [String: Any],
               replyHandler: @escaping ([String: Any]) -> Void) {
    guard message["request"] as? String == ScheduleStore.key else {
      replyHandler([:])
      return
    }
    replyHandler([ScheduleStore.key: UserDefaults.standard.data(forKey: ScheduleStore.key) ?? Data()])
  }

  func session(_ session: WCSession, activationDidCompleteWith state: WCSessionActivationState, error: Error?) {
    if state == .activated { publish() }
  }

  func sessionWatchStateDidChange(_ session: WCSession) { publish() }
  func sessionDidBecomeInactive(_ session: WCSession) {}
  func sessionDidDeactivate(_ session: WCSession) { session.activate() }
}
