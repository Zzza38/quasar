'use client';

import { useId, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { formatDate } from '@/lib/format';
import { cn } from '@/lib/utils';
import { Icon } from './icon';

/**
 * Small hand-rolled charts for /admin → Analytics. No chart library: plots are an SVG stretched to the box
 * (`preserveAspectRatio="none"` with non-scaling strokes) under HTML text, so they fit any width without measuring
 * and render the same on the server. Every chart has a text alternative: an aria-label summary and a table view.
 */

/**
 * Chart colors, set on the dashboard's root. Series 1 and 2 are the validated blue/orange pair (light steps for the
 * white card, dark steps for the dark card); `--viz-heat` is the single-hue ramp end for the retention grid; the
 * three status colors rate speed and always come with an icon and a word.
 */
export const VIZ_VARS = '[--viz-1:#257de0] [--viz-2:#f47230] [--viz-heat:#1757ac] dark:[--viz-1:#338ced] dark:[--viz-2:#e76624] dark:[--viz-heat:#338ced] [--viz-good:#0aac23] [--viz-warn:#fbb315] [--viz-poor:#dc3c3d]';

/** Thin diagonal hatching for "no data" (never zero). */
export const HATCH: CSSProperties = { backgroundImage: 'repeating-linear-gradient(135deg, transparent 0 5px, color-mix(in oklab, var(--muted-foreground) 22%, transparent) 5px 6px)' };

/** 1,284 in full under 10,000, then 12.9K. */
export function formatCount(value: number): string {
  if (Math.abs(value) < 10_000) return Math.round(value).toLocaleString('en-US');
  return new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(value);
}

export function formatShare(share: number): string {
  if (share > 0 && share < 0.01) return '<1%';
  return `${Math.round(share * 100)}%`;
}

/** Up to `count` round ticks from 0 that cover `max`. */
export function niceTicks(max: number, count = 4): number[] {
  if (!(max > 0)) return [0, 1];
  const raw = max / count;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const normalized = raw / magnitude;
  let step = (normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 2.5 ? 2.5 : normalized <= 5 ? 5 : 10) * magnitude;
  step = Math.max(1, Math.round(step * 100) / 100);
  if (!Number.isInteger(step)) step = Math.ceil(step);
  const top = Math.ceil(max / step) * step;
  return Array.from({ length: Math.round(top / step) + 1 }, (_, index) => index * step);
}

/** A key for a series: a short line for lines, a square for bars and areas. */
function Key({ color, shape = 'line' }: { color: string; shape?: 'line' | 'square' }) {
  return <span aria-hidden="true" className={cn('inline-block shrink-0', shape === 'line' ? 'h-[3px] w-3.5 rounded-full' : 'size-2.5 rounded-[3px]')} style={{ background: color }} />;
}

export function Legend({ items, className }: { items: Array<{ label: ReactNode; color: string; shape?: 'line' | 'square' }>; className?: string }) {
  return <ul className={cn('flex flex-wrap items-center gap-x-4 gap-y-1 text-xs font-medium text-muted-foreground', className)}>
    {items.map((item, index) => <li key={index} className="flex items-center gap-1.5"><Key color={item.color} shape={item.shape} />{item.label}</li>)}
  </ul>;
}

export type TrendSeries = { key: string; label: string; color: string; values: number[]; area?: boolean };

const shortDay = (date: string) => formatDate(date);

/**
 * Daily lines on one axis. Days before `knownFrom` (an index into `dates`) were never recorded, so they are hatched
 * and the lines start after them instead of dropping to zero. A crosshair and tooltip follow the pointer; the
 * arrow keys move it when the chart has focus; the table view lists every value.
 */
export function TrendChart({ label, dates, series, knownFrom = 0, height = 180, tableCaption }: { label: string; dates: string[]; series: TrendSeries[]; knownFrom?: number; height?: number; tableCaption?: string }) {
  const [active, setActive] = useState<number | null>(null);
  const liveId = useId();
  const count = dates.length;
  const known = Math.min(Math.max(knownFrom, 0), count);
  const max = Math.max(0, ...series.flatMap((entry) => entry.values.slice(known)));
  const ticks = niceTicks(max);
  const top = ticks[ticks.length - 1];
  const x = (index: number) => count <= 1 ? 50 : (index / (count - 1)) * 100;
  const y = (value: number) => (value / top) * 100;
  const path = (values: number[]) => values.slice(known).map((value, offset) => `${offset ? 'L' : 'M'}${(x(known + offset) * 10).toFixed(2)},${(100 - y(value)).toFixed(2)}`).join(' ');
  const hatchWidth = known === 0 ? 0 : known >= count ? 100 : (x(known - 1) + x(known)) / 2;
  const summary = known >= count
    ? `${label}: no data recorded in this range yet.`
    : `${label}, ${shortDay(dates[known])} to ${shortDay(dates[count - 1])}. ${series.map((entry) => {
      const values = entry.values.slice(known);
      const peak = Math.max(...values);
      return `${entry.label}: ${formatCount(values[values.length - 1])} on the last day, peak ${formatCount(peak)} on ${shortDay(dates[known + values.indexOf(peak)])}`;
    }).join('. ')}.${known > 0 ? ` No data before ${shortDay(dates[known])}.` : ''}`;
  const readout = (index: number) => index < known ? `${shortDay(dates[index])}: no data` : `${shortDay(dates[index])}: ${series.map((entry) => `${entry.label} ${formatCount(entry.values[index])}`).join(', ')}`;
  const pick = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const ratio = Math.min(Math.max((event.clientX - box.left) / Math.max(box.width, 1), 0), 1);
    setActive(count <= 1 ? 0 : Math.round(ratio * (count - 1)));
  };
  const keys = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = { ArrowLeft: -1, ArrowRight: 1, Home: -count, End: count } as Record<string, number>;
    if (!(event.key in step)) return;
    event.preventDefault();
    setActive((current) => Math.min(Math.max((current ?? count - 1) + step[event.key], 0), count - 1));
  };
  const xLabels = count === 0 ? [] : count === 1 ? [0] : [...new Set([0, Math.round((count - 1) / 2), count - 1])];
  const last = count - 1;
  return <figure className="grid min-w-0 gap-2">
    {series.length > 1 && <Legend items={series.map((entry) => ({ label: entry.label, color: entry.color }))} />}
    <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2">
      <div aria-hidden="true" className="relative text-right text-[11px] tabular-nums text-muted-foreground" style={{ height }}>
        {/* Invisible widest label so the column sizes itself. */}
        <span className="invisible block h-0 overflow-hidden">{formatCount(top)}</span>
        {ticks.map((tick) => <span key={tick} className="absolute right-0 translate-y-1/2 leading-none" style={{ bottom: `${y(tick)}%` }}>{formatCount(tick)}</span>)}
      </div>
      <div className="relative" style={{ height }}>
        {ticks.map((tick) => <div key={tick} aria-hidden="true" className={cn('absolute inset-x-0 border-t', tick === 0 ? 'border-foreground/20' : 'border-border')} style={{ bottom: `${y(tick)}%` }} />)}
        {hatchWidth > 0 && <div aria-hidden="true" className="absolute inset-y-0 left-0 flex items-start justify-center rounded-md pt-1.5" style={{ ...HATCH, width: `${hatchWidth}%` }}>
          {hatchWidth >= 14 && <span className="rounded-md bg-card/90 px-1.5 py-0.5 text-[11px] font-semibold text-muted-foreground">No data yet</span>}
        </div>}
        {known < count && <svg aria-hidden="true" className="absolute inset-0 size-full overflow-visible" viewBox="0 0 1000 100" preserveAspectRatio="none">
          {series.map((entry) => entry.area && count - known > 1 && <path key={`${entry.key}-area`} d={`${path(entry.values)} L${(x(last) * 10).toFixed(2)},100 L${(x(known) * 10).toFixed(2)},100 Z`} fill={entry.color} fillOpacity={0.12} />)}
          {series.map((entry) => <path key={entry.key} d={path(entry.values)} fill="none" stroke={entry.color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />)}
        </svg>}
        {/* End dots (and hovered dots), in HTML so they stay round on a stretched plot. */}
        {known < count && series.map((entry) => {
          const index = active !== null && active >= known ? active : last;
          return <span key={entry.key} aria-hidden="true" className="pointer-events-none absolute size-2.5 -translate-x-1/2 translate-y-1/2 rounded-full ring-2 ring-card" style={{ left: `${x(index)}%`, bottom: `${y(entry.values[index])}%`, background: entry.color }} />;
        })}
        {active !== null && <>
          <div aria-hidden="true" className="pointer-events-none absolute inset-y-0 w-px bg-foreground/30" style={{ left: `${x(active)}%` }} />
          <div aria-hidden="true" className="pointer-events-none absolute top-1 z-10 grid min-w-[120px] gap-1 rounded-lg bg-popover px-2.5 py-2 text-xs whitespace-nowrap shadow-float ring-1 ring-foreground/10" style={{ left: `${x(active)}%`, transform: x(active) > 55 ? 'translateX(calc(-100% - 10px))' : 'translateX(10px)' }}>
            <span className="font-medium text-muted-foreground">{formatDate(dates[active], { weekday: 'short' })}</span>
            {active < known ? <span className="font-semibold">No data yet</span> : series.map((entry) => <span key={entry.key} className="flex items-center gap-2"><Key color={entry.color} /><strong className="font-bold tabular-nums">{formatCount(entry.values[active])}</strong><span className="text-muted-foreground">{entry.label}</span></span>)}
          </div>
        </>}
        <div role="img" tabIndex={0} aria-label={`${summary} Use the arrow keys to read each day.`} aria-describedby={liveId}
          className="absolute inset-0 cursor-crosshair rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring"
          onPointerMove={pick} onPointerDown={pick} onPointerLeave={() => setActive(null)} onFocus={() => setActive((current) => current ?? last)} onBlur={() => setActive(null)} onKeyDown={keys} />
        <span id={liveId} aria-live="polite" className="sr-only">{active !== null ? readout(active) : ''}</span>
      </div>
      <div />
      <div aria-hidden="true" className="relative mt-1.5 h-4 text-[11px] tabular-nums text-muted-foreground">
        {xLabels.map((index) => <span key={index} className="absolute whitespace-nowrap" style={{ left: `${x(index)}%`, transform: index === 0 && count > 1 ? undefined : index === last && count > 1 ? 'translateX(-100%)' : 'translateX(-50%)' }}>{shortDay(dates[index])}</span>)}
      </div>
    </div>
    <TableView caption={tableCaption ?? label} head={['Day', ...series.map((entry) => entry.label)]} rows={dates.map((date, index) => [formatDate(date, { weekday: 'short' }), ...series.map((entry) => index < known ? 'No data' : formatCount(entry.values[index]))]).reverse()} />
  </figure>;
}

