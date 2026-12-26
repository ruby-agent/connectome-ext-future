/**
 * FutureModule: the agent's forecasts and to-dos, as an extension module.
 *
 * Every action is an event appended to this module's log (it follows the
 * branch, as #785's did); an event carries the row of the tool call that
 * made it, so undoing that turn undoes it (R1-5). The list is shown as a
 * stored `afterUser` row of the owner's history (never a system block,
 * R1-19), with `metadata.source = { id: "future-list", revision }` (injection source marks).
 *
 * Kept current (R1-7) and bounded (R1-8), with gatherContext a pure read
 * (R1-16): the copy the list would have now is rendered from the log, and
 * compared with the newest copy in the owner's window. A new copy is
 * placed only when it differs, and no sooner than `debounceMinutes` after
 * that copy unless a check date has come since it or the list has emptied.
 * A copy compression has summarised doesn't count, so the list comes back
 * after a fold. Because the comparison reads the store, not memory, a
 * restart does not place an unchanged copy again.
 */
import type {
  EventResponse,
  Module,
  ModuleContext,
  ModuleContextInjection,
  ProcessEvent,
  ProcessState,
  ToolCall,
  ToolDefinition,
  ToolResult,
} from '@animalabs/agent-framework';
import type { FutureConfig } from '../config.js';
import { FUTURE_LOG, FUTURE_MODULE, FUTURE_NAMESPACE, LOG_TAG } from '../names.js';
import { HostLink } from '../shared/host.js';
import { anchorOf, Anchors, Owner, placedRows, type PlacedRow } from '../shared/owner.js';
import { errorText, shortHash, str } from '../shared/util.js';
import {
  calibrationOf,
  checkDateReached,
  dueIdsIn,
  EMPTY_LINE,
  nextId,
  parseFutureDate,
  reduceFuture,
  renderFutureList,
  type FutureEvent,
  type FutureItem,
  type FutureOutcome,
} from './model.js';

export const FUTURE_SOURCE_ID = 'future-list';

export interface FutureModuleOptions {
  config: FutureConfig;
  primaryAgent?: string;
  agents: string[];
  timeZone: string;
  now?: () => Date;
}

type Input = Record<string, unknown>;
class Refusal extends Error {}
const OUTCOMES: readonly FutureOutcome[] = ['yes', 'no', 'partial'];

export class FutureModule implements Module {
  readonly name = FUTURE_MODULE;
  readonly host: HostLink;
  readonly owner: Owner;
  private readonly cfg: FutureConfig;
  private readonly opts: FutureModuleOptions;
  private readonly now: () => Date;
  private ctx: ModuleContext | null = null;
  private readonly anchors = new Anchors();

  constructor(opts: FutureModuleOptions) {
    this.opts = opts;
    this.cfg = opts.config;
    this.now = opts.now ?? (() => new Date());
    this.host = new HostLink(opts.primaryAgent);
    this.owner = new Owner(this.host, opts.agents);
  }

  setFramework(framework: unknown): void {
    this.host.setFramework(framework);
  }

  get timeZone(): string {
    return this.opts.timeZone;
  }

  async start(ctx: ModuleContext): Promise<void> {
    this.ctx = ctx;
    ctx.registerLogState(FUTURE_LOG);
  }

  async stop(): Promise<void> {
    this.ctx = null;
  }

  /** The log on this branch, every event (an undone one too: ids are never reused). */
  private rawEvents(): FutureEvent[] {
    return this.ctx ? this.ctx.getLog<FutureEvent>(FUTURE_LOG) : [];
  }

  /** The events that stand: those of an undone turn left out (R1-5). */
  events(): FutureEvent[] {
    const ctx = this.ctx;
    if (!ctx) return [];
    const primary = this.owner.primary();
    return this.rawEvents().filter((e) => !this.anchors.undone(ctx, e.anchor, primary));
  }

  items(): FutureItem[] {
    return reduceFuture(this.events());
  }

  /** The text the list would be placed with now, or null when there has never been an item. */
  render(now: Date = this.now()): string | null {
    return renderFutureList(this.items(), now, { ...this.cfg, timeZone: this.opts.timeZone });
  }

  // -------------------------------------------------------------------------

