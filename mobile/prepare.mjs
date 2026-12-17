// Keep Metro's file access inside the mobile project. Copy only the offline schedule sources.
import { copyFileSync, mkdirSync } from 'node:fs';

mkdirSync('generated', { recursive: true });
for (const name of ['example', 'schedule', 'period-status']) {
  copyFileSync(`../src/domain/${name}.ts`, `generated/${name}.ts`);
}
copyFileSync('../public/brand/icon-512.png', 'generated/icon.png');
for (const name of ['format', 'color']) {
  copyFileSync(`../src/lib/${name}.ts`, `generated/${name}.ts`);
}
