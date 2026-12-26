// Keep Metro's file access inside the mobile project. Copy only the offline schedule sources.
import { require as loadTS } from 'tsx/cjs/api';
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';

mkdirSync('generated', { recursive: true });
for (const name of ['example', 'schedule', 'period-status']) {
  copyFileSync(`../src/domain/${name}.ts`, `generated/${name}.ts`);
}
copyFileSync('../public/brand/icon-512.png', 'generated/icon.png');
for (const name of ['format', 'period-format', 'color', 'now-split']) {
  copyFileSync(`../src/lib/${name}.ts`, `generated/${name}.ts`);
}

// The preview day is fixed. Resolve its time zone and validate it in Node before
// bundling so the phone only has to update the live countdown.
const { exampleSchedule, examplePersonalSchedule } = loadTS('./generated/example.ts', import.meta.url);
const { resolveDay } = loadTS('./generated/schedule.ts', import.meta.url);
const { formatDate } = loadTS('./generated/format.ts', import.meta.url);
const day = resolveDay(exampleSchedule, exampleSchedule.anchorDate, examplePersonalSchedule);
if (!day.periods.length || day.issues.length) throw new Error('Invalid sample schedule');
const dateLabel = formatDate(day.date, { weekday: 'long', year: true });
writeFileSync('generated/day.json', JSON.stringify({ ...day, dateLabel }));
