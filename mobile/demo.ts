import { Platform } from 'react-native';
import fixture from './generated/day.json';
import type { Day } from './api';

// A local Web test export must never change the next Xcode or Android launch.
export const day = Platform.OS === 'web' ? fixture.day as Day | null : null;

export function atTime(now: number, schedule: Day) {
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
