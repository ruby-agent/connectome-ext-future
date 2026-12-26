import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, makeWorld, toolCall, type World } from '../helpers/world.js';

const worlds: World[] = [];
afterEach(async () => { while (worlds.length) { const w = worlds.pop()!; await w.stop(); cleanup(w); } });
const world = async (o: Parameters<typeof makeWorld>[0]) => { const w = await makeWorld(o); worlds.push(w); return w; };
const copies = (w: World) => w.rows().filter((r) => r.participant === 'system_context:future');
const add = (text: string, checkAt = '2099-01-01', probability = 0.7) =>
  toolCall('future--note', { action: 'add', type: 'prediction', text, probability, checkAt, basis: 'a plan' });
const NOTE = {};

describe('R1-4: owner only', () => {
  test('a fork is shown no list and may not change it', async () => {
    const w = await world({ config: NOTE, agents: ['prime', 'fork'], script: [add('Ships Friday'), 'ok'] });
    await w.say('note');
    const m = w.live.future!;
    expect(await m.gatherContext('fork')).toEqual([]);
    expect((await m.gatherContext('prime')).length).toBe(1);
    const r = await m.handleToolCall({ id: 'c', name: 'note', input: { action: 'resolve', id: 'P1', outcome: 'yes', note: 'n' }, callerAgentName: 'fork' });
    expect(r.success).toBe(false);
    expect(m.items()[0]!.status).toBe('open');
  });
});

describe('R1-5: undo', () => {
  test('undoing the turn that resolved a forecast reopens it and takes back its score', async () => {
    const w = await world({
      config: NOTE,
      script: [add('Ships Friday'), 'ok', toolCall('future--note', { action: 'resolve', id: 'P1', outcome: 'yes', note: 'it shipped' }), 'resolved'],
    });
    await w.say('note');
    await w.say('resolve');
    const m = w.live.future!;
    expect(m.items()[0]!.status).toBe('resolved');
    w.framework.undoLastTurn('prime');
    expect(m.items()[0]!.status).toBe('open');
    expect(m.render()).not.toContain('Calibration');
    w.framework.redo('prime');
    expect(m.items()[0]!.status).toBe('resolved');
  });
});

describe('R1-7: the placed list is kept current', () => {
  test('a later change is placed once the debounce has passed; nothing is placed while current', async () => {
    let now = new Date('2026-12-16T10:00:00Z');
    const w = await world({ config: { debounceMinutes: 10 }, script: [add('A'), 'ok', 'hi', add('B'), 'ok', 'hi', 'hi'] });
    const m = w.live.future!;
    (m as unknown as { now: () => Date }).now = () => now;
    await w.say('one'); // adds P1
    await w.say('two'); // first copy placed
    expect(copies(w)).toHaveLength(1);
    await w.say('three'); // adds P2 (within the debounce of the first copy's row time? row time is real time)
    const decision = m.decide('prime', new Date(Date.now()));
    expect(decision.reason).toBe('changed; waiting out the debounce');
    now = new Date(Date.now() + 11 * 60_000);
    await w.say('four');
    const last = copies(w).at(-1)!;
    expect(last.text).toContain('P2');
    const before = copies(w).length;
    await w.say('five');
    expect(copies(w).length).toBe(before); // current: nothing new
  });

  test('a check date reached is marked at once, debounce or not', async () => {
    const w = await world({ config: { debounceMinutes: 600, freezeDays: 0 }, script: [add('A', '2099-01-01'), 'ok', 'hi', 'hi'] });
    const m = w.live.future!;
    await w.say('one');
    await w.say('two');
    (m as unknown as { now: () => Date }).now = () => new Date('2099-01-02T00:00:00Z');
    await w.say('three');
    expect(copies(w).at(-1)!.text).toContain('P1 · 70% · check 2099-01-01: A — CHECK DATE REACHED');
  });

  test('when the last open item closes, a copy saying so supersedes the old list', async () => {
    const w = await world({
      config: { debounceMinutes: 600 },
      script: [toolCall('future--note', { action: 'add', type: 'todo', text: 'Write the notes' }), 'ok', 'hi',
        toolCall('future--note', { action: 'resolve', id: 'T1' }), 'done', 'hi'],
    });
    await w.say('one');
    await w.say('two');
    await w.say('three');
    await w.say('four');
    expect(copies(w).at(-1)!.text).toContain('Nothing is open now.');
  });
});

describe('R1-8: bounded, and no copy accumulates across a restart', () => {
  test('the list is capped and counts the rest', async () => {
    const w = await world({ config: { maxItems: 3, maxBlockChars: 600 } });
    const m = w.live.future!;
    for (let i = 0; i < 12; i++) {
      await m.handleToolCall({ id: `c${i}`, name: 'note', input: { action: 'add', type: 'todo', text: `Task number ${i} `.repeat(4) } });
    }
    const text = m.render()!;
    expect(text.length).toBeLessThanOrEqual(600);
    expect(text).toContain('…and 9 more open (future--note list).');
  });

  test('an unchanged list is not placed again after a restart', async () => {
    const first = await world({ config: NOTE, script: [add('A'), 'ok', 'hi'] });
    await first.say('one');
    await first.say('two');
    expect(copies(first)).toHaveLength(1);
    await first.stop();
    const second = await makeWorld({ config: NOTE, storePath: first.storePath, script: ['hi', 'hi'] });
    worlds.push(second);
    await second.say('three');
    await second.say('four');
    expect(copies(second)).toHaveLength(1);
  });
});

