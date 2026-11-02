import { describe, expect, it } from 'vitest';
import type { Task } from '@/domain/task';
import type { TaskItem } from './app-state';
import { applySuggestion, sortCandidates } from './ai-tasks';

const base: Task = { title: 'Unit 2 Test', dueDate: '2026-10-27', dueTime: null, classId: null, notes: '', completed: false };
const item = (id: string, task: Partial<Task>): TaskItem => ({ id, task: { ...base, ...task }, entity: { id, kind: 'task', version: 1, data: {}, deleted: false } as TaskItem['entity'] });

describe('AI task suggestions on the client', () => {
  it('never replaces a class or priority the student set', () => {
    expect(applySuggestion(base, { classId: 'bio', priority: 'high' })).toMatchObject({ classId: 'bio', priority: 'high' });
    expect(applySuggestion({ ...base, classId: 'chem' }, { classId: 'bio', priority: 'high' })).toMatchObject({ classId: 'chem', priority: 'high' });
    expect(applySuggestion({ ...base, priority: 'low' }, { classId: null, priority: 'high' })).toMatchObject({ classId: null, priority: 'low' });
  });

  it('offers open tasks with no priority yet, soonest due first', () => {
    const items = [
      item('later', { dueDate: '2026-11-02' }),
      item('done', { completed: true }),
      item('set', { priority: 'normal' }),
      item('soon', { dueDate: '2026-10-24' }),
      item('undated', { dueDate: null }),
    ];
    expect(sortCandidates(items).map((entry) => entry.id)).toEqual(['soon', 'later', 'undated']);
  });
});
