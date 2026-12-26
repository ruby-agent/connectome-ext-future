import { describe, expect, test } from 'bun:test';
import { parseConfig } from '../../src/config.js';
import { register } from '../../src/index.js';

describe('config', () => {
  test('defaults: the list capped at 1500 chars / 8 items, debounce 10 min, panel on', () => {
    const c = parseConfig({});
    expect(c.future).toEqual({ header: '# Future: open forecasts and to-dos', maxBlockChars: 1500, maxItems: 8, debounceMinutes: 10, freezeDays: 3, typoMinutes: 30 });
    expect(c.panel).toBe(true);
    expect(c.agents).toEqual([]);
  });

  test('dropped options are refused by name', () => {
    expect(() => parseConfig({ staleAfterMs: 1 })).toThrow(/^config\.staleAfterMs: .*kept current/);
    expect(() => parseConfig({ minRebuildMs: 1 })).toThrow(/debounceMinutes/);
  });

  test('the combined package\'s nested "future" / "dreams" blocks are refused with a pointer', () => {
    expect(() => parseConfig({ future: { debounceMinutes: 0 } })).toThrow(/^config\.future: .*top of this extension's config/);
    expect(() => parseConfig({ dreams: false })).toThrow(/connectome-ext-dreams/);
  });

  test('unknown keys, bad numbers and bad time zones are refused, and register refuses with them', () => {
    expect(() => parseConfig({ maxItem: 3 })).toThrow(/^config\.maxItem: is not an option/);
    expect(() => parseConfig({ maxBlockChars: 10 })).toThrow(/^config\.maxBlockChars: must be a number from 300 to 20000/);
    expect(() => parseConfig({ timeZone: 'Mars/Olympus' })).toThrow(/not a time zone/);
    expect(() => register({ registerModule() {} }, { debounceMinutes: -1 })).toThrow(/debounceMinutes/);
  });
});
