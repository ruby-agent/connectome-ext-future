/**
 * The future list's data: events in the future module's log reduce to
 * items; calibration is computed from them; the placed copy is rendered
 * from them. Pure.
 *
 * Fixed against connectome-host#785:
 *  - R1-13: a forecast's statement can't drift under its score. Changing its
 *    text or check date (past the typo window) closes it as superseded and
 *    adds a linked new forecast; calibration scores each statement by the
 *    probability it was first given. `partial` is counted, not scored, so a
 *    constant 50% scores 0.25 as the list says.
 *  - R1-8: the rendered list is capped (maxBlockChars, maxItems), due items
 *    first, the rest counted.
 *  - R1-17: a date-only check date is the start of that day in the agent's
 *    time zone, not UTC.
 */
import { zonedTime } from '../shared/util.js';

export type FutureItemType = 'prediction' | 'todo';
export type FutureStatus = 'open' | 'dropped' | 'resolved' | 'superseded';
export type FutureOutcome = 'yes' | 'no' | 'partial';

export interface FutureRevision {
  at: string;
  changes: Record<string, { from: unknown; to: unknown }>;
  note?: string;
}

export interface FutureItem {
  id: string;
  type: FutureItemType;
  text: string;
  probability?: number;
  initialProbability?: number;
  checkAt?: string;
  basis?: string;
  due?: string;
  status: FutureStatus;
  outcome?: FutureOutcome;
  note?: string;
  /** The forecast this one replaced (R1-13). */
  supersedes?: string;
  /** The forecast that replaced this one. */
  supersededBy?: string;
  createdAt: string;
  updatedAt: string;
  resolvedAt?: string;
  revisions: FutureRevision[];
}

type AddedItem = Pick<FutureItem, 'id' | 'type' | 'text' | 'probability' | 'checkAt' | 'basis' | 'due' | 'supersedes'>;

/** One event of the future log. `anchor`: the id of the tool call that made it (undone with its turn, R1-5). */
export type FutureEvent =
  | { op: 'add'; at: string; item: AddedItem; anchor?: string }
  | { op: 'update'; at: string; id: string; changes: Record<string, { from: unknown; to: unknown }>; note?: string; anchor?: string }
  | { op: 'drop'; at: string; id: string; note: string; anchor?: string }
  | { op: 'supersede'; at: string; id: string; by: string; note: string; anchor?: string }
  | { op: 'resolve'; at: string; id: string; outcome?: FutureOutcome; note?: string; anchor?: string };

/** A date the tool takes: YYYY-MM-DD (the start of that day in `timeZone`), a local time, or an ISO time with an offset. */
export function parseFutureDate(value: unknown, timeZone = 'UTC'): number | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const ms = zonedTime(value, timeZone);
  return Number.isFinite(ms) ? ms : null;
}

export function checkDateReached(item: FutureItem, now: Date, timeZone = 'UTC'): boolean {
  if (item.type !== 'prediction' || !item.checkAt || item.status !== 'open') return false;
  const at = parseFutureDate(item.checkAt, timeZone);
  return at !== null && now.getTime() >= at;
}

export function reduceFuture(events: readonly FutureEvent[]): FutureItem[] {
  const items = new Map<string, FutureItem>();
  for (const e of events) {
    if (!e || typeof e !== 'object') continue;
    if (e.op === 'add') {
      items.set(e.item.id, {
        ...e.item,
        ...(e.item.probability !== undefined ? { initialProbability: e.item.probability } : {}),
        status: 'open', createdAt: e.at, updatedAt: e.at, revisions: [],
      });
      continue;
    }
    const item = items.get(e.id);
    if (!item) continue;
    item.updatedAt = e.at;
    if (e.op === 'update') {
      for (const [k, { to }] of Object.entries(e.changes)) (item as unknown as Record<string, unknown>)[k] = to;
      item.revisions.push({ at: e.at, changes: e.changes, ...(e.note ? { note: e.note } : {}) });
    } else if (e.op === 'drop') {
      item.status = 'dropped';
      item.note = e.note;
    } else if (e.op === 'supersede') {
      item.status = 'superseded';
      item.supersededBy = e.by;
      item.note = e.note;
    } else if (e.op === 'resolve') {
      item.status = 'resolved';
      item.resolvedAt = e.at;
      if (e.outcome) item.outcome = e.outcome;
      if (e.note) item.note = e.note;
    }
  }
  return [...items.values()];
}

export interface Calibration {
  /** Forecasts resolved yes or no: what is scored. */
  scored: number;
  /** Mean squared error of the first-given probabilities against yes (1) / no (0); null with none scored. */
  brier: number | null;
  /** The same by the probabilities as last updated. */
  brierLatest: number | null;
  outcomes: Record<FutureOutcome, number>;
  bands: Array<{ band: string; count: number; meanProbability: number; meanOutcome: number }>;
  dropped: number;
  superseded: number;
  overdue: number;
}

const round = (v: number, digits = 3) => Math.round(v * 10 ** digits) / 10 ** digits;

