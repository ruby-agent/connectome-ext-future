/**
 * The Future panel (S3: ExtensionApi.registerPanel, when the host has it),
 * shown as a main-area tab.
 * Data only: key/value, table and card sections the host draws with its one
 * generic component. Operator-only: no `observerScope` is set, so an
 * observer never reads it (R1-15), whatever scopes it holds.
 */
import { calibrationOf, checkDateReached } from './future/model.js';
import type { FutureModule } from './future/module.js';

type Value = string | number | boolean | null;
export type Section =
  | { kind: 'key-value'; title?: string; items: Array<{ key: string; value: Value }> }
  | { kind: 'table'; title?: string; columns: string[]; rows: Value[][] }
  | { kind: 'card'; title: string; subtitle?: string; body?: string; fields?: Array<{ key: string; value: Value }> };
export interface PanelData { sections: Section[] }

const kv = (title: string, o: Record<string, Value>): Section => ({ kind: 'key-value', title, items: Object.entries(o).map(([key, value]) => ({ key, value })) });

export function futurePanel(module: FutureModule | null, agentName?: string): PanelData {
  if (!module) return { sections: [{ kind: 'key-value', title: 'Future', items: [{ key: 'running', value: false }] }] };
  const now = new Date();
  const items = module.items();
  const tz = module.timeZone;
  const cal = calibrationOf(items, now, tz);
  const owner = module.owner.primary();
  const decision = owner ? module.decide(agentName && module.owner.owns(agentName) ? agentName : owner, now) : null;
  const open = items.filter((i) => i.status === 'open');
  return {
    sections: [
      kv('Calibration', {
        scored: cal.scored,
        'Brier (first probability)': cal.brier,
        'Brier (last probability)': cal.brierLatest,
        yes: cal.outcomes.yes,
        no: cal.outcomes.no,
        'partial (not scored)': cal.outcomes.partial,
        dropped: cal.dropped,
        superseded: cal.superseded,
        overdue: cal.overdue,
      }),
      kv('Placed list', {
        owner: owner ?? null,
        'time zone': tz,
        'newest copy': decision?.newest ? new Date(decision.newest.timestamp).toISOString() : null,
        'next gather places a copy': decision?.place ?? false,
        why: decision?.reason ?? null,
        chars: decision?.text?.length ?? 0,
      }),
      {
        kind: 'table',
        title: 'Open forecasts',
        columns: ['id', 'probability', 'first probability', 'check', 'due now', 'text', 'basis', 'supersedes'],
        rows: open.filter((i) => i.type === 'prediction').map((i) => [
          i.id, i.probability ?? null, i.initialProbability ?? null, i.checkAt ?? null, checkDateReached(i, now, tz), i.text, i.basis ?? null, i.supersedes ?? null,
        ]),
      },
      {
        kind: 'table',
        title: 'Open to-dos',
        columns: ['id', 'due', 'text'],
        rows: open.filter((i) => i.type === 'todo').map((i) => [i.id, i.due ?? null, i.text]),
      },
      {
        kind: 'table',
        title: 'Calibration bands (yes/no outcomes)',
        columns: ['band', 'count', 'mean probability', 'mean outcome'],
        rows: cal.bands.map((b) => [b.band, b.count, b.meanProbability, b.meanOutcome]),
      },
      {
        kind: 'table',
        title: 'Closed',
        columns: ['id', 'type', 'status', 'outcome', 'first probability', 'closed', 'text', 'note'],
        rows: items.filter((i) => i.status !== 'open').reverse().slice(0, 100).map((i) => [
          i.id, i.type, i.status, i.outcome ?? null, i.initialProbability ?? null, i.resolvedAt ?? i.updatedAt, i.text, i.note ?? null,
        ]),
      },
    ],
  };
}
