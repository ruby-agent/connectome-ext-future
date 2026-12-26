/**
 * Both extensions in one recipe, on a real connectome-host: this package
 * and its sibling, @ruby-agent/connectome-ext-dreams (SIBLING_DIR, default
 * ../connectome-ext-dreams next to this checkout). The sibling must be
 * linked to the same host (scripts/link-host.sh), so both resolve one copy
 * of @animalabs/*. Skipped, saying why, when the sibling isn't there.
 *
 * Checks that the two don't collide: two modules, two namespaces, two
 * logs, two tools sets, two main-area tabs; and that undoing one's tool
 * call leaves the other's state alone, both ways.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { AgentFramework, type Module, type ModuleContext, type ProcessEvent } from '@animalabs/agent-framework';
import { Membrane, MockAdapter, type ProviderRequest } from '@animalabs/membrane';
import { EXT, hostDir } from '../helpers/host-dir.js';
import { requestText, toolCall } from '../helpers/world.js';

const ROOT = resolve(import.meta.dir, '..', '..');
const SIBLING = resolve(process.env.SIBLING_DIR ?? join(ROOT, '..', 'connectome-ext-dreams'));
const SIBLING_EXT = join(SIBLING, 'src', 'index.ts');
const present = existsSync(SIBLING_EXT);
const HOST = hostDir();
const MODEL = 'claude-opus-4-6';
const DREAMS_EXT = SIBLING_EXT;
const FUTURE_EXT = EXT;
const DREAM_ANSWER = 'Title: The corridor\nPattern: —\n\nI dream that the release notes are a corridor and every door opens onto the same meeting.';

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

type Panel = { id: string; label: string; observerScope?: string };
type Host = {
  loadRecipe: (p: string) => Promise<Record<string, unknown>>;
  loadExtensions: (r: unknown) => Promise<{ modules: Array<{ extensionName: string; factory: (c: unknown) => Module; config: Record<string, unknown> }>; panels?: Map<string, Panel> }>;
  buildFrameworkStrategy: (r: unknown, m: string, tz: string, reg: unknown, agent: string) => unknown;
  buildFrameworkAgentConfig: (r: unknown, a: string, m: string, s: unknown) => Record<string, unknown>;
  recipeFormatter: (r: unknown, p: string, m: string) => unknown;
  readPanelSnapshot?: (p: unknown, c: { agentName: string }) => Promise<{ data?: { sections: unknown[] }; error?: string }>;
};
type Records = { records(): Array<{ text: string }> };
type Items = { items(): Array<{ id: string; text: string; status: string }> };

let host: Host;
let dir: string;
let framework: AgentFramework;
let registry: Awaited<ReturnType<Host['loadExtensions']>>;
let extModules: Module[];
const script: string[] = [];
const agentRequests: ProviderRequest[] = [];

const say = async (content: string) => {
  framework.pushEvent({ type: 'external-message', source: 'test', content } as unknown as ProcessEvent);
  await framework.runUntilIdle();
};
const mod = <T>(name: string) => extModules.find((m) => m.name === name) as unknown as T;
const dreamTexts = () => mod<Records>('dreams').records().map((r) => r.text);
const futureTexts = () => mod<Items>('future').items().map((i) => `${i.id}:${i.text}:${i.status}`);
const participants = () => new Set(framework.getAgent('agent')!.getContextManager().getAllMessages().map((m) => m.participant));

describe.skipIf(!present)(`both extensions on connectome-host at ${HOST}`, () => {
  beforeAll(async () => {
    const siblingHost = existsSync(join(SIBLING, '.host')) ? readFileSync(join(SIBLING, '.host'), 'utf8').trim() : process.env.HOST_DIR;
    if (siblingHost && resolve(siblingHost) !== HOST) console.warn(`[both] the sibling is linked to ${siblingHost}, this package to ${HOST}`);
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
    dir = mkdtempSync(join(tmpdir(), 'cxboth-'));
    const recipePath = join(dir, 'recipe.json');
    writeFileSync(recipePath, JSON.stringify({
      name: 'both integration',
      agent: { name: 'agent', provider: 'mock', model: MODEL, formatter: 'anthropic-xml', systemPrompt: 'You are the agent.' },
      extensions: {
        dreams: { kind: 'module', path: DREAMS_EXT, config: { dreaming: { minIntervalMinutes: 0 } } },
        future: { kind: 'module', path: FUTURE_EXT, config: { debounceMinutes: 0 } },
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
        if (requestText(r).includes('You are the agent\'s dreams')) return DREAM_ANSWER;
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

  test('both register: two modules from two extensions, distinct tools', () => {
    expect(registry.modules.map((m) => m.extensionName)).toEqual(['dreams', 'future']);
    expect(extModules.map((m) => m.name)).toEqual(['dreams', 'future']);
    const tools = extModules.flatMap((m) => m.getTools().map((t) => `${m.name}--${t.name}`));
    expect(tools.sort()).toEqual(['dreams--dream', 'dreams--list', 'dreams--record', 'future--note']);
    expect(new Set(tools).size).toBe(tools.length);
  });

  test('both panels are main-area tabs (readPanelSnapshot) where the host has extension panels', async () => {
    if (!(registry.panels instanceof Map) || !host.readPanelSnapshot) {
      expect(registry.panels).toBeUndefined();
      console.log(`[both] host=${HOST} has no registerPanel; no tabs`);
      return;
    }
    expect([...registry.panels.values()].map((p) => [p.id, p.label])).toEqual([['dreams', 'Dreams'], ['future', 'Future']]);
    for (const p of registry.panels.values()) expect(p.observerScope).toBeUndefined();
    const dreams = await host.readPanelSnapshot(registry.panels.get('dreams'), { agentName: 'agent' });
    const future = await host.readPanelSnapshot(registry.panels.get('future'), { agentName: 'agent' });
    expect(dreams.error).toBeUndefined();
    expect(future.error).toBeUndefined();
    expect(JSON.stringify(dreams.data)).toContain('Recent dreams');
    expect(JSON.stringify(dreams.data)).not.toContain('Calibration');
    expect(JSON.stringify(future.data)).toContain('Brier (first probability)');
    expect(JSON.stringify(future.data)).not.toContain('Recent dreams');
  });

  test('each writes its own rows and logs', async () => {
    script.push('Noted.');
    await say('The deploy failed twice today; the CI runner ran out of disk.');
    script.push(toolCall('dreams--dream', { theme: 'deploy' }), 'Dreamt.');
    await say('Dream about the deploy.');
    script.push(toolCall('future--note', { action: 'add', type: 'prediction', text: 'The fix lands this week', probability: 0.8, checkAt: '2099-01-01', basis: 'the patch is ready' }), 'Noted.');
    await say('Note a forecast.');
    script.push('Here is what I have.');
    await say('What do you have?');
    expect(dreamTexts()).toHaveLength(1);
    expect(futureTexts()).toEqual(['P1:The fix lands this week:open']);
    const seen = participants();
    expect(seen.has('system_context:dreams')).toBe(true);
    expect(seen.has('system_context:future')).toBe(true);
    const last = requestText(agentRequests.at(-1)!);
    expect(last).toMatch(/\[dream · \d\d\.\d\d\] I dream that the release notes are a corridor/);
    expect(last).toContain('P1 · 80% · check 2099-01-01: The fix lands this week');
  }, 30_000);

  test('undo of a dream tool call leaves the future list alone', async () => {
    const future = futureTexts();
    script.push(toolCall('dreams--record', { text: 'I dream of a lighthouse made of tickets.' }), 'Kept.');
    await say('I had a dream.');
    expect(dreamTexts()).toContain('I dream of a lighthouse made of tickets.');
    framework.undoLastTurn('agent');
    expect(dreamTexts()).not.toContain('I dream of a lighthouse made of tickets.');
    expect(dreamTexts()).toHaveLength(1);
    expect(futureTexts()).toEqual(future);
  }, 30_000);

  test('undo of a future tool call leaves the dreams alone', async () => {
    const dreams = dreamTexts();
    script.push(toolCall('future--note', { action: 'add', type: 'todo', text: 'Write the postmortem' }), 'Added.');
    await say('Add a to-do.');
    expect(futureTexts()).toContain('T1:Write the postmortem:open');
    framework.undoLastTurn('agent');
    expect(futureTexts()).toEqual(['P1:The fix lands this week:open']);
    expect(dreamTexts()).toEqual(dreams);
  }, 30_000);
});

if (!present) test.skip(`both extensions: the sibling isn't at ${SIBLING} (set SIBLING_DIR)`, () => {});
