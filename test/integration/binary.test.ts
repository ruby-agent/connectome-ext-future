/**
 * Black box: the connectome-host binary (the host's src/index.ts, test/helpers/host-dir.ts), started
 * as an operator would start it, in batch mode, with a recipe whose
 * `extensions` block loads this package, on the recipe's mock provider
 * (anthropic-xml, so queued replies can call tools). What reached the model
 * is read back from the host's own LLM call log.
 */
import { expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EXT, hostDir } from '../helpers/host-dir.js';
import { toolCall } from '../helpers/world.js';

const HOST = hostDir();

test(`the host binary at ${HOST} runs the package from a recipe extensions block`, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cxfuture-bin-'));
  try {
    const queue = [
      'Noted.',
      toolCall('future--note', { action: 'add', type: 'prediction', text: 'The fix lands this week', probability: 0.8, checkAt: '2099-01-01', basis: 'the patch is ready' }), 'Noted.',
      'P1 is open.',
      toolCall('future--note', { action: 'resolve', id: 'P1', outcome: 'yes', note: 'it landed' }), 'Resolved.',
      'Status given.',
    ];
    const recipePath = join(dir, 'recipe.json');
    writeFileSync(recipePath, JSON.stringify({
      name: 'Future binary',
      agent: { name: 'agent', provider: 'mock', formatter: 'anthropic-xml', systemPrompt: 'You are the agent.', mock: { echoMode: false, defaultResponse: 'ok', responseQueue: queue, streamChunkDelayMs: 0 } },
      modules: { subagents: false, lessons: false, retrieval: false, wake: false, workspace: false },
      extensions: { future: { kind: 'module', path: EXT, config: { debounceMinutes: 0 } } },
    }));
    const lines = [
      '/session rename future-binary',
      'The deploy failed twice today; the CI runner ran out of disk.',
      'Note a forecast about the fix.',
      'What is open?',
      'The fix landed.',
      'Status?',
    ];
    const child = spawn(process.execPath, [join(HOST, 'src', 'index.ts'), recipePath], {
      cwd: dir,
      env: { ...process.env, DATA_DIR: join(dir, 'data'), LLM_CALLS_FULL_PAYLOADS: '1' },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    child.stdout!.on('data', (c: Buffer) => { out += c.toString('utf-8'); });
    child.stderr!.on('data', (c: Buffer) => { err += c.toString('utf-8'); });
    const done = new Promise<number | null>((r) => child.on('close', (code) => r(code)));
    child.stdin!.end(`${lines.join('\n')}\n`);
    const code = await Promise.race([done, new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), 90_000))]);
    if (code === 'timeout') child.kill('SIGKILL');
    const logs = readdirSync(join(dir, 'data')).filter((f) => f.startsWith('llm-calls.'));
    const calls = logs.flatMap((f) => readFileSync(join(dir, 'data', f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>));
    const requests = calls.map((c) => JSON.stringify(c.rawRequest ?? c.request ?? c));
    const context = `stdout:\n${out.slice(-3000)}\nstderr:\n${err.slice(-3000)}`;
    expect({ done: out.includes('Done.'), context: out.includes('Done.') ? '' : context }).toEqual({ done: true, context: '' });
    // A later turn of the agent carries the list.
    expect(requests.some((r) => r.includes('P1 · 80% · check 2099-01-01: The fix lands this week'))).toBe(true);
    // After the resolve, the newest list says nothing is open, with the score.
    // (Undo is covered in-process: in batch mode the host refuses an /undo
    // sent right after a turn, while that turn is still settling.)
    const last = requests.at(-1)!;
    expect(last).toContain('Calibration: 1 scored, Brier 0.04');
    const newestList = last.slice(last.lastIndexOf('# Future: open forecasts and to-dos'));
    expect(newestList).toContain('Nothing is open now.');
    const panelNotice = err.includes('no extension panels') || out.includes('no extension panels');
    console.log(`[binary] host=${HOST} exit=${String(code)} calls=${calls.length} no-panel-notice=${panelNotice}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 120_000);
