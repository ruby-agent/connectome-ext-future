import { createHash } from 'node:crypto';

export const str = (v: unknown): string | undefined =>
  typeof v === 'string' && v.trim() ? v.trim() : undefined;

export const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** The text blocks of a row's content, joined. */
export function rowText(content: ReadonlyArray<{ type: string; text?: string }> | undefined): string {
  return (content ?? []).map((b) => (b.type === 'text' ? b.text ?? '' : '')).join('\n').trim();
}

/** A short stable hash (hex), for revisions and ids. */
export function shortHash(value: unknown, length = 12): string {
  return createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex').slice(0, length);
}

export function dropUndefined<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T;
}

/** `&`, `<`, `>` as entities: text inside a tag that can't close or open one. */
export const escapeTags = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** A day as DD.MM in a time zone (UTC when the zone is unknown). */
export function dayMonth(at: Date | string, timeZone?: string): string {
  const date = typeof at === 'string' ? new Date(at) : at;
  if (Number.isNaN(date.getTime())) return '??.??';
  const format = (zone: string) => {
    const parts = new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: '2-digit', timeZone: zone }).formatToParts(date);
    const part = (type: string) => parts.find((p) => p.type === type)?.value ?? '??';
    return `${part('day')}.${part('month')}`;
  };
  try {
    return format(timeZone ?? 'UTC');
  } catch {
    return format('UTC');
  }
}

/** Whether a string names a time zone Intl knows. */
export function isTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/**
 * The instant a wall-clock time in a time zone is: `YYYY-MM-DD` (its start)
 * or `YYYY-MM-DDTHH:mm[:ss]` with no offset, read in `timeZone`. A string
 * with an offset or `Z` is read as it says. NaN for anything else.
 */
export function zonedTime(value: string, timeZone: string): number {
  const v = value.trim();
  const local = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(v);
  if (!local) return Date.parse(v);
  const [, y, mo, d, h = '0', mi = '0', s = '0'] = local;
  const asUtc = Date.UTC(+y!, +mo! - 1, +d!, +h, +mi, +s);
  if (!Number.isFinite(asUtc)) return NaN;
  // The zone's offset at that instant, found by formatting it there; twice,
  // so a time near a DST change settles on the offset in force then.
  const offset = (ms: number) => {
    try {
      const parts = new Intl.DateTimeFormat('en-US', {
        timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit',
      }).formatToParts(new Date(ms));
      const p = (t: string) => Number(parts.find((x) => x.type === t)?.value);
      return Date.UTC(p('year'), p('month') - 1, p('day'), p('hour'), p('minute'), p('second')) - ms;
    } catch {
      return 0;
    }
  };
  const first = asUtc - offset(asUtc);
  return asUtc - offset(first);
}
