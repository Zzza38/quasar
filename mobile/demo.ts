import sample from './generated/day.json';
import type { ResolvedDay } from './generated/schedule';

export const day = sample as ResolvedDay & { dateLabel: string };

export function atTime(now: number, schedule = day) {
  const index = schedule.periods.findIndex(period => Date.parse(period.endAt) > now);
  const period = schedule.periods[index];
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
