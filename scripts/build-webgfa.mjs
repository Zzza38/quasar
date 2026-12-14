/**
 * Builds the WebGFA tool (docs/WEBGFA.md) into .next-webgfa. `next build` points next-env.d.ts at the distDir it just
 * built, which would leave a tracked file changed after every tool build; this puts the file back afterwards, so
 * building both versions in one checkout (production included) leaves the working tree clean.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const declarations = 'next-env.d.ts';
const saved = readFileSync(declarations, 'utf8');
const next = createRequire(import.meta.url).resolve('next/dist/bin/next');
const result = spawnSync(process.execPath, [next, 'build', '--webpack', ...process.argv.slice(2)], { stdio: 'inherit', env: { ...process.env, QUASAR_WEBGFA_TOOL: '1' } });
writeFileSync(declarations, saved);
process.exit(result.status ?? 1);
