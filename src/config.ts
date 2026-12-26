/**
 * The extension's config (the recipe's `extensions.<name>.config`, flat:
 * the owner options and the list options side by side), read and checked
 * inside `register`, so a mistake refuses the host's start with the
 * extension's name on it. Unknown keys are refused too: a misspelt option
 * silently ignored is how a setting ends up off.
 */
import { isTimeZone } from './shared/util.js';

export interface FutureConfig {
  header: string;
  /** The placed list's size cap (R1-8). Default 1500. */
  maxBlockChars: number;
  /** At most this many open items listed; the rest counted. Default 8. */
  maxItems: number;
  /** A new copy no sooner than this after the last placed one, unless something fell due or the list emptied (R1-7). Default 10. */
  debounceMinutes: number;
  freezeDays: number;
  /** A forecast's text can be corrected in place this long after it was added, even inside the freeze window (R1-17). Default 30. */
  typoMinutes: number;
}

export interface ExtensionConfig {
  primaryAgent?: string;
  agents: string[];
  timeZone?: string;
  panel: boolean;
  future: FutureConfig;
}

type Obj = Record<string, unknown>;

class ConfigError extends Error {}

const fail = (path: string, why: string): never => {
  throw new ConfigError(`config${path ? `.${path}` : ''}: ${why}`);
};

function object(v: unknown, path: string): Obj {
  if (!v || typeof v !== 'object' || Array.isArray(v)) fail(path, 'must be an object');
  return v as Obj;
}

function only(o: Obj, keys: readonly string[], dropped: Record<string, string> = {}): void {
  for (const k of Object.keys(o)) {
    if (dropped[k]) fail(k, dropped[k]!);
    if (!keys.includes(k)) fail(k, `is not an option (options: ${keys.join(', ')})`);
  }
}

const num = (o: Obj, k: string, def: number, min = 0, max = Number.MAX_SAFE_INTEGER): number => {
  const v = o[k];
  if (v === undefined) return def;
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) fail(k, `must be a number from ${min} to ${max}`);
  return v as number;
};
const text = (o: Obj, k: string): string | undefined => {
  const v = o[k];
  if (v === undefined) return undefined;
  if (typeof v !== 'string' || !v.trim()) fail(k, 'must be a non-empty string');
  return (v as string).trim();
};
const bool = (o: Obj, k: string, def: boolean): boolean => {
  const v = o[k];
  if (v === undefined) return def;
  if (typeof v !== 'boolean') fail(k, 'must be true or false');
  return v as boolean;
};
const strings = (o: Obj, k: string): string[] | undefined => {
  const v = o[k];
  if (v === undefined) return undefined;
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string' || !x.trim())) fail(k, 'must be a list of non-empty strings');
  return (v as string[]).map((x) => x.trim());
};

const TOP_KEYS = ['primaryAgent', 'agents', 'timeZone', 'panel'] as const;
const FUTURE_KEYS = ['header', 'maxBlockChars', 'maxItems', 'debounceMinutes', 'freezeDays', 'typoMinutes'] as const;
const DROPPED: Record<string, string> = {
  minRebuildMs: 'was replaced by "debounceMinutes": the list is kept current from its log (R1-7)',
  staleAfterMs: 'was dropped: the list is kept current from its log (R1-7)',
  missCluster: 'was dropped: the list is kept current from its log (R1-7)',
  future: 'is gone: the list options are at the top of this extension\'s config now (debounceMinutes, maxItems, …)',
  dreams: 'is a separate extension now: @ruby-agent/connectome-ext-dreams, under its own key in "extensions"',
};

export const DEFAULT_FUTURE_HEADER = '# Future: open forecasts and to-dos';

/** The extension's config, checked. */
export function parseConfig(raw: unknown): ExtensionConfig {
  const o = raw === undefined || raw === null ? {} : object(raw, '');
  only(o, [...TOP_KEYS, ...FUTURE_KEYS], DROPPED);
  const timeZone = text(o, 'timeZone');
  if (timeZone && !isTimeZone(timeZone)) fail('timeZone', `"${timeZone}" is not a time zone`);
  return {
    ...(text(o, 'primaryAgent') ? { primaryAgent: text(o, 'primaryAgent') } : {}),
    agents: strings(o, 'agents') ?? [],
    ...(timeZone ? { timeZone } : {}),
    panel: bool(o, 'panel', true),
    future: {
      header: text(o, 'header') ?? DEFAULT_FUTURE_HEADER,
      maxBlockChars: num(o, 'maxBlockChars', 1500, 300, 20000),
      maxItems: num(o, 'maxItems', 8, 1, 100),
      debounceMinutes: num(o, 'debounceMinutes', 10, 0),
      freezeDays: num(o, 'freezeDays', 3, 0),
      typoMinutes: num(o, 'typoMinutes', 30, 0),
    },
  };
}

export { ConfigError };
