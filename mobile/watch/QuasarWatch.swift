import SwiftUI
import WatchConnectivity

@main
struct QuasarWatch: App {
  @StateObject private var phone = PhoneSchedule()
  @Environment(\.scenePhase) private var phase

  var body: some Scene {
    WindowGroup {
      ScheduleView(schedule: phone.schedule, retry: phone.refresh)
        .onChange(of: phase, initial: true) {
          if phase == .active { phone.refresh() }
        }
    }
  }
}

private final class PhoneSchedule: NSObject, ObservableObject, WCSessionDelegate {
  @Published private(set) var schedule: BellSchedule?

  func refresh() {
    guard WCSession.isSupported() else { return }
    let session = WCSession.default
    if session.activationState == .notActivated {
      session.delegate = self
      session.activate()
    } else if session.activationState == .activated {
      requestLatest(session)
    }
  }

  func session(_ session: WCSession, activationDidCompleteWith state: WCSessionActivationState, error: Error?) {
    guard state == .activated else { return }
    receive(session.receivedApplicationContext)
    // The first install may predate the phone's app-installed notification.
    if session.receivedApplicationContext.isEmpty { requestLatest(session) }
  }

  func sessionReachabilityDidChange(_ session: WCSession) {
    if session.isReachable && session.receivedApplicationContext.isEmpty { requestLatest(session) }
  }

  private func requestLatest(_ session: WCSession) {
    guard session.isReachable else { return }
    session.sendMessage(["request": ScheduleStore.key], replyHandler: { [weak self] reply in
      self?.receive(reply)
    }, errorHandler: nil)
  }

  func session(_ session: WCSession, didReceiveApplicationContext context: [String: Any]) {
    receive(context)
  }

  private func receive(_ context: [String: Any]) {
    guard let data = context[ScheduleStore.key] as? Data else { return }
    let value = BellSchedule.synced(from: data)
    DispatchQueue.main.async { self.schedule = value }
  }
}

private struct ScheduleView: View {
  let schedule: BellSchedule?
  let retry: () -> Void

  var body: some View {
    // Use the phone's absolute times at every boundary, including while offline.
    let dates = [Date.distantPast] + (schedule?.changes(after: .distantPast) ?? [])
    TimelineView(.explicit(dates)) { clock in
      let now = max(Date(), clock.date)
      ScrollView {
        VStack(alignment: .leading, spacing: 8) {
          if let schedule, let state = schedule.state(at: now) {
            let date = schedule.displayDate(at: now)
            WatchCard(state: state, date: date)
            let remaining = schedule.periods.drop(while: { $0.endDate <= now }).dropFirst()
            if !remaining.isEmpty {
              Text(state.active ? "Next" : "Then").font(.caption.bold()).foregroundStyle(.secondary)
              ForEach(Array(remaining.enumerated()), id: \.offset) { item in
                let period = item.element
                HStack {
                  RoundedRectangle(cornerRadius: 3).fill(period.tint).frame(width: 5)
                  VStack(alignment: .leading, spacing: 2) {
                    Text(period.title).font(.headline).lineLimit(2)
                    Text([period.startsAt, period.room].filter { !$0.isEmpty }.joined(separator: " · "))
                      .font(.caption2).foregroundStyle(.secondary)
                  }
                }
                .accessibilityElement(children: .combine)
              }
            }
          } else if let day = schedule?.preview(at: now) {
            Text("NEXT SCHOOL DAY").font(.caption2.bold()).tracking(0.8)
            Text(day.title).font(.title3.bold()).lineLimit(2)
            if !day.room.isEmpty { Text(day.room).font(.caption).lineLimit(1) }
            Text(day.dateLabel).font(.caption)
            Text(day.startsAt).font(.headline)
          } else {
            Label("Quasar", systemImage: "sparkle.magnifyingglass").font(.headline)
            Text("Open Quasar on your iPhone to sync your next school day.").font(.caption)
            Button("Try again", action: retry)
          }
        }.frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 6)
      }
    }
  }
}

private struct WatchCard: View {
  let state: BellState
  let date: String?

  var body: some View {
    VStack(alignment: .leading, spacing: 3) {
      Text(state.active ? "RIGHT NOW" : "UP NEXT")
        .font(.caption2.bold()).tracking(0.8)
      Text(state.period.title).font(.title3.bold()).lineLimit(2)
      if !state.period.room.isEmpty { Text(state.period.room).font(.caption).lineLimit(1) }
      if let date {
        Text(date).font(.caption)
        Text(state.period.startsAt).font(.headline)
      } else {
        HStack(spacing: 4) {
          Text(state.active ? "Ends in" : "Starts in").font(.caption2)
          Countdown(state: state).font(.headline)
        }
        if state.active {
          ProgressView(timerInterval: state.period.progressInterval, countsDown: false).labelsHidden().tint(.white)
        }
      }
    }
    .foregroundStyle(.white).minimumScaleFactor(0.75)
    .frame(maxWidth: .infinity, alignment: .leading).padding(10)
    .background(state.period.tint.gradient, in: RoundedRectangle(cornerRadius: 16))
  }
}