describe('R1-13: the scored statement is the one forecast', () => {
  test('changing text (past the typo window) or check date supersedes with a linked forecast', async () => {
    let now = new Date('2026-12-16T10:00:00Z');
    const w = await world({ config: NOTE });
    const m = w.live.future!;
    (m as unknown as { now: () => Date }).now = () => now;
    await m.handleToolCall({ id: 'a', name: 'note', input: { action: 'add', type: 'prediction', text: 'X ships', probability: 0.8, checkAt: '2027-03-01', basis: 'b' } });
    // Within the typo window: corrected in place.
    const fix = await m.handleToolCall({ id: 'b', name: 'note', input: { action: 'update', id: 'P1', text: 'X ship s' } });
    expect((fix.data as { item: { id: string } }).item.id).toBe('P1');
    now = new Date('2026-12-17T10:00:00Z');
    const noNote = await m.handleToolCall({ id: 'c', name: 'note', input: { action: 'update', id: 'P1', checkAt: '2027-04-01' } });
    expect(noNote.success).toBe(false);
    const moved = await m.handleToolCall({ id: 'd', name: 'note', input: { action: 'update', id: 'P1', checkAt: '2027-04-01', note: 'slipped' } });
    const item = (moved.data as { item: { id: string; supersedes: string; initialProbability: number } }).item;
    expect(item.id).toBe('P2');
    expect(item.supersedes).toBe('P1');
    const items = m.items();
    expect(items.find((i) => i.id === 'P1')!.status).toBe('superseded');
    expect(items.find((i) => i.id === 'P1')!.supersededBy).toBe('P2');
    // A probability change stays a revision of the same forecast; the score keeps the first.
    const p = await m.handleToolCall({ id: 'e', name: 'note', input: { action: 'update', id: 'P2', probability: 0.5 } });
    expect((p.data as { item: { id: string; initialProbability: number } }).item.initialProbability).toBe(0.8);
  });
});

describe('R1-16: gatherContext is a pure read', () => {
  test('gathers append nothing to the log or the store', async () => {
    const w = await world({ config: NOTE });
    const m = w.live.future!;
    await m.handleToolCall({ id: 'a', name: 'note', input: { action: 'add', type: 'todo', text: 'T' } });
    const rows = w.rows().length;
    const events = m.events().length;
    for (let i = 0; i < 3; i++) expect((await m.gatherContext('prime')).length).toBe(1);
    expect(w.rows().length).toBe(rows);
    expect(m.events().length).toBe(events);
  });
});

describe('R1-17: dates in the agent\'s time zone', () => {
  test('a date-only check date is that day\'s start where the agent is', async () => {
    const w = await world({ config: { timeZone: 'Asia/Tokyo', freezeDays: 0 } });
    const m = w.live.future!;
    (m as unknown as { now: () => Date }).now = () => new Date('2026-12-31T14:30:00Z'); // 23:30 in Tokyo on the 31st
    await m.handleToolCall({ id: 'a', name: 'note', input: { action: 'add', type: 'prediction', text: 'Y', probability: 0.5, checkAt: '2027-01-01', basis: 'b' } });
    expect(m.render()).not.toContain('CHECK DATE REACHED');
    (m as unknown as { now: () => Date }).now = () => new Date('2026-12-31T15:00:00Z'); // 00:00 on the 1st in Tokyo, still the 31st in UTC
    expect(m.render()).toContain('CHECK DATE REACHED');
  });
});

describe('R1-15: the panel is operator-only', () => {
  test('one main-area tab, "Future", with no observerScope, data only', async () => {
    const w = await world({ config: NOTE });
    expect(w.panels.map((p) => [p.id, p.label])).toEqual([['future', 'Future']]);
    expect((w.panels[0] as Record<string, unknown>).observerScope).toBeUndefined();
    const data = w.panels[0]!.snapshot({ agentName: 'prime' }) as { sections: Array<{ kind: string }> };
    expect(JSON.parse(JSON.stringify(data))).toEqual(data);
    expect(JSON.stringify(data)).toContain('Brier (first probability)');
  });

  test('without registerPanel (a host without extension panels) nothing is registered, one line says so, and the module runs', async () => {
    const warned: string[] = [];
    const warn = console.warn;
    console.warn = (...a: unknown[]) => { warned.push(a.join(' ')); };
    let w: World;
    try {
      w = await world({ config: NOTE, registerPanel: false, script: [add('Rain tomorrow'), 'ok'] });
    } finally {
      console.warn = warn;
    }
    expect(warned).toEqual(['[connectome-ext-future] this host has no extension panels (registerPanel); the Future tab is not shown']);
    expect(w.panels).toHaveLength(0);
    expect(w.live.panels).toEqual([]);
    await w.say('note it');
    expect(w.live.future!.items().map((i) => i.text)).toEqual(['Rain tomorrow']);
  });
});
