import { useEffect, useState } from 'react';
import { request, type Workspace } from './api';
import type { Schedule } from './generated/schedule';
import type { nextSchoolDay } from './nextSchoolDay';

type FollowingDay = ReturnType<typeof nextSchoolDay>;

export function useFollowingDay(token: string, workspace: Workspace | null): FollowingDay {
  const [saved, setSaved] = useState<{ key: string; day: FollowingDay }>();
  const school = workspace?.school;
  const key = workspace && school && !workspace.upcoming && workspace.today.periods.length
    ? [workspace.user.id, school.id, school.version, workspace.base?.version, workspace.today.date].join('/')
    : undefined;
  useEffect(() => {
    if (!key) { setSaved(undefined); return; }
    if (!school || !workspace || saved?.key === key) return;
    let cancelled = false;
    // Wait until sign-in to load the calendar. Never delay today's card or
    // let an old response replace a different account's preview.
    const load = async () => {
      const { nextSchoolDay } = await import('./nextSchoolDay');
      const source = workspace.personal.customSchedule ??
        (await request<{ schedule: Schedule }>(token, { id: school.id }, 'school.get', true)).schedule;
      if (cancelled) return;
      setSaved({ key, day: nextSchoolDay(source, workspace.personal, workspace.today) });
    };
    void load().catch(() => { /* Retry on the next workspace refresh. */ });
    return () => { cancelled = true; };
  }, [key, saved?.key, school, token, workspace]);
  return saved?.key === key ? saved?.day : undefined;
}