  /**
   * Whether a new copy goes out at this gather, and why (for the panel):
   * the newest live copy, the text now, and the decision.
   */
  decide(agentName: string, now: Date = this.now()): { text: string | null; newest: PlacedRow | null; place: boolean; reason: string } {
    const ctx = this.ctx;
    if (!ctx) return { text: null, newest: null, place: false, reason: 'not running' };
    const text = this.render(now);
    const rows = placedRows(ctx, FUTURE_NAMESPACE, agentName).filter((r) => r.status !== 'undone' && r.status !== 'absent');
    const newest = rows.at(-1) ?? null;
    if (text === null) return { text, newest, place: false, reason: 'no items yet' };
    if (!newest) {
      const nothingOpen = text.includes(`\n${EMPTY_LINE}`);
      return { text, newest, place: !nothingOpen, reason: nothingOpen ? 'nothing open and nothing placed' : 'first copy' };
    }
    const folded = this.host.summarised(agentName, newest.id, newest.timestamp);
    if (newest.text === text && !folded) return { text, newest, place: false, reason: 'current' };
    if (folded) return { text, newest, place: true, reason: 'the last copy was summarised' };
    const dueNow = dueIdsIn(text);
    const dueThen = dueIdsIn(newest.text);
    const newlyDue = [...dueNow].some((id) => !dueThen.has(id));
    const emptied = text.includes(`\n${EMPTY_LINE}`) && !newest.text.includes(`\n${EMPTY_LINE}`);
    if (newlyDue) return { text, newest, place: true, reason: 'a check date came' };
    if (emptied) return { text, newest, place: true, reason: 'the list emptied' };
    const age = now.getTime() - newest.timestamp;
    if (age < this.cfg.debounceMinutes * 60_000) return { text, newest, place: false, reason: 'changed; waiting out the debounce' };
    return { text, newest, place: true, reason: 'changed' };
  }

  async gatherContext(agentName: string): Promise<ModuleContextInjection[]> {
    if (!this.ctx || !this.owner.owns(agentName)) return [];
    try {
      const d = this.decide(agentName);
      if (!d.place || !d.text) return [];
      return [{
        namespace: FUTURE_NAMESPACE,
        position: 'afterUser',
        content: [{ type: 'text', text: d.text }],
        metadata: { source: { id: FUTURE_SOURCE_ID, revision: shortHash(d.text) } },
      }];
    } catch (error) {
      console.error(`${LOG_TAG} couldn't place the future list: ${errorText(error)}`);
      return [];
    }
  }

  async onProcess(_event: ProcessEvent, _state: ProcessState): Promise<EventResponse> {
    return {};
  }

  // -------------------------------------------------------------------------
  // The tool