/** A collapsed table with every value a chart shows, newest first. */
export function TableView({ caption, head, rows }: { caption: string; head: string[]; rows: ReactNode[][] }) {
  return <details className="group text-xs">
    <summary className="inline-flex cursor-pointer items-center gap-1 rounded-md font-semibold text-muted-foreground hover:text-foreground">
      <Icon name="chevronRight" size={13} className="transition-transform group-open:rotate-90" />Show as a table
    </summary>
    <div className="relative mt-2 max-h-72 overflow-auto rounded-xl ring-1 ring-foreground/[0.06]">
      <table className="w-full text-left text-xs">
        <caption className="sr-only">{caption}</caption>
        <thead className="sticky top-0 bg-muted"><tr>{head.map((cell, index) => <th key={index} scope="col" className={cn('px-3 py-1.5 font-semibold text-muted-foreground', index > 0 && 'text-right')}>{cell}</th>)}</tr></thead>
        <tbody>{rows.map((row, rowIndex) => <tr key={rowIndex} className="border-t border-border/70">{row.map((cell, index) => index === 0
          ? <th key={index} scope="row" className="px-3 py-1.5 font-medium whitespace-nowrap">{cell}</th>
          : <td key={index} className="px-3 py-1.5 text-right tabular-nums">{cell}</td>)}</tr>)}</tbody>
      </table>
    </div>
  </details>;
}

