import AppIntents
internal import QuasarLive

// A time-of-day shortcut can run without opening Quasar. Never end a
// longer day just because the usual dismissal time has arrived.
@available(iOS 17.0, *)
struct DismissFinishedDay: LiveActivityIntent {
  static var title: LocalizedStringResource = "Dismiss Finished School Day"
  static var description = IntentDescription("Remove Quasar's Live Activity only if the last class has ended.")
  static var isDiscoverable: Bool = true

  func perform() async throws -> some IntentResult {
    await FinalBell.dismissExpired()
    return .result()
  }
}
