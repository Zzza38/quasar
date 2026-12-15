import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase, type Db } from './db';
import { Service } from './service';
import { ScanService, SCAN_DAYS_BETA, cycleDayFor, printedMinutes, slotAt, type ScanFetch } from './scan';
import type { Schedule } from '@/domain/schedule';

/**
 * A rotation shaped like Friends Academy's: each letter block is two periods split by rotation day, and the same start
 * times open different periods on different days (12:10 starts G2 on Day 2 and A2 on Day 3).
 */
const schedule: Schedule = {
  version: 1, timeZone: 'America/New_York',
  periods: [
    { id: 'A', label: 'Block A (1)', kind: 'class' }, { id: 'A2', label: 'Block A (2, 3)', kind: 'class' },
    { id: 'G', label: 'Block G (1, 3)', kind: 'class' }, { id: 'G2', label: 'Block G (2)', kind: 'class' },
    { id: 'H', label: 'Block H (2, 3)', kind: 'class' }, { id: 'lunch', label: 'Lunch', kind: 'lunch' },
  ],
  cycleDays: [
    { id: 'd1', label: 'Day 1', slots: [{ id: 'a', periodId: 'A', start: '08:15', end: '08:55' }, { id: 'l', periodId: 'lunch', start: '13:00', end: '13:40' }, { id: 'g', periodId: 'G', start: '14:30', end: '15:10' }] },
    { id: 'd2', label: 'Day 2', slots: [{ id: 'a', periodId: 'A2', start: '08:15', end: '09:30' }, { id: 'h', periodId: 'H', start: '10:55', end: '12:05' }, { id: 'g', periodId: 'G2', start: '12:10', end: '13:20' }] },
    { id: 'd3', label: 'Day 3', slots: [{ id: 'g', periodId: 'G', start: '08:20', end: '09:30' }, { id: 'h', periodId: 'H', start: '10:55', end: '12:05' }, { id: 'a', periodId: 'A2', start: '12:10', end: '13:20' }] },
  ],
  anchorDate: '2026-09-08', anchorCycleDayId: 'd1', schoolWeekdays: [1, 2, 3, 4, 5], advanceWeekdays: [1, 2, 3, 4, 5], exceptions: [],
};
const image = { mediaType: 'image/jpeg' as const, image: Buffer.from('photo').toString('base64') };
const answer = (content: unknown) => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(content) } }] }), { status: 200 });
const config = { url: 'https://vision.example/v1', key: 'secret', model: 'test-vision' };

const databases: Db[] = [];
let directory = '';
let previousPath: string | undefined;
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'quasar-scan-days-'));
  previousPath = process.env.BETAS_PATH;
  process.env.BETAS_PATH = join(directory, 'betas.json');
  writeFileSync(process.env.BETAS_PATH, JSON.stringify({ betas: [{ key: SCAN_DAYS_BETA, name: 'Scan by day', description: '', open: true, maxMembers: null, code: 'SCANDAYS1' }], retired: [] }));
});
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
  rmSync(directory, { recursive: true, force: true });
  if (previousPath === undefined) delete process.env.BETAS_PATH; else process.env.BETAS_PATH = previousPath;
});

function fixture(enrolled: boolean, content: unknown) {
  const db = openDatabase(':memory:'); databases.push(db);
  const service = new Service(db, 'owner@example.com');
  const student = randomUUID();
  db.prepare('INSERT INTO users(id,google_sub,email,display_name,full_name,created_at) VALUES(?,?,?,?,?,?)').run(student, student, `${student}@example.com`, 'Student', 'Student Name', new Date().toISOString());
  const school = service.createSchool(student, { name: 'Rotation Academy', location: 'Locust Valley, NY', schedule });
  service.join(student, { schoolId: school.id, choice: 'community', grade: '9' });
  if (enrolled) db.prepare('INSERT INTO beta_members(beta_key,user_id,joined_at) VALUES(?,?,?)').run(SCAN_DAYS_BETA, student, new Date().toISOString());
  const fetcher = vi.fn<ScanFetch>().mockResolvedValue(answer(content));
  return { student, fetcher, scan: new ScanService(service, config, fetcher) };
}

/** What the model answered for the real timetable: period guesses matched by start time alone, so they spill over. */
const misplaced = {
  rows: [
    { className: 'Honors Spanish 2', periodIds: ['A', 'A2', 'G2'], meetings: [{ day: 'Day 1', start: '08:15' }, { day: 'Day 2', start: '8:20' }] },
    { className: 'Foundations of Wellness', periodIds: ['G', 'G2'], meetings: [{ day: 'Day 1', start: '2:30' }, { day: 'Day 3', start: '08:20' }] },
    { className: 'Digital Design and Illustration I', periodIds: ['G', 'G2'], meetings: [{ day: 'Day 2', start: '12:10 PM' }] },
    { className: 'Foundations in Literature', periodIds: ['H', 'A2'], meetings: [{ day: 'Day 3', start: '12:10' }] },
  ],
  freePeriodIds: [],
  freeMeetings: [{ day: 'Day 2', start: '10:55' }, { day: 'Day 3', start: '10:55' }],
};