export type BarPart = { value: number; color: string; label: string };
export type BarItem = { key: string; label: ReactNode; text: string; value: number; parts?: BarPart[]; note?: ReactNode };

function Bar({ item, max }: { item: BarItem; max: number }) {
  const parts = (item.parts ?? [{ value: item.value, color: 'var(--viz-1)', label: '' }]).filter((part) => part.value > 0);
  const width = max > 0 ? (item.value / max) * 100 : 0;
  return <div aria-hidden="true" className="flex h-2 gap-[2px]" style={{ width: `max(${width}%, ${item.value > 0 ? 4 : 0}px)` }}>
    {parts.map((part, index) => <span key={index} className={cn('h-full min-w-[2px]', index === parts.length - 1 && 'rounded-r-[4px]')} style={{ flexGrow: part.value, flexBasis: 0, background: part.color }} />)}
  </div>;
}

/**
 * Ranked horizontal bars, one row per item: name and value on a line, a thin bar under it. Bars grow from the left
 * edge with a rounded end. Rows past `limit` sit behind "Show N more" so long tails don't push the page down.
 */
export function BarList({ label, items, legend, limit = 8, empty = 'Nothing yet.' }: { label: string; items: BarItem[]; legend?: Array<{ label: string; color: string }>; limit?: number; empty?: string }) {
  if (items.length === 0) return <p className="text-xs text-muted-foreground">{empty}</p>;
  const max = Math.max(...items.map((item) => item.value));
  const row = (item: BarItem) => {
    const breakdown = item.parts?.filter((part) => part.value > 0).map((part) => `${formatCount(part.value)} ${part.label}`).join(', ');
    return <li key={item.key} className="grid min-w-0 gap-1" title={breakdown ? `${item.text}: ${breakdown}` : undefined}>
      <div className="flex min-w-0 items-baseline justify-between gap-3 text-[13px]">
        <span className="min-w-0 truncate">{item.label}</span>
        <span className="shrink-0 font-semibold tabular-nums">{formatCount(item.value)}</span>
      </div>
      <Bar item={item} max={max} />
      {item.note}
      <span className="sr-only">{breakdown ? `${item.text}: ${formatCount(item.value)} (${breakdown})` : `${item.text}: ${formatCount(item.value)}`}</span>
    </li>;
  };
  const head = items.slice(0, limit);
  const rest = items.slice(limit);
  return <div className="grid min-w-0 gap-2.5">
    {legend && <Legend items={legend.map((entry) => ({ ...entry, shape: 'square' as const }))} />}
    <ul aria-label={label} className="grid min-w-0 gap-2.5">{head.map(row)}</ul>
    {rest.length > 0 && <details className="group grid gap-2.5">
      <summary className="inline-flex cursor-pointer items-center gap-1 text-xs font-semibold text-muted-foreground hover:text-foreground"><Icon name="chevronRight" size={13} className="transition-transform group-open:rotate-90" />Show {rest.length} more</summary>
      <ul aria-label={`${label}, continued`} className="mt-2.5 grid min-w-0 gap-2.5">{rest.map(row)}</ul>
    </details>}
  </div>;
}

