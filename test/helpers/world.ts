/**
 * A real agent-framework (the host's copy, through node_modules) with this
 * package's module registered through `register`, a scripted model, and
 * an inbox module that turns `say()` into a user message and a turn.
 *
 * The model answers with the next entry of `script`, then `fallback`.
 * Tool calls are written as XML (the anthropic-xml formatter).
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgentFramework, type Module, type ModuleContext, type ProcessEvent } from '@animalabs/agent-framework';
import { AnthropicXmlFormatter, Membrane, MockAdapter, type ProviderRequest } from '@animalabs/membrane';
import { register, type Live } from '../../src/index.js';

export function toolCall(name: string, input: Record<string, unknown>, before = ''): string {
  const params = Object.entries(input)
    .map(([k, v]) => `<parameter name="${k}">${typeof v === 'string' ? v : JSON.stringify(v)}</parameter>`)
    .join('\n');
  return `${before}${before ? '\n' : ''}<function_calls>\n<invoke name="${name}">\n${params}\n</invoke>\n</function_calls>`;
}

class Inbox implements Module {
  readonly name = 'inbox';
  async start(_ctx: ModuleContext) {}
  async stop() {}
  getTools() { return []; }
  async handleToolCall() { return { success: false, isError: true, error: 'no tools' }; }
  async onProcess(event: ProcessEvent) {
    if (event.type !== 'external-message') return {};
    const e = event as unknown as { content?: unknown; metadata?: Record<string, unknown> };
    const metadata = e.metadata ?? {};
    return { addMessages: [{ participant: 'user', content: [{ type: 'text' as const, text: String(e.content ?? '') }], metadata }], requestInference: true };
  }
}

export interface World {
  dir: string;
  storePath: string;
  framework: AgentFramework;
  live: Live;
  panels: Array<{ id: string; label: string; snapshot: (c: { agentName: string }) => unknown }>;
  requests: ProviderRequest[];
  script: string[];
  say(text: string, metadata?: Record<string, unknown>): Promise<void>;
  rows(agent?: string): Array<{ id: string; participant: string; text: string; metadata: Record<string, unknown> }>;
  stop(): Promise<void>;
}

const text = (content: unknown) =>
  (content as Array<{ type: string; text?: string }>).filter((b) => b.type === 'text').map((b) => b.text ?? '').join('\n');

/** A provider request as plain text: the system prompt, then each message's text blocks (tool calls and results as JSON). */
export function requestText(r: ProviderRequest): string {
  const sys = (r as { system?: unknown }).system;
  const blockText = (b: Record<string, unknown>): string =>
    b.type === 'text' ? String(b.text ?? '') : b.type === 'tool_result' && typeof b.content === 'string' ? b.content : JSON.stringify(b);
  const contentText = (c: unknown): string =>
    typeof c === 'string' ? c : Array.isArray(c) ? c.map((b) => blockText(b as Record<string, unknown>)).join('\n') : JSON.stringify(c);
  return [contentText(sys ?? ''), ...r.messages.map((m) => contentText((m as { content: unknown }).content))].join('\n');
}

export async function makeWorld(opts: {
  config: Record<string, unknown>;
  script?: string[];
  fallback?: string;
  agents?: string[];
  storePath?: string;
  registerPanel?: boolean;
}): Promise<World> {
  const dir = mkdtempSync(join(tmpdir(), 'cxfuture-'));
  const storePath = opts.storePath ?? join(dir, 'store');
  const requests: ProviderRequest[] = [];
  const script = [...(opts.script ?? [])];
  const adapter = new MockAdapter({
    streamChunkDelayMs: 0,
    completeDelayMs: 0,
    responseGenerator: (r) => {
      requests.push(r);
      return script.shift() ?? opts.fallback ?? 'ok.';
    },
  });
  const panels: World['panels'] = [];
  const factories: Array<(ctx: { timeZone: string; storePath: string; model: string; config: Record<string, unknown> }) => unknown> = [];
  const live = register({
    registerModule: (f: unknown) => { factories.push(f as never); },
    ...(opts.registerPanel === false ? {} : { registerPanel: (p: World['panels'][number]) => { panels.push(p); } }),
  } as never, opts.config);
  const modules = factories.map((f) => f({ timeZone: 'UTC', storePath, model: 'mock', config: opts.config })) as Module[];
  const framework = await AgentFramework.create({
    storePath,
    membrane: new Membrane(adapter, { formatter: new AnthropicXmlFormatter({ toolMode: 'xml' }) }),
    agents: (opts.agents ?? ['prime']).map((name) => ({ name, model: 'mock', systemPrompt: `You are ${name}.`, maxTokens: 256 })),
    modules: [new Inbox(), ...modules],
  });
  for (const m of modules) (m as unknown as { setFramework?: (f: unknown) => void }).setFramework?.(framework);
  await framework.start();
  return {
    dir, storePath, framework, live, panels, requests, script,
    async say(content, metadata = {}) {
      framework.pushEvent({ type: 'external-message', source: 'test', content, metadata } as unknown as ProcessEvent);
      await framework.runUntilIdle();
    },
    rows(agent = 'prime') {
      return framework.getAgent(agent)!.getContextManager().getAllMessages().map((m) => ({
        id: m.id, participant: m.participant, text: text(m.content), metadata: (m.metadata ?? {}) as Record<string, unknown>,
      }));
    },
    async stop() {
      await framework.stop().catch(() => {});
    },
  };
}

export function cleanup(world: World): void {
  rmSync(world.dir, { recursive: true, force: true });
}
