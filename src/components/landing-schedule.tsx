import { useEffect, useRef, useState } from 'react';
import type { NextClass } from '@/domain/schedule';
import { formatRange, relativeDate } from '@/lib/format';
import { Chip, Hint } from './primitives';
import { NowCard, Timeline } from './views/today';

const lessons = [
  ['Biology', '207', 'Ms. Chen', '#795398'],
  ['English', '103', 'Mr. Ellis', '#453b73'],
  ['Algebra', '114', 'Ms. Rivera', '#74475d'],
  ['Lunch', 'Café', undefined, '#986149'],
  ['History', '210', 'Ms. Park', '#514b89'],
] as const;
const modes = ['Regular day', '2-hour delay', 'Snow day'] as const;
const minute = 60000;
const duration = 50 * minute;
const stride = duration + 5 * minute;
const dayLength = (lessons.length - 1) * stride + duration;
const initialElapsed = duration - 872000;
const stamp = (minutes: number) =>
  String(Math.floor(minutes / 60)).padStart(2, '0') + ':' + String(minutes % 60).padStart(2, '0');
const noop = () => {};

// The demo follows a fictional Tuesday. Keep displayed bell times in UTC so they
// read the same in every time zone, and anchor the live countdown to wall time.
export function sampleDay(mode: number, tomorrow: boolean, elapsed: number, now: number) {
  const closed = mode === 2 && !tomorrow;
  const finished = !closed && elapsed >= dayLength;
  const ahead = closed || finished;
  const date = tomorrow ? '2026-12-16' : '2026-12-15';
  const displayDate = ahead ? (tomorrow ? '2026-12-17' : '2026-12-16') : date;
  const first = mode === 1 && !finished ? 630 : 510;
  const start = Date.parse(displayDate + 'T00:00:00Z') + first * minute;
  const clock = ahead ? start - 24 * 60 * minute : start + elapsed;
  const periods = lessons.map(([name, room, teacher, color], i): NextClass => {
    const bell = first + 55 * i;
    const begin = start + i * stride;
    return {
      slotId: String(i),
      periodId: String(i),
      label: name === 'Lunch' ? name : 'Period ' + (i + 1),
      kind: name === 'Lunch' ? 'lunch' : 'class',
      start: stamp(bell),
      end: stamp(bell + 50),
      startAt: new Date(begin).toISOString(),
      endAt: new Date(begin + duration).toISOString(),
      class: { id: name, name, room, teacher, color },
      date: displayDate,
      cycleDayId: '4',
      cycleDayLabel: 'Day 4',
      status: clock >= begin && clock < begin + duration ? 'current' : 'upcoming',
    };
  });
  const index = periods.findIndex((p) => Date.parse(p.endAt) > clock);
  function live(p: NextClass | undefined) {
    if (!p) return null;
    const offset = now - clock;
    return {
      ...p,
      startAt: new Date(Date.parse(p.startAt) + offset).toISOString(),
      endAt: new Date(Date.parse(p.endAt) + offset).toISOString(),
    };
  }
  return {
    periods,
    closed,
    finished,
    date,
    displayDate,
    clock,
    next: live(periods[index]),
    following: live(periods[index + 1]),
  };
}

