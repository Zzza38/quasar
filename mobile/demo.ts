import { exampleSchedule, examplePersonalSchedule } from './generated/example';
import { resolveDay } from './generated/schedule';

export const day = resolveDay(exampleSchedule, exampleSchedule.anchorDate, examplePersonalSchedule);

export function atTime(now: number) {
  const index = day.periods.findIndex(period => Date.parse(period.endAt) > now);
  const period = day.periods[index];
  if (!period) return null;
  const start = Date.parse(period.startAt);
  const end = Date.parse(period.endAt);
  const active = now >= start;
  return {
    index, period, active,
    progress: Math.max(0, (now - start) / (end - start)),
    minutes: Math.ceil(((active ? end : start) - now) / 60000),
  };
}
