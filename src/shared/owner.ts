/**
 * Whose list this is (R1-4), and how an event follows an undo
 * (R1-5).
 *
 * Ownership: the primary agent's, plus any agent the extension config names
 * in `agents`. Only those are shown the placed list (gatherContext) and may
 * call the mutating tools; a conversation fork, a subagent or the
 * subconscious gets neither unless the recipe names it.
 *
 * Undo: agent-framework's undo moves no branch; it retracts the turn's rows
 * from the agent's window, its own rows as `undone`
 * (ModuleContext.windowStatusOf). A record made by a tool call keeps that
 * call's id (its anchor), which readers resolve to the row holding the
 * call's tool_use (Anchors). Readers of the log
 * leave out a record whose anchor reads `undone`, so undoing the turn
 * undoes the record, and a redo (the rows presented again) brings it back.
 * No seam is needed beyond windowStatusOf; on a framework without it, or
 * for an event with no anchor (a call with no id), the event is durable.
 */
import type { ModuleContext, ToolCall } from '@animalabs/agent-framework';
import * as agentFramework from '@animalabs/agent-framework';
import { rowText } from './util.js';
import type { HostLink } from './host.js';

export class Owner {
  constructor(private readonly host: HostLink, private readonly extra: readonly string[] = []) {}

  primary(): string | undefined {
    return this.host.primary();
  }

  /** Whether `agentName` owns the state (is shown it, may change it). */
  owns(agentName: string | undefined): boolean {
    if (!agentName) return false;
    const primary = this.primary();
    return agentName === primary || this.extra.includes(agentName);
  }

  /**
   * Why a tool call may not change the state, or null when it may. A call
   * with no caller (a host's or a module's own `callTool`) is the host's.
   */
  refusal(call: ToolCall): string | null {
    const caller = call.callerAgentName;
    if (caller === undefined || this.owns(caller)) return null;
    const primary = this.primary() ?? 'the primary agent';
    return `this belongs to ${primary}; ${caller} can't change it (the recipe's extension config names the agents that may: "agents")`;
  }
}

/**
 * The anchor a record keeps: the id of the tool call that made it. The row
 * holding that call's tool_use isn't stored yet while the call runs, so
 * readers resolve it later (Anchors). Undefined for a call with no id.
 */
export function anchorOf(call: ToolCall): string | undefined {
  return typeof call.id === 'string' && call.id ? call.id : undefined;
}

/**
 * Resolves tool-call ids to the rows holding their tool_use, and says
 * whether that row was undone. A pure read of the store: a scan of the
 * agent's newest rows (undo reaches only recent turns) whose findings are
 * cached by call id; a call not found is looked for again only once the
 * store has newer rows. A call never found (older than the scan, or a
 * framework that stores no tool_use row) reads as standing: durable.
 */
export class Anchors {
  private rows = new Map<string, string>();
  private missing = new Set<string>();
  private scannedTo = -1;

  constructor(private readonly scanRows = 400) {}

  rowOf(ctx: ModuleContext, callId: string, agentName: string | undefined): string | undefined {
    const known = this.rows.get(callId);
    if (known) return known;
    const opts = agentName ? { forAgent: agentName } : undefined;
    let messages: ReturnType<ModuleContext['queryMessages']>['messages'];
    try {
      messages = ctx.queryMessages({ limit: this.scanRows, reverse: true } as Parameters<ModuleContext['queryMessages']>[0], opts).messages;
    } catch {
      return undefined;
    }
    const newest = messages.reduce((n, m) => Math.max(n, m.sequence), -1);
    if (this.missing.has(callId) && newest <= this.scannedTo) return undefined;
    for (const m of messages) {
      for (const b of m.content) {
        const id = b.type === 'tool_use' ? (b as { id?: string }).id : undefined;
        if (id) this.rows.set(id, m.id);
      }
    }
    this.scannedTo = Math.max(this.scannedTo, newest);
    const row = this.rows.get(callId);
    if (!row) this.missing.add(callId);
    else this.missing.delete(callId);
    return row;
  }

  /** Whether the turn that made a record was undone (its tool_use row reads `undone`). */
  undone(ctx: ModuleContext, callId: string | undefined, agentName: string | undefined): boolean {
    if (!callId || !ctx.windowStatusOf) return false;
    const row = this.rowOf(ctx, callId, agentName);
    if (!row) return false;
    return statusOf(ctx, row, agentName) === 'undone';
  }
}

/** Where a stored row stands with the agent's window, or undefined when the framework can't say. */
export function statusOf(ctx: ModuleContext, id: string, agentName: string | undefined): string | undefined {
  if (!ctx.windowStatusOf) return undefined;
  try {
    return ctx.windowStatusOf(id, agentName ? { forAgent: agentName } : undefined);
  } catch {
    return undefined;
  }
}

/** A placed row: one of this package's stored injections in an agent's history. */
export interface PlacedRow {
  id: string;
  sequence: number;
  timestamp: number;
  text: string;
  /** Injection source marks: the source reference the row's mark kept, where the framework keeps one. */
  source?: { id: string; revision?: string };
  /** undefined: the framework can't say. */
  status?: string;
}

type MarkReader = (metadata: unknown) => { agent: string; namespace: string; source?: { id: string; revision?: string } } | undefined;
const markOf: MarkReader = (agentFramework as unknown as { storedInjectionMarkOf: MarkReader }).storedInjectionMarkOf;

/** Whether the installed agent-framework keeps a stored injection's source reference (injection source marks). */
export const storedSourceSupported: boolean =
  typeof (agentFramework as Record<string, unknown>).injectionSourceOf === 'function';

/**
 * The rows of a namespace stored in an agent's history, oldest first, with
 * where each stands in its window. The mark is read with agent-framework's
 * own reader (storedInjectionMarkOf), so its key is not re-declared here.
 */
export function placedRows(ctx: ModuleContext, namespace: string, agentName: string): PlacedRow[] {
  const { messages } = ctx.queryMessages(
    { metadata: { 'contextInjection.namespace': namespace, 'contextInjection.agent': agentName } },
    { forAgent: agentName },
  );
  const out: PlacedRow[] = [];
  for (const m of messages) {
    const mark = markOf(m.metadata);
    if (!mark || mark.namespace !== namespace || mark.agent !== agentName) continue;
    const ts = m.timestamp instanceof Date ? m.timestamp.getTime() : new Date(m.timestamp as unknown as string).getTime();
    out.push({
      id: m.id,
      sequence: m.sequence,
      timestamp: ts,
      text: rowText(m.content as Array<{ type: string; text?: string }>),
      ...(mark.source ? { source: mark.source } : {}),
      status: statusOf(ctx, m.id, agentName),
    });
  }
  return out.sort((a, b) => a.sequence - b.sequence);
}
