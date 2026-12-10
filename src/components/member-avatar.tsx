'use client';

import { cn } from '@/lib/utils';
import type { Availability } from '@/domain/status';
import { Icon } from './icon';
import { Avatar, AvatarFallback, AvatarImage } from './ui/avatar';

/**
 * A member's picture (docs/CHAT.md §13): their uploaded or Google picture when they have one, else a gradient
 * initial. One component for the chat list, bubbles, People, the profile sheet and the account controls.
 */

export const AVATAR_GRADIENT = 'linear-gradient(135deg, color-mix(in srgb, var(--primary) 75%, white) 0%, var(--primary) 60%, color-mix(in srgb, var(--primary) 70%, black) 100%)';
const SIZES = { xs: 'size-6 text-[10px]', sm: 'size-7 text-[11px]', md: 'size-10 text-sm', lg: 'size-14 text-xl', xl: 'size-24 text-3xl' } as const;
export type AvatarSize = keyof typeof SIZES;

/** The first character of a name (a whole emoji or other astral character counts as one), or "?". */
export function initialOf(name: string): string {
  return (Array.from(name.trim())[0] ?? '?').toUpperCase();
}

export function MemberAvatar({ name, src, size = 'md', muted, className, label, status }: { name: string; src?: string | null; size?: AvatarSize; muted?: boolean; className?: string;
  /** An accessible name, when the picture stands alone (a members list). Decorative otherwise. */
  label?: string;
  /** Status indicators: a dot on the picture's corner, with its text as the dot's accessible name. None when null. */
  status?: AvatarStatus | null }) {
  const avatar = <Avatar role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : 'true'} className={cn('shrink-0 ring-0', SIZES[size], className)}>
    {src && <AvatarImage src={src} alt="" referrerPolicy="no-referrer" draggable={false} />}
    <AvatarFallback delayMs={src ? 400 : 0} className={cn('font-extrabold', muted ? 'bg-muted text-muted-foreground' : 'text-primary-foreground')} style={muted ? undefined : { background: AVATAR_GRADIENT }}>{initialOf(name)}</AvatarFallback>
  </Avatar>;
  if (!status) return avatar;
  return <span className="relative inline-flex shrink-0">{avatar}<StatusDot availability={status.availability} label={status.text} size={size} /></span>;
}

/** What MemberAvatar needs to draw a status dot: the availability and the words a screen reader says for it. */
export type AvatarStatus = { availability: Availability; text: string };
const DOT_SIZES: Record<AvatarSize, string> = { xs: 'size-2.5 ring-[1.5px]', sm: 'size-2.5 ring-2', md: 'size-3 ring-2', lg: 'size-3.5 ring-[2.5px]', xl: 'size-5 ring-[3px]' };

/**
 * A status dot cut out of the picture's corner by a ring of the page background, like Discord's. Calm theme colours
 * (--status-* in globals.css); busy carries a dash and invisible is hollow, so the shape says it too, not only the colour.
 */
export function StatusDot({ availability, label, size = 'md', className, inline }: { availability: Availability; size?: AvatarSize; className?: string;
  /** What a screen reader says for the dot. Leave it out where text next to the dot already says it. */
  label?: string;
  /** In a line of text rather than on a picture's corner. */
  inline?: boolean }) {
  return <span role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : 'true'} title={label} data-status={availability}
    className={cn('grid shrink-0 place-items-center rounded-full ring-background', DOT_SIZES[size], inline ? 'relative' : 'absolute -right-px -bottom-px', className)}
    style={{ background: `var(--status-${availability})` }}>
    {availability === 'busy' && <span aria-hidden="true" className="h-[2px] w-1/2 rounded-full bg-background" />}
    {availability === 'invisible' && <span aria-hidden="true" className="size-[45%] rounded-full bg-background" />}
  </span>;
}

/** A group's members as overlapping pictures (up to `max`), or the group icon when there is nobody to show. */
export function AvatarStack({ members, size = 'sm', max = 3, className }: { members: { id: string; displayName: string; avatar: string | null }[]; size?: 'xs' | 'sm' | 'md'; max?: number; className?: string }) {
  const shown = members.slice(0, max);
  if (!shown.length) return <span aria-hidden="true" className={cn('grid shrink-0 place-items-center rounded-full bg-primary-soft text-primary-soft-foreground', SIZES[size], className)}><Icon name="users" size={size === 'md' ? 18 : 14} /></span>;
  return <span aria-hidden="true" className={cn('flex shrink-0 -space-x-2', className)}>
    {shown.map((member) => <MemberAvatar key={member.id} name={member.displayName} src={member.avatar} size={size} className="ring-2 ring-background" />)}
  </span>;
}
