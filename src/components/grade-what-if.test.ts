import { createElement } from 'react';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ClassGrades } from '@/domain/grade-math';
import { WhatIf } from './grade-what-if';

const item = (id: string, categoryId: string, earned: number | null, max: number) =>
  ({ id, title: `Item ${id}`, categoryId, earned, max, exception: null, pending: false, due: earned === null ? '2026-11-05' : null });
const detail: ClassGrades = {
  sectionId: '11', title: 'Chemistry', termWeight: 80, termReported: 85, reported: 85,
  categories: [{ id: 'hw', title: 'Homework', weight: 20, dropLowest: 0, reported: 100 }, { id: 'test', title: 'Tests', weight: 80, dropLowest: 0, reported: 81.25 },
    { id: '0', title: 'Ungraded', weight: 0, dropLowest: 0, reported: null }],
  items: [item('1', 'hw', 10, 10), item('2', 'test', 65, 80), item('3', 'test', null, 100), item('4', '0', null, 10)],
  exams: [{ id: 'final', title: 'Final exam', weight: 20, max: 100, earned: null }],
};

describe('grade what-if', () => {
  it('lists only work that can move the grade and answers the default goal', () => {
    const html = renderToStaticMarkup(createElement(WhatIf, { detail }));
    expect(html).toContain('Now <strong class="tabular-nums">85%</strong>');
    expect(html).toContain('Score for Item 3');
    expect(html).toContain('Score for Final exam (20% of the course)');
    // Item 4's category has no weight, so a score there can't change anything.
    expect(html).not.toContain('Score for Item 4');
    expect(html).toContain('What do I need?');
    expect(html).toMatch(/You need at least <strong class="tabular-nums">[\d.]+ points<\/strong> out of 100/);
    expect(html).not.toContain('close estimates');
  });
});