describe('scanning by day and start time (beta scan-days)', () => {
  it('places each class in the periods its cells sit in, not every period sharing a start time', async () => {
    const f = fixture(true, misplaced);
    const result = await f.scan.scan(f.student, image);
    expect(result.rows.map(row => [row.name, row.periodIds, row.days])).toEqual([
      ['Honors Spanish 2', ['A', 'A2'], ['Day 1', 'Day 2']],
      ['Foundations of Wellness', ['G'], ['Day 1', 'Day 3']],
      ['Digital Design and Illustration I', ['G2'], ['Day 2']],
      ['Foundations in Literature', ['A2'], ['Day 3']],
    ]);
    // A wrong guess on a class no longer erases the free period the timetable shows.
    expect(result.freePeriodIds).toEqual(['H']);
  });

  it('lists each day’s slots for the model instead of times without a day', async () => {
    const f = fixture(true, misplaced);
    await f.scan.scan(f.student, image);
    const body = JSON.parse(f.fetcher.mock.calls[0][1].body as string);
    expect(body.messages[0].content).toContain('"meetings"');
    expect(body.messages[0].content).toContain('"Unscheduled"');
    const prompt = body.messages[1].content[0].text as string;
    expect(prompt).toContain('- Day 2: 08:15-09:30 A2, 10:55-12:05 H, 12:10-13:20 G2');
    expect(prompt).not.toContain('Block G (2) (class) at');
  });

  it('leaves scans outside the beta as they were', async () => {
    const f = fixture(false, misplaced);
    const result = await f.scan.scan(f.student, image);
    expect(result.rows[0].periodIds).toEqual(['A', 'A2', 'G2']);
    expect(result.freePeriodIds).toEqual([]);
    const body = JSON.parse(f.fetcher.mock.calls[0][1].body as string);
    expect(body.messages[0].content).not.toContain('"meetings"');
    expect(body.messages[1].content[0].text).not.toContain('Day-by-day slots');
  });

  it('gives a slot read for two classes to the one that meets in that period on other days, and keeps a tie for review', async () => {
    const f = fixture(true, { rows: [
      // Spanish misread under the Day 3 column, in the slot Wellness holds there.
      { className: 'Honors Spanish 2', meetings: [{ day: 'Day 1', start: '08:15' }, { day: 'Day 2', start: '08:15' }, { day: 'Day 3', start: '08:20' }] },
      { className: 'Foundations of Wellness', meetings: [{ day: 'Day 1', start: '14:30' }, { day: 'Day 3', start: '08:20' }] },
      { className: 'Art', meetings: [{ day: 'Day 2', start: '10:55' }] },
      { className: 'Music', meetings: [{ day: 'Day 2', start: '10:55' }] },
    ] });
    const result = await f.scan.scan(f.student, image);
    expect(result.rows.map(row => [row.name, row.periodIds, row.days])).toEqual([
      ['Honors Spanish 2', ['A', 'A2'], ['Day 1', 'Day 2']],
      ['Foundations of Wellness', ['G'], ['Day 1', 'Day 3']],
      ['Art', ['H'], ['Day 2']],
      ['Music', ['H'], ['Day 2']],
    ]);
    expect(result.notes).toEqual(['Honors Spanish 2 was also read on Day 3 at 08:20, where Foundations of Wellness is. It was left out of that slot, so check it.']);
  });

  it('falls back to the model’s guesses for cells it cannot place, kept to the days they meet on', async () => {
    const f = fixture(true, { rows: [
      // No cells: the guesses that meet on the listed days stay.
      { className: 'Wellness', periodIds: ['G', 'G2'], days: ['Day 3'] },
      // A time no slot holds on Day 1: only Day 1's guesses stay.
      { className: 'Zero period', periodIds: ['A', 'G2'], meetings: [{ day: 'Day 1', start: '06:00' }] },
      // A day the rotation does not have: the guesses stay as they are.
      { className: 'Saturday lab', periodIds: ['H'], meetings: [{ day: 'Saturday', start: '09:00' }] },
    ] });
    const result = await f.scan.scan(f.student, image);
    expect(result.rows.map(row => [row.name, row.periodIds, row.days])).toEqual([
      ['Wellness', ['G'], ['Day 3']],
      ['Zero period', ['A'], ['Day 1']],
      ['Saturday lab', ['H'], ['Saturday']],
    ]);
  });
});

describe('reading printed days and times', () => {
  it('reads 12- and 24-hour start times, ranges included, trying an unmarked afternoon time both ways', () => {
    expect(printedMinutes('08:20')).toEqual([500, 1220]);
    expect(printedMinutes('13:20')).toEqual([800]);
    expect(printedMinutes('1:20 PM')).toEqual([800]);
    expect(printedMinutes('12:10 a.m.')).toEqual([10]);
    expect(printedMinutes('2:05 - 3:15')).toEqual([125, 845]);
    expect(printedMinutes('noon')).toEqual([]);
  });

  it('matches a day heading by label, number or weekday, and refuses an ambiguous one', () => {
    expect(cycleDayFor(schedule, 'day 2')?.id).toBe('d2');
    expect(cycleDayFor(schedule, 'D3')?.id).toBe('d3');
    expect(cycleDayFor(schedule, '4')).toBeUndefined();
    const week = { cycleDays: ['Monday', 'Tuesday', 'Thursday'].map(label => ({ id: label, label, slots: [] })) };
    expect(cycleDayFor(week, 'Tue')?.id).toBe('Tuesday');
    expect(cycleDayFor(week, 'T')).toBeUndefined();
    expect(cycleDayFor({ cycleDays: [week.cycleDays[0]] }, 'Friday')?.id).toBe('Monday');
  });

  it('finds the slot starting then, else the one under way, else one starting within 10 minutes', () => {
    const slots = schedule.cycleDays[1].slots;
    expect(slotAt(slots, '12:10')?.periodId).toBe('G2');
    expect(slotAt(slots, '8:20')?.periodId).toBe('A2');
    expect(slotAt(slots, '10:50')?.periodId).toBe('H');
    expect(slotAt(slots, '1:15')?.periodId).toBe('G2');
    expect(slotAt(slots, '15:00')).toBeUndefined();
  });
});
