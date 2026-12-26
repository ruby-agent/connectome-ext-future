/**
 * The package loaded by a real connectome-host through a recipe
 * `extensions` block, on a mocked model, through a whole scenario.
 *
 * The host is the one test/helpers/host-dir.ts names (HOST_DIR, or the one
 * scripts/link-host.sh recorded). Its own code builds everything the
 * extension touches: loadRecipe (resolving the extension path),
 * loadExtensions (calling `register`), the extension module from the
 * registry, buildFrameworkStrategy, buildFrameworkAgentConfig and the
 * recipe's formatter (anthropic-xml, so the scripted model can call tools).
 * Run it against a host with extension panels and against one without to see the panel
 * degrade.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgentFramework, type Module, type ModuleContext, type ProcessEvent } from '@animalabs/agent-framework';
import { Membrane, MockAdapter, type ProviderRequest } from '@animalabs/membrane';
import type { FutureModule } from '../../src/future/module.js';
import { storedSourceSupported } from '../../src/shared/owner.js';
import { EXT, hostDir } from '../helpers/host-dir.js';
import { requestText, toolCall } from '../helpers/world.js';

const HOST = hostDir();
const MODEL = 'claude-opus-4-6';

class Inbox implements Module {
  readonly name = 'inbox';
  async start(_ctx: ModuleContext) {}
  async stop() {}
  getTools() { return []; }
  async handleToolCall() { return { success: false, isError: true, error: 'no tools' }; }
  async onProcess(event: ProcessEvent) {
    if (event.type !== 'external-message') return {};
    const e = event as unknown as { content?: unknown };
    return { addMessages: [{ participant: 'user', content: [{ type: 'text' as const, text: String(e.content ?? '') }] }], requestInference: true };
  }
}

type Host = {
  loadRecipe: (p: string) => Promise<Record<string, unknown>>;
  loadExtensions: (r: unknown) => Promise<{ modules: Array<{ factory: (c: unknown) => Module; config: Record<string, unknown> }>; panels?: Map<string, unknown> }>;
  buildFrameworkStrategy: (r: unknown, m: string, tz: string, reg: unknown, agent: string) => unknown;
  buildFrameworkAgentConfig: (r: unknown, a: string, m: string, s: unknown) => Record<string, unknown>;
  recipeFormatter: (r: unknown, p: string, m: string) => unknown;
  readPanelSnapshot?: (p: unknown, c: { agentName: string }) => Promise<{ data?: { sections: unknown[] }; error?: string }>;
};

let host: Host;
let dir: string;
let framework: AgentFramework;
let registry: Awaited<ReturnType<Host['loadExtensions']>>;
let extModules: Module[];
const script: string[] = [];
const agentRequests: ProviderRequest[] = [];
const compressionRequests: ProviderRequest[] = [];
let summaries = 0;

const say = async (content: string) => {
  framework.pushEvent({ type: 'external-message', source: 'test', content } as unknown as ProcessEvent);
  await framework.runUntilIdle();
};
const window = () => framework.getAgent('agent')!.getContextManager().getAllMessages();
const textOf = (m: { content: unknown }) => (m.content as Array<{ type: string; text?: string }>).filter((b) => b.type === 'text').map((b) => b.text ?? '').join('\n');
const futureMod = () => extModules.find((m) => m.name === 'future') as unknown as FutureModule;

beforeAll(async () => {
  host = {
    ...(await import(join(HOST, 'src', 'recipe.ts'))),
    ...(await import(join(HOST, 'src', 'extensions.ts'))),
    ...(await import(join(HOST, 'src', 'framework-strategy.ts'))),
    ...(await import(join(HOST, 'src', 'framework-agent-config.ts'))),
    ...(await import(join(HOST, 'src', 'recipe-formatter.ts'))),
  } as Host;
  try {
    host.readPanelSnapshot = (await import(join(HOST, 'src', 'extension-panels.ts'))).readPanelSnapshot;
  } catch {
    // a host without extension panels
  }
  dir = mkdtempSync(join(tmpdir(), 'cxfuture-host-'));
  const recipePath = join(dir, 'recipe.json');
  writeFileSync(recipePath, JSON.stringify({
    name: 'future integration',
    agent: {
      name: 'agent', provider: 'mock', model: MODEL, formatter: 'anthropic-xml', systemPrompt: 'You are the agent.',
      strategy: { type: 'autobiographical', targetChunkTokens: 100, recentWindowTokens: 200, headWindowTokens: 0, mergeThreshold: 3, compressionSlackRatio: 0.1 },
    },
    extensions: {
      future: { kind: 'module', path: EXT, config: { debounceMinutes: 0 } },
    },
  }));
  const recipe = await host.loadRecipe(recipePath);
  registry = await host.loadExtensions(recipe);
  const storePath = join(dir, 'store');
  extModules = registry.modules.map((e) => e.factory({ timeZone: 'UTC', storePath, model: MODEL, config: e.config }));
  const strategy = host.buildFrameworkStrategy(recipe, MODEL, 'UTC', registry, 'agent');
  const agentConfig = host.buildFrameworkAgentConfig(recipe, 'agent', MODEL, strategy);
  const adapter = new MockAdapter({
    streamChunkDelayMs: 0,
    completeDelayMs: 0,
    responseGenerator: (r) => {
      const text = requestText(r);
      if (!text.includes('You are the agent.')) { compressionRequests.push(r); return `In this stretch I talked about deploys and a forecast. (summary ${++summaries})`; }
      agentRequests.push(r);
      return script.shift() ?? 'Okay.';
    },
  });
  framework = await AgentFramework.create({
    storePath,
    membrane: new Membrane(adapter, { formatter: host.recipeFormatter(recipe, 'mock', MODEL) as never }),
    agents: [agentConfig as never],
    modules: [new Inbox(), ...extModules],
  });
  for (const m of extModules) (m as unknown as { setFramework?: (f: unknown) => void }).setFramework?.(framework);
  await framework.start();
}, 30_000);

afterAll(async () => {
  await framework?.stop().catch(() => {});
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe(`connectome-host at ${HOST}`, () => {
  test('the recipe extensions block loads the package; the panel seam is used only where the host has it', () => {
    expect(extModules.map((m) => m.name)).toEqual(['future']);
    const hasS3 = registry.panels instanceof Map;
    if (hasS3) expect([...registry.panels!.keys()]).toEqual(['future']);
    else expect(registry.panels).toBeUndefined();
    console.log(`[integration] host=${HOST} registerPanel=${hasS3} sourceMarks=${storedSourceSupported}`);
  });

  test('future: add → placed → resolve → scored, and the placed list follows', async () => {
    script.push(toolCall('future--note', { action: 'add', type: 'prediction', text: 'The fix lands this week', probability: 0.8, checkAt: '2099-01-01', basis: 'the patch is ready' }), 'Noted.');
    await say('Note a forecast about the fix.');
    script.push('Sure.');
    await say('Anything open?');
    expect(requestText(agentRequests.at(-1)!)).toContain('P1 · 80% · check 2099-01-01: The fix lands this week');
    script.push(toolCall('future--note', { action: 'resolve', id: 'P1', outcome: 'yes', note: 'it landed' }), 'Resolved.');
    await say('The fix landed.');
    script.push('Good.');
    await say('And now?');
    const last = requestText(agentRequests.at(-1)!);
    expect(last).toContain('Nothing is open now.');
    expect(last).toContain('Calibration: 1 scored, Brier 0.04');
  }, 30_000);

  test('undo: undoing the turn that added a to-do removes it from the list', async () => {
    script.push(toolCall('future--note', { action: 'add', type: 'todo', text: 'Write the postmortem' }), 'Added.');
    await say('Add a to-do.');
    expect(futureMod().items().some((i) => i.id === 'T1' && i.status === 'open')).toBe(true);
    framework.undoLastTurn('agent');
    expect(futureMod().items().some((i) => i.id === 'T1')).toBe(false);
  }, 30_000);

  test('branch: a rollback takes the log back with the conversation; switching back restores it', async () => {
    const userRows = window().filter((m) => m.participant === 'user');
    const target = userRows.find((m) => textOf(m).startsWith('Note a forecast'))!;
    const before = futureMod().items().length;
    const rolled = await (framework as unknown as { rollbackToMessage: (a: string, o: { messageId: string }) => Promise<{ sourceBranch: string }> })
      .rollbackToMessage('agent', { messageId: target.id });
    expect(futureMod().items()).toHaveLength(0); // the add came after the target
    await framework.switchBranch(rolled.sourceBranch);
    expect(futureMod().items()).toHaveLength(before);
  }, 30_000);

  test('compression: once compression has run, the agent still reads the current list', async () => {
    script.push(toolCall('future--note', { action: 'add', type: 'todo', text: 'Rotate the CI disks' }), 'Added.');
    await say('Add a to-do about the disks.');
    const copies = () => window().filter((m) => m.participant === 'system_context:future').length;
    script.push('Sure.');
    await say('Anything open?');
    const before = copies();
    for (let i = 0; i < 14; i++) {
      script.push(`reply ${i}. ${'word '.repeat(40)}`);
      await say(`ask ${i}. ${'word '.repeat(40)}`);
    }
    const cm = framework.getAgent('agent')!.getContextManager() as unknown as { tick?: () => Promise<unknown> };
    for (let t = 0; t < 20 && compressionRequests.length === 0; t++) await cm.tick?.();
    expect(compressionRequests.length).toBeGreaterThan(0);
    script.push('ok');
    await say('And what is open now?');
    // The module asks for a copy once compression summarised the last one
    // (R1-7). agent-framework stores an afterUser injection only when the
    // agent's current copy differs, so with the same text no new row may
    // appear; either way the agent's request holds the list.
    expect(futureMod().decide('agent').reason).toMatch(/current|summarised/);
    expect(copies()).toBeGreaterThanOrEqual(before);
    expect(requestText(agentRequests.at(-1)!)).toContain('- T2: Rotate the CI disks');
  }, 60_000);

  test('panel: a data-only snapshot where the host has extension panels', async () => {
    if (!(registry.panels instanceof Map) || !host.readPanelSnapshot) {
      expect(registry.panels).toBeUndefined();
      return;
    }
    const snap = await host.readPanelSnapshot(registry.panels.get('future'), { agentName: 'agent' });
    expect(snap.error).toBeUndefined();
    expect(snap.data!.sections.length).toBeGreaterThan(1);
    expect(JSON.stringify(snap.data)).toContain('Brier (first probability)');
    expect(JSON.stringify(snap.data)).toContain('Rotate the CI disks');
    expect((registry.panels.get('future') as { label?: string }).label).toBe('Future');
    expect((registry.panels.get('future') as { observerScope?: string }).observerScope).toBeUndefined();
  });
});
