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
  @ViewBuilder let card: (BellState?, Date) -> Content

  var body: some View {
    let phases = state.phases(at: max(reference, .now))
    ZStack {
      ForEach(phases.indices, id: \.self) { index in
        let phase = phases[index]
        if index == 0 {
          card(phase.state, phase.start)
        } else {
          card(phase.state, phase.start)
            .mask { BellReveal(date: phase.start) }
        }
      }
    }
    // A visual mask alone would let VoiceOver read every hidden panel twice.
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(Text(state.accessibleSchedule(at: max(reference, .now))))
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

// The desktop Q, with a white sparkle so it stays visible on indigo classes.
struct QuasarMark: Shape {
  func path(in rect: CGRect) -> Path {
    var outline = Path()
    outline.addEllipse(in: CGRect(x: 9, y: 9, width: 42, height: 42))
    outline.move(to: CGPoint(x: 42, y: 42))
    outline.addLine(to: CGPoint(x: 54.5, y: 54.5))
    var mark = outline.strokedPath(StrokeStyle(lineWidth: 9.5, lineCap: .round))
    mark.move(to: CGPoint(x: 30, y: 16.5))
    mark.addCurve(to: CGPoint(x: 43.5, y: 30), control1: CGPoint(x: 31.4, y: 25.8), control2: CGPoint(x: 34.2, y: 28.6))
    mark.addCurve(to: CGPoint(x: 30, y: 43.5), control1: CGPoint(x: 34.2, y: 31.4), control2: CGPoint(x: 31.4, y: 34.2))
    mark.addCurve(to: CGPoint(x: 16.5, y: 30), control1: CGPoint(x: 28.6, y: 34.2), control2: CGPoint(x: 25.8, y: 31.4))
    mark.addCurve(to: CGPoint(x: 30, y: 16.5), control1: CGPoint(x: 25.8, y: 28.6), control2: CGPoint(x: 28.6, y: 25.8))
    mark.closeSubpath()
    return mark.applying(CGAffineTransform(scaleX: rect.width / 64, y: rect.height / 64))
  }
}

struct QuasarBrand: View {
  var body: some View {
    HStack(spacing: 4) {
      QuasarMark().frame(width: 17, height: 17).accessibilityHidden(true)
      Text("Quasar").font(.custom("Manrope-ExtraBold", fixedSize: 14)).tracking(-0.35)
    }
  }
}

private struct LockFooter: View {
  let scene: BellState
  let next: BellPeriod
  let phaseStart: Date

  var body: some View {
    // Each card is laid out in advance. Reserve only the digits it can show.
    let seconds = next.startDate.timeIntervalSince(phaseStart)
    let widthSample = seconds >= 3600 ? "0:00:00" : (seconds >= 600 ? "00:00" : "0:00")
    HStack {
      Text(scene.active ? "NEXT" : "THEN").font(.caption2.bold()).tracking(1)
      Text([next.title, next.room].filter { !$0.isEmpty }.joined(separator: " · "))
        .font(.subheadline.weight(.semibold))
      Spacer(minLength: 2)
      Group {
        if next.startDate == scene.deadline {
          // One bell needs one timer. iOS can repaint duplicate timers on separate frames.
          Text(next.startsAt).monospacedDigit()
        } else {
          HStack(spacing: 3) {
            Text("in")
            Text(widthSample).monospacedDigit().hidden()
              .overlay { Countdown(state: scene, endingAt: next.startDate) }
          }
        }
      }
      .font(.caption.weight(.semibold)).layoutPriority(1)
    }
    .padding(.horizontal, 16)
    .frame(maxWidth: .infinity, alignment: .leading)
    .frame(height: 40)
    .overlay(alignment: .top) { Divider().overlay(.white.opacity(0.2)) }
  }
}

private struct LockCard: View {
  let state: BellState

  var body: some View {
    BellCards(state: state) { scene, phaseStart in
      VStack(spacing: 0) {
        VStack(alignment: .leading, spacing: 7) {
          HStack {
            if state.sample {
              Text("SAMPLE DAY").font(.caption2.bold()).tracking(1)
            } else {
              QuasarBrand()
            }
            Spacer()
            if let scene {
              Text(scene.active ? "ENDS IN" : "STARTS IN").font(.caption2.bold()).tracking(1)
            } else if state.nextDay != nil {
              Text("NEXT SCHOOL DAY").font(.caption2.bold()).tracking(1)
            }
          }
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
                .progressViewStyle(.linear).labelsHidden().tint(.white)
                .fixedSize(horizontal: false, vertical: true)
            }
          } else if let day = state.nextDay {
            HStack {
              VStack(alignment: .leading, spacing: 3) {
                Text(day.title).font(.title3.bold())
                Text(day.detail).font(.subheadline)
              }
              Spacer(minLength: 4)
              Text(day.startsAt).font(.title3.bold()).monospacedDigit().layoutPriority(1)
            }
          } else {
            Text(state.truncated == true ? "Open Quasar for more classes" : "Open Quasar for your next school day")
              .font(.headline).lineLimit(2)
          }
        }
        .padding(.horizontal, 16)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
        if let scene, let next = scene.next {
          LockFooter(scene: scene, next: next, phaseStart: phaseStart)
            .background(scene.footerTint)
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
      BellCards(state: state) { scene, _ in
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
          } else if let day = state.nextDay {
            Text(day.title).font(.headline)
            Text(day.dateLabel + " · " + day.startsAt).font(.caption)
          } else {
            Text("Open Quasar")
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
          BellCards(state: state) { scene, _ in
            Text(scene?.period.title ?? state.nextDay?.title ?? "Open Quasar")
              .bold().lineLimit(1).frame(maxWidth: .infinity, alignment: .leading).background(Color.black)
          }
        }
        DynamicIslandExpandedRegion(.trailing) {
          BellCards(state: state) { scene, _ in
            Group {
              if let scene { Countdown(state: scene) } else { Text(state.nextDay?.startsAt ?? " ") }
            }.frame(width: 86).background(Color.black)
          }
        }
        DynamicIslandExpandedRegion(.bottom) {
          BellCards(state: state) { scene, _ in
            Text(scene?.next?.summary ?? (scene == nil ? state.nextDay?.detail : nil) ?? " ")
              .lineLimit(1).frame(maxWidth: .infinity).background(Color.black)
          }
        }
      } compactLeading: {
        Image(systemName: "sparkle")
      } compactTrailing: {
        BellCards(state: state) { scene, _ in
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
