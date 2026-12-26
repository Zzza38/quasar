import AppIntents
#if !QUASAR_WIDGET
internal import QuasarLive
#endif

@available(iOS 17.0, *)
struct RefreshPeriod: LiveActivityIntent {
  static var title: LocalizedStringResource = "Refresh class countdown"
  static var isDiscoverable: Bool = false

  func perform() async throws -> some IntentResult {
    // iOS runs LiveActivityIntent in the app process, including while locked.
    #if !QUASAR_WIDGET
    try await QuasarLiveModule.refreshFromLockScreen()
    #endif
    return .result()
  }
}
