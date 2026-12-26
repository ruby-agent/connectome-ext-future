/**
 * @ruby-agent/connectome-ext-future: an agent's list of forecasts and
 * to-dos, as an opt-in connectome-host recipe extension.
 *
 *   "extensions": {
 *     "future": { "kind": "module", "path": "/abs/path/to/connectome-ext-future/src/index.ts", "config": { … } }
 *   }
 *
 * `register` checks the config (a mistake refuses the host's start, named),
 * registers the future module, and, on a host that offers `registerPanel`
 * (extension panels), an operator-only "Future" main-area tab. On a host without it the
 * package runs the same, with no tab, and says so in one log line.
 *
 * Everything `register` makes is local to the call: two loads (two hosts in
 * one process, or a test) share nothing.
 */
import { parseConfig, type ExtensionConfig } from './config.js';
import { FutureModule } from './future/module.js';
import { FUTURE_PANEL, FUTURE_PANEL_LABEL, LOG_TAG } from './names.js';
import { futurePanel, type PanelData } from './panel.js';

export { PACKAGE_NAME } from './names.js';
export { parseConfig } from './config.js';
export { FutureModule } from './future/module.js';

/** The host's factory context (connectome-host's ModuleFactoryContext), as far as this package reads it. */
interface FactoryContext {
  timeZone?: string;
}

/** The host's ExtensionApi, as far as this package uses it; registerPanel only on a host with extension panels. */
export interface ExtensionApiLike {
  registerModule(factory: (ctx: FactoryContext) => unknown): void;
  registerPanel?(panel: { id: string; label: string; snapshot(ctx: { agentName: string }): PanelData | Promise<PanelData> }): void;
}

/** The live module, for the panel: the newest the host made (a session switch makes a new one). */
export interface Live {
  config: ExtensionConfig;
  future: FutureModule | null;
  panels: string[];
}

export function register(api: ExtensionApiLike, rawConfig: Record<string, unknown> = {}): Live {
  const config = parseConfig(rawConfig);
  const live: Live = { config, future: null, panels: [] };
  api.registerModule((ctx) => (live.future = new FutureModule({
    config: config.future,
    ...(config.primaryAgent ? { primaryAgent: config.primaryAgent } : {}),
    agents: config.agents,
    timeZone: config.timeZone ?? ctx.timeZone ?? 'UTC',
  })));
  // Extension panels, feature-detected: no registerPanel, no tab, nothing else changes.
  if (config.panel && typeof api.registerPanel === 'function') {
    api.registerPanel({ id: FUTURE_PANEL, label: FUTURE_PANEL_LABEL, snapshot: (c) => futurePanel(live.future, c.agentName) });
    live.panels.push(FUTURE_PANEL);
  } else if (config.panel) {
    console.warn(`${LOG_TAG} this host has no extension panels (registerPanel); the ${FUTURE_PANEL_LABEL} tab is not shown`);
  }
  return live;
}

export default register;
