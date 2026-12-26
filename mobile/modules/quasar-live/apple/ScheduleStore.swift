import Foundation

enum ScheduleStore {
  static let widgetKind = "QuasarSchedule"
  static let key = "quasar.bells.v1"

  static var shared: UserDefaults? {
    // A sideloading signer may append the team ID to the declared group.
    let base = "group.com.getquasarapp.preview.schedule"
    let groups = Bundle.main.object(forInfoDictionaryKey: "ALTAppGroups") as? [String] ?? []
    let candidates = groups.filter { $0.hasPrefix(base + ".") } + [base]
    for group in candidates {
      guard FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group) != nil else { continue }
      return UserDefaults(suiteName: group)
    }
    return nil
  }

  static func read(_ defaults: UserDefaults) -> BellSchedule? {
    guard let data = defaults.data(forKey: key) else { return nil }
    return try? JSONDecoder().decode(BellSchedule.self, from: data)
  }
}