export function useSampleDay() {
  const [mode, setMode] = useState(0);
  const [tomorrow, setTomorrow] = useState(false);
  const [selected, setSelected] = useState('');
  const [time, setTime] = useState({ now: 0, elapsed: initialElapsed });
  const origin = useRef(0);
  useEffect(() => {
    origin.current = Date.now() - initialElapsed;
    const update = () => {
      const now = Date.now();
      setTime({ now, elapsed: Math.max(0, now - origin.current) });
    };
    update();
    const timer = setInterval(update, 1000);
    document.addEventListener('visibilitychange', update);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', update);
    };
  }, []);
  function jump(index: number) {
    const now = Date.now(),
      elapsed = index * stride + initialElapsed;
    origin.current = now - elapsed;
    setTime({ now, elapsed });
  }
  const day = sampleDay(mode, tomorrow, time.elapsed, time.now);
  const card = (
    <NowCard
      cardStyle="block"
      next={day.next}
      following={day.following}
      previous={null}
      now={new Date(time.now)}
      today={day.date}
      onSetup={noop}
      onFixSchedule={noop}
      privateSchedule={false}
      hasSetup
      noSchedule={false}
    />
  );
  return {
    ...day,
    card,
    mode,
    tomorrow,
    selected,
    change: (value: number) => {
      setSelected('');
      setMode(value);
      setTomorrow(false);
      jump(0);
    },
    select: (id: string) => {
      setSelected(lessons[Number(id)][0]);
      if (day.closed) setTomorrow(true);
      jump(Number(id));
    },
  };
}

export function ScheduleDemo({ day }: { day: ReturnType<typeof useSampleDay> }) {
  const preview = useRef<HTMLDivElement>(null);
  const { closed, tomorrow, mode, finished, periods } = day;
  return (
    <section id="demo" aria-label="Try a sample schedule" tabIndex={-1}>
      <div className="kicker">Try a sample schedule</div>
      <h2 className="headline">
        Next bell.
        <br />
        <em>Next room.</em>
      </h2>
      <p className="intro">
        Tap a class to jump to that part of the day, or try a late start and see when the bells ring.
      </p>
      <div className="workspace" data-appearance="dark">
        <div className="row">
          <div>
            <strong>{tomorrow ? 'Tomorrow' : 'Today'}</strong>
            <p id="sample-day">{tomorrow ? 'Wednesday · Day 4 of 8' : closed ? 'Tuesday' : 'Tuesday · Day 4 of 8'}</p>
          </div>
          <div className="controls" role="group" aria-label="School day">
            {modes.map((name, i) => (
              <button key={name} aria-pressed={i === mode} onClick={() => day.change(i)}>
                {name}
              </button>
            ))}
          </div>
        </div>
        {!finished && (
          <div className="preview" ref={preview}>
            <div>
              {closed && (
                <div className="closure-badges mb-3 flex flex-wrap gap-2">
                  <Chip tone="accent" icon="layers">
                    Next: Day 4
                  </Chip>
                  <Chip icon="coffee">No school today</Chip>
                </div>
              )}
              {day.card}
            </div>
            <div>
              {closed && (
                <div className="mb-3 ml-2">
                  <h3>Next school day · {relativeDate(day.displayDate, day.date)}</h3>
                  <Hint>
                    {periods.length} periods · {formatRange(periods[0].start, periods[periods.length - 1].end)}
                  </Hint>
                </div>
              )}
              <Timeline
                periods={periods}
                now={new Date(day.clock)}
                timeZone="UTC"
                periodAction={(p) => 'Jump to ' + p.class?.name}
                onPeriodSelect={(p) => {
                  day.select(p.slotId);
                  requestAnimationFrame(() => {
                    const card = preview.current?.querySelector('.hero-card');
                    if (card && card.getBoundingClientRect().top < 0) card.scrollIntoView({ block: 'nearest' });
                  });
                }}
              />
            </div>
          </div>
        )}
        <p id="caption" aria-live="polite">
          {finished
            ? 'The last bell rang. That’s the end of this sample day.'
            : closed
              ? 'Tap a class to preview Wednesday.'
              : day.selected
                ? `Previewing ${day.selected} on ${tomorrow ? 'Wednesday' : 'Tuesday'}. Tap the countdown to show seconds.`
                : mode === 1
                  ? 'Biology starts at 10:30 AM. Each bell moves two hours later.'
                  : 'Five minutes between classes. Tap the countdown to show seconds.'}
        </p>
        {finished && (
          <button id="replay" onClick={() => day.change(mode)}>
            Replay the school day
          </button>
        )}
      </div>
    </section>
  );
}
