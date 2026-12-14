import { describe, expect, it } from 'vitest';
import { BASE_PATH, IN_WEBGFA, withBase, withoutBase } from './base-path';

describe('base path helpers', () => {
  it('is empty in the normal build, so every path passes through unchanged', () => {
    expect(BASE_PATH).toBe('');
    expect(IN_WEBGFA).toBe(false);
    expect(withBase('/api/trpc')).toBe('/api/trpc');
    expect(withBase('/')).toBe('/');
    expect(withoutBase('/tasks')).toBe('/tasks');
  });
  it('prefixes root-relative paths once, and leaves other URLs alone', () => {
    const base = '/tools/quasar';
    expect(withBase('/api/trpc', base)).toBe('/tools/quasar/api/trpc');
    expect(withBase('/', base)).toBe('/tools/quasar');
    expect(withBase('/tools/quasar/help', base)).toBe('/tools/quasar/help');
    expect(withBase('https://lh3.googleusercontent.com/a', base)).toBe('https://lh3.googleusercontent.com/a');
    expect(withBase('//evil.test/x', base)).toBe('//evil.test/x');
    expect(withBase('#main', base)).toBe('#main');
  });
  it('removes the base path from a browser pathname', () => {
    const base = '/tools/quasar';
    expect(withoutBase('/tools/quasar', base)).toBe('/');
    expect(withoutBase('/tools/quasar/tasks', base)).toBe('/tasks');
    expect(withoutBase('/tools/quasarx', base)).toBe('/tools/quasarx');
  });
});
