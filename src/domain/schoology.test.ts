import { describe, expect, it } from 'vitest';
import { matchSectionClass, schoologyItemKey } from './schoology';

const classes = [
  { id: 'english', name: 'Foundations in Literature: Inquiry and Analysis' },
  { id: 'spanish', name: 'Honors Spanish 2' },
  { id: 'algebra2', name: 'Algebra II' },
  { id: 'algebra1', name: 'Algebra I' },
  { id: 'free', name: 'Free Period' },
];

describe('schoologyItemKey', () => {
  it('reads the assignment or event from the iCal URL, then the description link', () => {
    expect(schoologyItemKey({ notes: '', imported: { url: 'https://fa.schoology.com/assignment/8621095578' } })).toBe('assignment:8621095578');
    expect(schoologyItemKey({ notes: 'Read ch. 4\n - Link: http://fa.schoology.com/event/123', imported: { url: null } })).toBe('event:123');
    expect(schoologyItemKey({ notes: 'https://docs.example/assignment/5', imported: null })).toBeNull();
    expect(schoologyItemKey({ notes: '' })).toBeNull();
  });
});

describe('matchSectionClass', () => {
  it('matches the course or section title by its words', () => {
    expect(matchSectionClass({ courseTitle: 'Honors Spanish 2', sectionTitle: 'Honors Spanish 2 A block' }, classes)).toBe('spanish');
    expect(matchSectionClass({ courseTitle: 'Spanish 2 Honors', sectionTitle: '' }, classes)).toBe('spanish');
  });

  it('drops a trailing section label only when nothing matched as written', () => {
    expect(matchSectionClass({ courseTitle: 'English 9: The Self and Society', sectionTitle: 'Foundations in Literature: Inquiry and Analysis E' }, classes)).toBe('english');
    // "Algebra II" is a class as written, so its last I is never taken for a section letter.
    expect(matchSectionClass({ courseTitle: 'Algebra II', sectionTitle: 'Algebra II B' }, classes)).toBe('algebra2');
    expect(matchSectionClass({ courseTitle: 'Algebra II', sectionTitle: 'Section 3' }, [{ id: 'algebra1', name: 'Algebra I' }])).toBeNull();
  });

  it('gives no class when two classes match, or none does', () => {
    expect(matchSectionClass({ courseTitle: 'Biology', sectionTitle: '' }, [{ id: 'a', name: 'Biology' }, { id: 'b', name: 'biology' }])).toBeNull();
    expect(matchSectionClass({ courseTitle: 'Chemistry', sectionTitle: 'Chemistry A' }, classes)).toBeNull();
    expect(matchSectionClass({ courseTitle: 'Free Period', sectionTitle: '' }, classes)).toBeNull();
    expect(matchSectionClass({ courseTitle: '', sectionTitle: '' }, classes)).toBeNull();
  });
});