/** One whole split into parts: a thin 8px bar with a 2px gap between parts and no text on it. */
export function SegmentBar({ label, parts, className }: { label: string; parts: BarPart[]; className?: string }) {
  const total = parts.reduce((sum, part) => sum + part.value, 0);
  const shown = parts.filter((part) => part.value > 0);
  const described = total > 0 ? `${label}: ${parts.map((part) => `${part.label} ${formatShare(part.value / total)}`).join(', ')}` : `${label}: none yet`;
  return <div role="img" aria-label={described} title={described} className={cn('flex h-2 gap-[2px] overflow-hidden rounded-full', total === 0 && 'bg-muted', className)}>
    {shown.map((part, index) => <span key={index} className="h-full min-w-[3px]" style={{ flexGrow: part.value, flexBasis: 0, background: part.color }} />)}
  </div>;
}

/** Change vs the period before: signed, with an arrow, colored by direction (up is good for every figure here). */
export function Delta({ current, previous, period }: { current: number; previous: number; period: string }) {
  if (previous === 0 && current === 0) return <span className="text-xs text-muted-foreground">Same as the {period}</span>;
  if (previous === 0) return <span className="inline-flex items-center gap-1 text-xs font-semibold text-success"><Icon name="arrowUp" size={12} strokeWidth={2.6} />Up from 0 in the {period}</span>;
  const change = (current - previous) / previous;
  const rounded = Math.round(change * 100);
  if (rounded === 0) return <span className="text-xs text-muted-foreground">About the same as the {period}</span>;
  const up = rounded > 0;
  return <span className={cn('inline-flex flex-wrap items-center gap-x-1 text-xs', up ? 'text-success' : 'text-destructive')}>
    <span className="inline-flex items-center gap-0.5 font-bold"><Icon name={up ? 'arrowUp' : 'arrowDown'} size={12} strokeWidth={2.6} />{up ? '+' : '−'}{formatCount(Math.abs(rounded))}%</span>
    <span className="text-muted-foreground">vs {formatCount(previous)} in the {period}</span>
  </span>;
}

/** A stat tile: label, value, then an optional delta or note. */
export function Figure({ label, value, children, className }: { label: ReactNode; value: ReactNode; children?: ReactNode; className?: string }) {
  return <div className={cn('grid min-w-0 content-start gap-1 rounded-xl bg-muted/70 px-3.5 py-3 ring-1 ring-inset ring-foreground/[0.04]', className)}>
    <span className="text-xs font-medium text-muted-foreground">{label}</span>
    <strong className="text-[22px] font-extrabold leading-tight tracking-tight">{value}</strong>
    {children}
  </div>;
}
