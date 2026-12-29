import ActivityKit
import SwiftUI
import WidgetKit

// ActivityKit archives the view and doesn't run a WidgetKit timeline. System
// timer views keep advancing even if the app is suspended.
private struct BellReveal: View {
  let phase: BellPhase

  private var track: some View {
    ProgressView(timerInterval: phase.revealInterval, countsDown: false)
      .progressViewStyle(.linear)
      .labelsHidden()
      .tint(.white)
      .background(Color.black)
      .compositingGroup()
      .contrast(4)
      .luminanceToAlpha()
  }

  var body: some View {
    GeometryReader { proxy in
      let size = proxy.size
      // Three passes round the empty track's 6% alpha to zero in 8 bits.
      // Keep them at native size. Map the flat middle 36 × 2 points to
      // the card, leaving the rounded caps and soft edges outside it.
      track
        .mask { track }
        .mask { track }
        .frame(width: 48)
        .fixedSize(horizontal: false, vertical: true)
        .scaleEffect(x: size.width / 36, y: size.height / 2)
        .position(x: size.width / 2, y: size.height / 2)
    }
    .clipped()
    .accessibilityHidden(true)
  }
}

private struct BellCards<Content: View>: View {
  let context: ActivityViewContext<PeriodAttributes>
  @ViewBuilder let card: (BellState?) -> Content

  var body: some View {
    let state = context.state
    let now = Date.now
    let running = state.showsClasses(at: now, isStale: context.isStale)
    Group {
      if running {
        ZStack {
          card(state)
          ForEach(state.upcomingPhases, id: \.start) { phase in
            card(phase.state)
              .mask { BellReveal(phase: phase) }
              .transition(.identity)
          }
        }
        // Remove the stack as one unit. Fading the individual layers
        // exposes old labels and timers through the next-day card.
        .compositingGroup()
        .transition(.identity)
      } else {
        card(nil).transition(.identity)
      }
    }
    .animation(nil, value: running)
    .contentTransition(.identity)
    // A visual mask alone would let VoiceOver read every hidden panel twice.
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(Text(state.accessibleSchedule(at: running ? now : state.lastArchivedBell)))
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

  var body: some View {
    HStack {
      Text(scene.active ? "NEXT" : "THEN").font(.caption2.bold()).tracking(1)
      Text([next.title, next.room].filter { !$0.isEmpty }.joined(separator: " · "))
        .font(.subheadline.weight(.semibold))
      Spacer(minLength: 2)
      // Two system timers can update on different frames, even across a gap.
      Text(next.startsAt).monospacedDigit().font(.caption.weight(.semibold)).layoutPriority(1)
    }
    .padding(.horizontal, 16)
    .frame(maxWidth: .infinity, alignment: .leading)
    .frame(height: 40)
    .overlay(alignment: .top) { Divider().overlay(.white.opacity(0.2)) }
  }
}

private struct LockCard: View {
  let context: ActivityViewContext<PeriodAttributes>

  var body: some View {
    let state = context.state
    BellCards(context: context) { scene in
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
              ProgressView(timerInterval: scene.period.progressInterval, countsDown: false)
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
          LockFooter(scene: scene, next: next)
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
  let context: ActivityViewContext<PeriodAttributes>

  var body: some View {
    if family == .small {
      BellCards(context: context) { scene in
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
          } else if let day = context.state.nextDay {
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
      LockCard(context: context)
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
      if #available(iOS 18.0, *) {
        ActivityCard(context: context)
      } else {
        LockCard(context: context)
      }
    } dynamicIsland: { context in
      let state = context.state
      return DynamicIsland {
        DynamicIslandExpandedRegion(.leading) {
          BellCards(context: context) { scene in
            Text(scene?.period.title ?? state.nextDay?.title ?? "Open Quasar")
              .bold().lineLimit(1).frame(maxWidth: .infinity, alignment: .leading).background(Color.black)
          }
        }
        DynamicIslandExpandedRegion(.trailing) {
          BellCards(context: context) { scene in
            Group {
              if let scene { Countdown(state: scene) } else { Text(state.nextDay?.startsAt ?? " ") }
            }.frame(width: 86).background(Color.black)
          }
        }
        DynamicIslandExpandedRegion(.bottom) {
          BellCards(context: context) { scene in
            Text(scene?.next?.summary ?? (scene == nil ? state.nextDay?.detail : nil) ?? " ")
              .lineLimit(1).frame(maxWidth: .infinity).background(Color.black)
          }
        }
      } compactLeading: {
        Image(systemName: "sparkle")
      } compactTrailing: {
        BellCards(context: context) { scene in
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