export function calibrationOf(items: readonly FutureItem[], now?: Date, timeZone = 'UTC'): Calibration {
  const forecasts = items.filter((i) => i.type === 'prediction');
  const outcomes: Record<FutureOutcome, number> = { yes: 0, no: 0, partial: 0 };
  for (const i of forecasts) if (i.status === 'resolved' && i.outcome) outcomes[i.outcome]++;
  const scored = forecasts.filter((i) => i.status === 'resolved' && (i.outcome === 'yes' || i.outcome === 'no') && typeof i.probability === 'number');
  let sq = 0;
  let sqLatest = 0;
  const bands = new Map<number, { n: number; p: number; o: number }>();
  for (const i of scored) {
    const o = i.outcome === 'yes' ? 1 : 0;
    const first = i.initialProbability ?? i.probability!;
    sq += (first - o) ** 2;
    sqLatest += (i.probability! - o) ** 2;
    const b = Math.min(4, Math.floor(first * 5));
    const acc = bands.get(b) ?? { n: 0, p: 0, o: 0 };
    acc.n++; acc.p += first; acc.o += o;
    bands.set(b, acc);
  }
  return {
    scored: scored.length,
    brier: scored.length ? round(sq / scored.length) : null,
    brierLatest: scored.length ? round(sqLatest / scored.length) : null,
    outcomes,
    bands: [...bands.entries()].sort(([a], [b]) => a - b).map(([b, acc]) => ({
      band: `${b * 20}–${b * 20 + 20}%`, count: acc.n, meanProbability: round(acc.p / acc.n), meanOutcome: round(acc.o / acc.n),
    })),
    dropped: forecasts.filter((i) => i.status === 'dropped').length,
    superseded: forecasts.filter((i) => i.status === 'superseded').length,
    overdue: now ? forecasts.filter((i) => checkDateReached(i, now, timeZone)).length : 0,
  };
}

export interface RenderOptions {
  header: string;
  maxBlockChars: number;
  maxItems: number;
  timeZone: string;
}

/** The line every placed copy ends a due item with: how a reader of the copy tells it was marked due. */
export const DUE_MARK = 'CHECK DATE REACHED: resolve it (yes / no / partial)';
export const EMPTY_LINE = 'Nothing is open now.';

const clip = (text: string, max: number) => (text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`);

/**
 * The placed list: due forecasts first, then the other open forecasts by
 * check date, then to-dos, within maxItems and maxBlockChars, the rest
 * counted; one calibration line. Null only when the log never held an item.
 * With nothing open it says so (the superseding state, R1-7), so the copy
 * an agent reads last is never a stale list. It depends on the items and
 * on which check dates have come, nothing else, so an unchanged list
 * renders the same text.
 */
export function renderFutureList(items: readonly FutureItem[], now: Date, opts: RenderOptions): string | null {
  if (items.length === 0) return null;
  const open = items.filter((i) => i.status === 'open');
  const at = (i: FutureItem) => parseFutureDate(i.checkAt ?? i.due, opts.timeZone) ?? Number.MAX_SAFE_INTEGER;
  const due = open.filter((i) => checkDateReached(i, now, opts.timeZone)).sort((a, b) => at(a) - at(b));
  const forecasts = open.filter((i) => i.type === 'prediction' && !due.includes(i)).sort((a, b) => at(a) - at(b));
  const todos = open.filter((i) => i.type === 'todo').sort((a, b) => at(a) - at(b));
  const cal = calibrationOf(items, now, opts.timeZone);
  const lineOf = (i: FutureItem) => i.type === 'prediction'
    ? `- ${i.id} · ${Math.round((i.probability ?? 0) * 100)}% · check ${i.checkAt}: ${clip(i.text, 200)}${due.includes(i) ? ` — ${DUE_MARK}` : ''}`
    : `- ${i.id}: ${clip(i.text, 200)}${i.due ? ` (due ${i.due})` : ''}`;
  const head = [
    opts.header.trim(),
    'Your forecasts and to-dos (future--note adds, updates, resolves and lists them; "list" shows bases and closed items).',
  ];
  const tail: string[] = [];
  if (cal.scored > 0) {
    tail.push(`Calibration: ${cal.scored} scored, Brier ${cal.brier} by first-given probabilities (0 is perfect; always 50% scores 0.25; partial outcomes are counted, not scored).`);
  }
  const sections: Array<{ title: string; items: FutureItem[] }> = [
    { title: 'Check date reached:', items: due },
    { title: 'Open forecasts:', items: forecasts },
    { title: 'Open to-dos:', items: todos },
  ];
  const body: string[] = [];
  let shown = 0;
  let left = open.length;
  const size = () => [...head, ...body, ...tail].join('\n').length;
  for (const s of sections) {
    if (!s.items.length) continue;
    const title = s.title;
    let titled = false;
    for (const i of s.items) {
      const line = lineOf(i);
      const extra = (titled ? 0 : title.length + 2) + line.length + 1 + 60;
      if (shown >= opts.maxItems || size() + extra > opts.maxBlockChars) break;
      if (!titled) { body.push('', title); titled = true; }
      body.push(line);
      shown++;
      left--;
    }
  }
  if (open.length === 0) body.push('', EMPTY_LINE);
  else if (left > 0) body.push('', `…and ${left} more open (future--note list).`);
  const out = [...head, ...body, ...(tail.length ? ['', ...tail] : [])].join('\n');
  return out.length <= opts.maxBlockChars ? out : `${out.slice(0, opts.maxBlockChars - 1)}…`;
}

/** The ids a placed copy marks due. */
export function dueIdsIn(text: string): Set<string> {
  const ids = new Set<string>();
  for (const line of text.split('\n')) {
    const m = /^- (\S+) · .* — CHECK DATE REACHED/.exec(line);
    if (m) ids.add(m[1]!);
  }
  return ids;
}

/** One past the highest id of a prefix any add gave (a rolled-back id is never reused on this branch's log). */
export function nextId(prefix: 'P' | 'T', events: readonly FutureEvent[]): string {
  let max = 0;
  for (const e of events) {
    if (e?.op !== 'add') continue;
    const m = new RegExp(`^${prefix}(\\d+)$`).exec(e.item.id);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `${prefix}${max + 1}`;
}
