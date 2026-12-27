import ActivityKit
import SwiftUI
import WidgetKit

// ActivityKit archives the view and doesn't run a WidgetKit timeline. System
// timer views keep advancing even if the app is suspended.
private struct BellReveal: View {
  let date: Date

  var body: some View {
    ProgressView(timerInterval: date...date.addingTimeInterval(0.125), countsDown: false)
      .progressViewStyle(.linear)
      .labelsHidden()
      .tint(.white)
      // Sample only the middle of the fill. A full-width wipe can pause
      // across a digit when the Lock Screen throttles its frame rate.
      .frame(maxWidth: 48)
      .scaleEffect(x: 64, y: 120)
      .frame(maxWidth: .infinity, maxHeight: .infinity)
      .clipped()
      .background(Color.black)
      .compositingGroup()
      // The unfilled track is translucent. Exclude it from the alpha mask.
      .contrast(4)
      .luminanceToAlpha()
      .accessibilityHidden(true)
  }
}

private struct BellCards<Content: View>: View {
  @Environment(\.bellReferenceDate) private var reference
  let state: BellState
  @ViewBuilder let card: (BellState?) -> Content

  var body: some View {
    let phases = state.phases(at: max(reference, .now))
    ZStack {
      ForEach(phases.indices, id: \.self) { index in
        let phase = phases[index]
        if index == 0 {
          card(phase.state)
        } else {
          card(phase.state)
            .mask { BellReveal(date: phase.start) }
        }
      }
    }
    // A visual mask alone would let VoiceOver read every hidden panel twice.
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(Text(state.lessons.map { $0.summary + " to " + $0.endsAt }.joined(separator: ". ")))
  }
}

private enum BellReferenceDate: EnvironmentKey {
  static let defaultValue = Date.distantPast
}

private extension EnvironmentValues {
  var bellReferenceDate: Date {
    get { self[BellReferenceDate.self] }
    set { self[BellReferenceDate.self] = newValue }
  }
}

private struct NextBell: View {
  let period: BellPeriod

  var body: some View {
    if #available(iOS 18.0, *) {
      Text(.currentDate, format: .reference(to: period.startDate, allowedFields: [.hour, .minute, .second], maxFieldCount: 1))
        .font(.caption.weight(.semibold)).monospacedDigit().lineLimit(1)
        .multilineTextAlignment(.trailing).frame(width: 102, alignment: .trailing)
    } else {
      Text(period.startsAt).font(.caption.bold())
    }
  }
}

private struct LockFooter: View {
  let scene: BellState

  var body: some View {
    HStack {
      if let next = scene.next {
        Text(scene.active ? "NEXT" : "THEN").font(.caption2.bold()).tracking(1)
        Text([next.title, next.room].filter { !$0.isEmpty }.joined(separator: " · "))
          .font(.subheadline.weight(.semibold))
        Spacer(minLength: 2)
        NextBell(period: next)
      } else {
        Text("Last period of the day").font(.caption)
      }
    }
    .padding(.horizontal, 16)
    .frame(maxWidth: .infinity, alignment: .leading)
    .frame(height: 40)
    .background(scene.footerTint)
    .overlay(alignment: .top) { Divider().overlay(.white.opacity(0.2)) }
  }
}

private struct LockCard: View {
  let state: BellState

  var body: some View {
    BellCards(state: state) { scene in
      VStack(spacing: 0) {
        VStack(alignment: .leading, spacing: 7) {
          HStack {
            Label(state.sample ? "SAMPLE DAY" : "QUASAR", systemImage: "sparkle.magnifyingglass")
            Spacer()
            if let scene { Text(scene.active ? "ENDS IN" : "STARTS IN") }
          }.font(.caption2.bold()).tracking(1)
          if let scene {
            HStack(spacing: 8) {
              VStack(alignment: .leading, spacing: 1) {
                Text(scene.period.title).font(.title3.bold())
                if !scene.period.room.isEmpty { Text(scene.period.room).font(.subheadline) }
              }
              Spacer(minLength: 4)
              Countdown(state: scene).font(.title.bold()).frame(width: 115)
            }
            if scene.active {
              ProgressView(timerInterval: scene.interval, countsDown: false)
                .labelsHidden().tint(.white)
            }
          } else {
            Text(state.truncated == true ? "Open Quasar for more classes" : "School's out").font(.title3.bold())
          }
        }
        .padding(.horizontal, 16)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
        if let scene, scene.next != nil || state.truncated != true {
          LockFooter(scene: scene)
        }
      }
      .lineLimit(1).minimumScaleFactor(0.75).foregroundStyle(.white)
      .frame(height: 144)
      .background(scene?.period.tint ?? Color(red: 0.08, green: 0.09, blue: 0.12))
    }
    .activityBackgroundTint(.clear)
    .activitySystemActionForegroundColor(.white)
  }
}

@available(iOS 18.0, *)
private struct ActivityCard: View {
  @Environment(\.activityFamily) private var family
  let state: BellState

  var body: some View {
    if family == .small {
      BellCards(state: state) { scene in
        VStack(alignment: .leading, spacing: 3) {
          if let scene {
            HStack {
              Circle().fill(scene.period.tint).frame(width: 8, height: 8)
              Text(scene.period.title).font(.headline)
              Spacer(minLength: 1)
              Text(scene.period.room).font(.caption)
            }
            HStack {
              Text(scene.active ? "Ends in" : "Starts in")
              Countdown(state: scene).bold()
            }.font(.caption)
          } else {
            Text(state.truncated == true ? "Open Quasar" : "School's out")
          }
        }
        .lineLimit(1).minimumScaleFactor(0.7)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
        .foregroundStyle(.white).background(Color.black)
      }
    } else {
      LockCard(state: state)
    }
  }
}

@available(iOS 18.0, *)
struct WatchEnabledActivity: Widget {
  var body: some WidgetConfiguration {
    QuasarActivity().body.supplementalActivityFamilies([.small])
  }
}

struct QuasarActivity: Widget {
  var body: some WidgetConfiguration {
    ActivityConfiguration(for: PeriodAttributes.self) { context in
      Group {
        if #available(iOS 18.0, *) {
          ActivityCard(state: context.state)
        } else {
          LockCard(state: context.state)
        }
      }
      // iOS may prepare the expired presentation before the last saved bell.
      .environment(\.bellReferenceDate, context.isStale ? context.state.staleDate ?? .distantPast : .distantPast)
    } dynamicIsland: { context in
      let state = context.state
      return DynamicIsland {
        DynamicIslandExpandedRegion(.leading) {
          BellCards(state: state) { scene in
            Text(scene?.period.title ?? (state.truncated == true ? "Open Quasar" : "School's out"))
              .bold().lineLimit(1).frame(maxWidth: .infinity, alignment: .leading).background(Color.black)
          }
        }
        DynamicIslandExpandedRegion(.trailing) {
          BellCards(state: state) { scene in
            Group {
              if let scene { Countdown(state: scene) } else { Text(" ") }
            }.frame(width: 86).background(Color.black)
          }
        }
        DynamicIslandExpandedRegion(.bottom) {
          BellCards(state: state) { scene in
            Text(scene?.next?.summary ?? " ").lineLimit(1).frame(maxWidth: .infinity).background(Color.black)
          }
        }
      } compactLeading: {
        Image(systemName: "sparkle")
      } compactTrailing: {
        BellCards(state: state) { scene in
          Group {
            if let scene { Countdown(state: scene) } else { Text(" ") }
          }.frame(width: 54).minimumScaleFactor(0.65).background(Color.black)
        }
      } minimal: {
        Image(systemName: "sparkle")
      }
    }
  }
}
