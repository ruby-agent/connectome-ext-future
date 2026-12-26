import { describe, expect, test } from 'bun:test';
import { calibrationOf, parseFutureDate, reduceFuture, renderFutureList, type FutureEvent } from '../../src/future/model.js';

const add = (id: string, p: number): FutureEvent => ({ op: 'add', at: '2026-01-01T00:00:00Z', item: { id, type: 'prediction', text: id, probability: p, checkAt: '2026-02-01', basis: 'b' } });
const resolve = (id: string, outcome: 'yes' | 'no' | 'partial'): FutureEvent => ({ op: 'resolve', at: '2026-02-02T00:00:00Z', id, outcome, note: 'n' });

describe('R1-13: scoring', () => {
  test('a constant 50% scores 0.25 whatever the outcomes, partial included', () => {
    const items = reduceFuture([add('P1', 0.5), add('P2', 0.5), add('P3', 0.5), resolve('P1', 'yes'), resolve('P2', 'no'), resolve('P3', 'partial')]);
    const c = calibrationOf(items);
    expect(c.brier).toBe(0.25);
    expect(c.scored).toBe(2);
    expect(c.outcomes.partial).toBe(1);
  });

  test('the score uses the first probability; superseded forecasts are counted apart', () => {
    const items = reduceFuture([
      add('P1', 0.9),
      { op: 'update', at: '2026-01-02T00:00:00Z', id: 'P1', changes: { probability: { from: 0.9, to: 0.1 } } },
      resolve('P1', 'no'),
      add('P2', 0.6),
      { op: 'supersede', at: '2026-01-03T00:00:00Z', id: 'P2', by: 'P3', note: 'n' },
    ]);
    const c = calibrationOf(items);
    expect(c.brier).toBe(0.81);
    expect(c.brierLatest).toBe(0.01);
    expect(c.superseded).toBe(1);
  });
});

describe('R1-17: dates', () => {
  test('date-only is the start of the day in the zone', () => {
    expect(new Date(parseFutureDate('2027-01-01', 'Asia/Tokyo')!).toISOString()).toBe('2026-12-31T15:00:00.000Z');
    expect(new Date(parseFutureDate('2027-07-01', 'Europe/Berlin')!).toISOString()).toBe('2027-06-30T22:00:00.000Z');
    expect(new Date(parseFutureDate('2027-01-01T09:00:00Z', 'Asia/Tokyo')!).toISOString()).toBe('2027-01-01T09:00:00.000Z');
    expect(parseFutureDate('soon')).toBeNull();
  });
});

describe('R1-8 / R1-19: the rendered list', () => {
  test('stable text, no timestamps of its own, capped', () => {
    const events: FutureEvent[] = Array.from({ length: 30 }, (_, i) => ({ op: 'add', at: '2026-01-01T00:00:00Z', item: { id: `T${i + 1}`, type: 'todo', text: `todo ${i} `.repeat(10) } }));
    const opts = { header: '# Future', maxBlockChars: 800, maxItems: 8, timeZone: 'UTC' };
    const a = renderFutureList(reduceFuture(events), new Date('2026-03-01T00:00:00Z'), opts)!;
    const b = renderFutureList(reduceFuture(events), new Date('2026-03-05T00:00:00Z'), opts)!;
    expect(a).toBe(b);
    expect(a.length).toBeLessThanOrEqual(800);
    expect(a).toMatch(/…and \d+ more open/);
    expect(a.toLowerCase()).not.toContain('system');
  });
});