  getTools(): ToolDefinition[] {
    return [{
      name: 'note',
      description:
        'Your forecasts and to-dos. A short list of what is open is placed in your history when it changes. ' +
        'action "add": a forecast (type "prediction": text, probability 0–1, checkAt, basis) or a to-do (type "todo": text, due?). ' +
        '"update": a forecast\'s probability or basis, a to-do\'s text or due date; changing a forecast\'s text or check date ' +
        'closes it as superseded and adds a new linked forecast (scored on its own), except a typo fixed shortly after adding. ' +
        '"drop": give up an open item, with a note. "resolve": close a forecast with its outcome (yes, no or partial) and a ' +
        'note saying how you know, or a to-do as done. "list": everything, closed items and calibration included. ' +
        'Calibration scores yes/no outcomes by each forecast\'s first probability; partial is counted, not scored. Within a ' +
        `few days of its check date a forecast can't be changed or superseded; once the date has come it can only be resolved. ` +
        `Dates without an offset are read in ${this.opts.timeZone}.`,
      inputSchema: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['add', 'update', 'drop', 'resolve', 'list'] },
          id: { type: 'string', description: 'The item (P1, T1, …), for update, drop and resolve.' },
          type: { type: 'string', enum: ['prediction', 'todo'], description: 'For add.' },
          text: { type: 'string' },
          probability: { type: 'number', description: 'A forecast\'s probability, 0–1.' },
          checkAt: { type: 'string', description: 'A forecast\'s check date: YYYY-MM-DD, a local time, or an ISO time.' },
          basis: { type: 'string', description: 'What a forecast rests on.' },
          due: { type: 'string', description: 'A to-do\'s due date (optional).' },
          outcome: { type: 'string', enum: ['yes', 'no', 'partial'] },
          note: { type: 'string', description: 'Why: required for drop, for resolving a forecast, and for superseding one.' },
        },
        required: ['action'],
      },
    }];
  }

  async handleToolCall(call: ToolCall): Promise<ToolResult> {
    if (call.name !== 'note') return { success: false, isError: true, error: `No tool ${FUTURE_MODULE}--${call.name}.` };
    const ctx = this.ctx;
    if (!ctx) return { success: false, isError: true, error: 'The future module is not running, so nothing changed.' };
    const refusal = this.owner.refusal(call);
    if (refusal) return { success: false, isError: true, error: `Nothing changed: ${refusal}.` };
    const input = (call.input ?? {}) as Input;
    const anchor = input.action === 'list' ? undefined : anchorOf(call);
    try {
      switch (input.action) {
        case 'add': return this.ok(this.add(input, anchor));
        case 'update': return this.ok(this.update(input, anchor));
        case 'drop': return this.ok(this.drop(input, anchor));
        case 'resolve': return this.ok(this.resolve(input, anchor));
        case 'list': {
          const items = this.items();
          return { success: true, data: { items, calibration: calibrationOf(items, this.now(), this.opts.timeZone), timeZone: this.opts.timeZone } };
        }
        default:
          throw new Refusal('"action" is one of add, update, drop, resolve, list.');
      }
    } catch (error) {
      if (error instanceof Refusal) return { success: false, isError: true, error: `Nothing changed: ${error.message}` };
      throw error;
    }
  }

  private ok(item: FutureItem): ToolResult {
    return { success: true, data: { item, note: 'Saved. The list in your history shows it from a coming turn.' } };
  }

  private append(event: FutureEvent): void {
    this.ctx!.appendToLog(FUTURE_LOG, event);
  }

  private find(id: string): FutureItem {
    const item = this.items().find((i) => i.id === id);
    if (!item) throw new Refusal(`there's no item ${id}.`);
    return item;
  }

  private openItem(input: Input): FutureItem {
    const id = str(input.id);
    if (!id) throw new Refusal('"id" is required.');
    const item = this.items().find((i) => i.id === id);
    if (!item) throw new Refusal(`there's no item ${JSON.stringify(id)}; "list" shows them.`);
    if (item.status !== 'open') throw new Refusal(`${item.id} is already ${item.status}.`);
    return item;
  }

  private date(value: unknown, name: string): string {
    const v = str(value);
    if (!v || parseFutureDate(v, this.opts.timeZone) === null) throw new Refusal(`"${name}" is a date (YYYY-MM-DD, a local time, or an ISO time).`);
    return v;
  }

  private frozen(item: FutureItem, now: Date): boolean {
    const checkMs = parseFutureDate(item.checkAt, this.opts.timeZone);
    return checkMs !== null && now.getTime() >= checkMs - this.cfg.freezeDays * 86_400_000;
  }

  private add(input: Input, anchor: string | undefined, supersedes?: FutureItem): FutureItem {
    const now = this.now();
    const at = now.toISOString();
    const text = str(input.text);
    if (!text) throw new Refusal('"text" is required.');
    if (input.type === 'prediction') {
      const probability = prob(input.probability);
      const checkAt = this.date(input.checkAt, 'checkAt');
      if (parseFutureDate(checkAt, this.opts.timeZone)! <= now.getTime()) throw new Refusal('a forecast\'s "checkAt" must be in the future.');
      const basis = str(input.basis);
      if (!basis) throw new Refusal('a forecast needs its "basis".');
      const id = nextId('P', this.rawEvents());
      this.append({ op: 'add', at, item: { id, type: 'prediction', text, probability, checkAt, basis, ...(supersedes ? { supersedes: supersedes.id } : {}) }, ...(anchor ? { anchor } : {}) });
      return this.find(id);
    }
    if (input.type === 'todo') {
      const due = input.due === undefined ? undefined : this.date(input.due, 'due');
      const id = nextId('T', this.rawEvents());
      this.append({ op: 'add', at, item: { id, type: 'todo', text, ...(due ? { due } : {}) }, ...(anchor ? { anchor } : {}) });
      return this.find(id);
    }
    throw new Refusal('"type" is "prediction" or "todo".');
  }

  private update(input: Input, anchor: string | undefined): FutureItem {
    const item = this.openItem(input);
    const now = this.now();
    if (checkDateReached(item, now, this.opts.timeZone)) {
      throw new Refusal(`${item.id}'s check date (${item.checkAt}) has come: resolve it with its outcome, and add a new forecast if you see it differently now.`);
    }
    const allowed = item.type === 'prediction' ? ['text', 'probability', 'checkAt', 'basis'] : ['text', 'due'];
    const stray = ['text', 'probability', 'checkAt', 'basis', 'due'].filter((k) => input[k] !== undefined && !allowed.includes(k));
    if (stray.length) throw new Refusal(`a ${item.type} has no ${stray.map((k) => `"${k}"`).join(', ')}.`);
    const changes: Record<string, { from: unknown; to: unknown }> = {};
    for (const k of allowed) {
      if (input[k] === undefined) continue;
      const to = k === 'probability' ? prob(input[k]) : k === 'checkAt' || k === 'due' ? this.date(input[k], k) : str(input[k]);
      if (to === undefined) throw new Refusal(`"${k}" can't be blank.`);
      const from = (item as unknown as Record<string, unknown>)[k];
      if (from !== to) changes[k] = { from, to };
    }
    if (Object.keys(changes).length === 0) throw new Refusal('the update changes nothing.');
    const note = str(input.note);
    if (item.type === 'prediction') {
      const typoWindow = now.getTime() - Date.parse(item.createdAt) <= this.cfg.typoMinutes * 60_000;
      const statement = ('text' in changes && !typoWindow) || 'checkAt' in changes;
      if (this.frozen(item, now)) {
        const allowedNear = Object.keys(changes).every((k) => k === 'basis' || (k === 'text' && typoWindow));
        if (!allowedNear) {
          throw new Refusal(`${item.id}'s check date (${item.checkAt}) is ${this.cfg.freezeDays} days away or less, so only its basis can change` +
            `${this.cfg.typoMinutes > 0 ? ` (and its text within ${this.cfg.typoMinutes} min of adding it)` : ''}: resolve it when the date comes.`);
        }
      }
      if (statement) {
        // R1-13: a new statement is a new forecast, linked, scored on its own.
        if (!note) throw new Refusal('changing a forecast\'s text or check date supersedes it with a new forecast: give a "note" saying why.');
        const next = this.add({
          type: 'prediction',
          text: (changes.text?.to as string | undefined) ?? item.text,
          probability: (changes.probability?.to as number | undefined) ?? item.probability,
          checkAt: (changes.checkAt?.to as string | undefined) ?? item.checkAt,
          basis: (changes.basis?.to as string | undefined) ?? item.basis,
        }, anchor, item);
        this.append({ op: 'supersede', at: now.toISOString(), id: item.id, by: next.id, note, ...(anchor ? { anchor } : {}) });
        return this.find(next.id);
      }
    }
    this.append({ op: 'update', at: now.toISOString(), id: item.id, changes, ...(note ? { note } : {}), ...(anchor ? { anchor } : {}) });
    return this.find(item.id);
  }

  private drop(input: Input, anchor: string | undefined): FutureItem {
    const item = this.openItem(input);
    if (checkDateReached(item, this.now(), this.opts.timeZone)) {
      throw new Refusal(`${item.id}'s check date (${item.checkAt}) has come, so it can't be dropped: resolve it with its outcome.`);
    }
    const note = str(input.note);
    if (!note) throw new Refusal('"note" is required: say why it is dropped.');
    this.append({ op: 'drop', at: this.now().toISOString(), id: item.id, note, ...(anchor ? { anchor } : {}) });
    return this.find(item.id);
  }

  private resolve(input: Input, anchor: string | undefined): FutureItem {
    const item = this.openItem(input);
    const note = str(input.note);
    const at = this.now().toISOString();
    if (item.type === 'prediction') {
      if (!OUTCOMES.includes(input.outcome as FutureOutcome)) throw new Refusal('resolving a forecast needs its "outcome": yes, no or partial.');
      if (!note) throw new Refusal('resolving a forecast needs a "note": how you know the outcome.');
      this.append({ op: 'resolve', at, id: item.id, outcome: input.outcome as FutureOutcome, note, ...(anchor ? { anchor } : {}) });
      return this.find(item.id);
    }
    if (input.outcome !== undefined) throw new Refusal('a to-do is resolved as done, without an "outcome".');
    this.append({ op: 'resolve', at, id: item.id, ...(note ? { note } : {}), ...(anchor ? { anchor } : {}) });
    return this.find(item.id);
  }
}

function prob(v: unknown): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 1) throw new Refusal('"probability" is a number from 0 to 1.');
  return v;
}
