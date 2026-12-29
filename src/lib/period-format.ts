/** "8:05 AM" from "08:05". */
export function formatTime(time: string): string {
  const [hours, minutes] = time.split(':').map(Number);
  const suffix = hours >= 12 ? 'PM' : 'AM';
  const hour = hours % 12 === 0 ? 12 : hours % 12;
  return `${hour}:${String(minutes).padStart(2, '0')} ${suffix}`;
}

/** "8:05–9:00 AM" style range; the suffix is shown once when both sides share it. */
export function formatRange(start: string, end: string): string {
  const left = formatTime(start);
  const right = formatTime(end);
  const leftSuffix = left.slice(-2);
  return leftSuffix === right.slice(-2) ? `${left.slice(0, -3)}–${right}` : `${left}–${right}`;
}

export function formatMinutes(minutes: number): string {
  const total = Math.max(0, Math.abs(minutes));
  if (total < 60) return `${total} min`;
  const hours = Math.floor(total / 60);
  const rest = total % 60;
  return rest ? `${hours} h ${rest} min` : `${hours} h`;
}

/**
 * formatMinutes with the hours spelled out, for the split Now card's large countdowns, where "1 h" reads as a typo:
 * "45 min", "1 hour", "2 hours", "1 hr 5 min".
 */
export function formatMinutesInWords(minutes: number): string {
  const total = Math.max(0, Math.abs(minutes));
  if (total < 60) return `${total} min`;
  const hours = Math.floor(total / 60);
  const rest = total % 60;
  return rest ? `${hours} hr ${rest} min` : `${hours} ${hours === 1 ? 'hour' : 'hours'}`;
}

/** "8:05" or "1:08:05" from a number of seconds; the precise companion to formatMinutes. */
export function formatSeconds(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const rest = String(total % 60).padStart(2, '0');
  return hours ? `${hours}:${String(minutes).padStart(2, '0')}:${rest}` : `${minutes}:${rest}`;
}

/** Deterministic pastel palette entry for a class. */
const PALETTE = [
  { dot: '#4f46e5', soft: 'rgb(79 70 229 / .13)' },
  { dot: '#0891b2', soft: 'rgb(8 145 178 / .14)' },
  { dot: '#059669', soft: 'rgb(5 150 105 / .14)' },
  { dot: '#d97706', soft: 'rgb(217 119 6 / .15)' },
  { dot: '#db2777', soft: 'rgb(219 39 119 / .13)' },
  { dot: '#7c3aed', soft: 'rgb(124 58 237 / .13)' },
  { dot: '#dc2626', soft: 'rgb(220 38 38 / .12)' },
  { dot: '#65a30d', soft: 'rgb(101 163 13 / .15)' },
  { dot: '#0284c7', soft: 'rgb(2 132 199 / .13)' },
  { dot: '#c2410c', soft: 'rgb(194 65 12 / .13)' },
];
export function classColor(id: string | undefined, kind: 'class' | 'lunch' | 'other' = 'class', color?: string): { dot: string; soft: string } {
  if (color && /^#[0-9a-fA-F]{6}$/.test(color)) return { dot: color, soft: `color-mix(in srgb, ${color} 14%, transparent)` };
  // Neutral stone, outside PALETTE, so lunch never matches the amber and orange classes beside it.
  if (kind === 'lunch') return { dot: '#78716c', soft: 'rgb(120 113 108 / .14)' };
  if (!id) return { dot: 'var(--muted-foreground)', soft: 'var(--secondary)' };
  let hash = 0;
  for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return PALETTE[hash % PALETTE.length];
}

const ROOM_WORD = /^(room|rm\.?)\s/i;
const ROOM_CODE = /^[A-Z]{0,2}[-\s]?\d+(?:[-.]\d+)?[A-Z]?$/i;
/**
 * "Room 204" for bare numbers and codes (204, B12, 204A, S-110); anything that already names the
 * room ("Lab 3", "Art Room", "Gym", "Room 12") is shown as typed.
 */
export function formatRoom(room: string): string {
  const value = room.trim();
  if (!value || ROOM_WORD.test(value)) return value;
  return ROOM_CODE.test(value) ? `Room ${value}` : value;
}
