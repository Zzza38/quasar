import { classKey, isFreePeriodName } from './class-match';

/** The beta that turns on "Connect Schoology" in Classes (src/server/schoology.ts). */
export const SCHOOLOGY_BETA = 'schoology-grades';

/** Marks the address Schoology sends a member back to, so Classes knows the `oauth_token` beside it is ours. */
export const SCHOOLOGY_RETURN_PARAM = 'schoology';

const ITEM_LINK = /schoology\.com\/(assignment|event)\/(\d{1,20})(?!\d)/i;

/**
 * The Schoology item a calendar import came from, as `assignment:<id>` or `event:<id>`, read from the iCal URL and
 * then the " - Link: …" line Schoology puts in the description. Null for anything else.
 */
export function schoologyItemKey(task: { notes?: string; imported?: { url?: string | null } | null }): string | null {
  for (const text of [task.imported?.url ?? '', task.notes ?? '']) {
    const match = ITEM_LINK.exec(text);
    if (match) return `${match[1].toLowerCase()}:${match[2]}`;
  }
  return null;
}

/** "Algebra II B", "Spanish 2 A block", "Biology - Section 3" without the trailing section label. */
const SECTION_SUFFIX = /(?:\s+|\s*[-–:(]\s*)(?:[A-Z]|[A-Z\d]{1,2}\s+block|block\s+[A-Z\d]{1,2}|(?:section|sec\.?|period|per\.?)\s*[A-Z\d]{1,3})\)?$/i;
const stripSection = (title: string) => title.replace(SECTION_SUFFIX, '').trim();

/**
 * The member's Quasar class a Schoology section belongs to, or null. A class matches when its name has the same
 * words as the course or section title (classKey: any order, honors spellings unified); only when nothing matches
 * that way are trailing section labels ("… E", "… A block") dropped and the titles tried again. Two or more matching
 * classes, like none, give null: a wrong class is worse than no class.
 */
export function matchSectionClass(section: { courseTitle: string; sectionTitle: string }, classes: ReadonlyArray<{ id: string; name: string }>): string | null {
  const usable = classes.filter(entry => entry.name.trim() && !isFreePeriodName(entry.name));
  const titles = [section.courseTitle, section.sectionTitle].filter(title => title.trim());
  for (const forms of [titles, titles.map(stripSection).filter(title => title && !titles.includes(title))]) {
    const keys = new Set(forms.map(classKey).filter(Boolean));
    if (keys.size === 0) continue;
    const found = usable.filter(entry => keys.has(classKey(entry.name)));
    if (found.length === 1) return found[0].id;
    if (found.length > 1) return null;
  }
  return null;
}
