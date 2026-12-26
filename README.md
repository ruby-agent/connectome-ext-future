# @ruby-agent/connectome-ext-future

An opt-in [connectome-host](https://github.com/anima-research/connectome-host) recipe extension that gives one agent a **future list**: forecasts (a statement, a probability, a check date, a basis) and to-dos, kept with `future--note`. A short list of what is open is placed in the agent's history whenever it changes, and resolved forecasts are scored for calibration.

![The Future tab in the connectome-host Web UI](docs/panel-Future.png)

Its companion, [`@ruby-agent/connectome-ext-dreams`](#using-both), keeps the agent's dreams. The two are independent packages; load either or both (see "Using both").

It needs no change to agent-framework, context-manager or connectome-host. Where the host offers the newer panel seam, it uses it; where it doesn't, it runs the same without it (see "Seams").

## Install

The host imports the extension in-process and calls its `register` function. Install it where its imports resolve to the host's own `node_modules`, so it gets the same `@animalabs/*` copies the host runs (connectome-host's `src/extensions.ts`). For a checkout:

```sh
git clone <this repo> /opt/connectome-ext-future
/opt/connectome-ext-future/scripts/link-host.sh /path/to/connectome-host   # node_modules -> the host's
```

Then add it to the recipe:

```json
{
  "extensions": {
    "future": {
      "kind": "module",
      "path": "/opt/connectome-ext-future/src/index.ts",
      "config": { "debounceMinutes": 10 }
    }
  }
}
```

The recipe key (`"future"` above) is the extension's name in the host's messages; use `"future"`. The module name, and so the tool name, is fixed: `future--note` (actions `add`, `update`, `resolve`, `drop`, `list`). `recipe/example.recipe.json` is a fuller example.

A config mistake refuses the host's start with the extension's name on it. This covers an unknown key, a number out of range, a removed option such as `staleAfterMs`, and the nested `future` / `dreams` blocks of the earlier combined package (the options are at the top of `config` now, and dreams are their own extension).

## Config reference

All options sit directly in the extension's `config`:

| key | default | |
|---|---|---|
| `primaryAgent` | the framework's primary agent | The agent whose list this is. |
| `agents` | `[]` | Other agents that are also shown the placed list and may call the tool. Forks, subagents and the subconscious get neither unless named here. |
| `timeZone` | the recipe's | The time zone for check dates and due dates with no offset. |
| `panel` | `true` | Register the Future tab where the host can. |
| `header` | `# Future: open forecasts and to-dos` | |
| `maxBlockChars`, `maxItems` | `1500`, `8` | Size cap of the placed list. Due items come first, the rest are counted. |
| `debounceMinutes` | `10` | No new copy sooner than this after the last one, unless a check date has come or the list has emptied. |
| `freezeDays` | `3` | Within this many days of its check date a forecast can't change, except its basis. |
| `typoMinutes` | `30` | A forecast's text can be corrected in place this long after it was added. |

## How it behaves

- **Storage.** Every action is an event in a module log (`modules/future/events` in the session store). The log follows the conversation's branch, so a rollback takes it back. Nothing else is written to the conversation except the placed copies of the list: stored `afterUser` injections of the namespace `future`, in the owner's history. Searching history finds them by their participant `system_context:future`.
- **Owner only.** The list is placed for the primary agent (and `agents`). The tool refuses any other caller, so a fork can't edit the list.
- **Undo.** An event keeps the id of the tool call that made it. When the agent's turn is undone, the call's row reads `undone` and the event is left out. A redo brings it back.
- **Kept current.** The list is rendered from the log and compared with the newest copy in the owner's window. It is placed again only when it differs (debounced), when a check date has come, when the list empties (it then says "Nothing is open now."), or when compression has summarised the last copy. A restart places nothing new if nothing changed. agent-framework itself stores an `afterUser` injection only when it differs from the copy the agent currently reads, so after a fold an unchanged list may get no new row while the agent still reads it.
- **Calibration.** Changing a forecast's text (after the typo window) or its check date closes it as `superseded` and adds a linked new forecast, so each statement is scored by the probability it was first given. The Brier score counts yes and no outcomes; `partial` is counted but not scored.
- **Cache.** Placed copies are stored history rows after the last user message. The system prompt and the history before them don't change, so the prompt cache holds.

## Optional host features

The package runs on released connectome-host and agent-framework. Two small additions, proposed upstream in [agent-framework#1143](https://github.com/anima-research/agent-framework/pull/1143) (agent-framework keeps an injection's source) and [connectome-host#862](https://github.com/anima-research/connectome-host/pull/862) (connectome-host lets an extension add a read-only tab), improve parts of it. Without them it falls back as the table says.

| | needed for | without it |
|---|---|---|
| connectome-host, `ExtensionApi.registerPanel` | the Future tab | No tab. One line in the log says so: `[connectome-ext-future] this host has no extension panels (registerPanel); the Future tab is not shown`. |
| agent-framework, a stored injection keeps `metadata.source` | not needed (the copy carries `source: { id: "future-list", revision }` where the framework keeps it) | |

## Panel

Where the host has `registerPanel`, the package registers one read-only, data-only panel, shown as a main-area tab, **Future**, next to Chat and Context. It sets no `observerScope`, so only the operator can read it. It shows calibration (Brier by first and by last probability, outcomes, dropped, superseded, overdue), whether the next turn will place a copy and why, open forecasts and to-dos, calibration bands, and closed items.

## Privacy: what is sent where

- **To the agent's own model:** the placed list, as rows of its history. Forks and subagents don't get it.
- **To Web UI observers:** placed copies are history rows, and an observer whose grant includes the conversation sees them as it sees any stored injection. The panel is operator-only.
- **To compression:** placed copies are compressed with the history around them.
- Nothing is sent anywhere else: the package makes no model calls of its own.

## Limits

- One owner per extension instance.
- Undo is followed through `windowStatusOf`. On a framework without it, or for a call older than the last 400 rows, events are durable.
- Removing the extension stops new placements. Copies already placed, and the summaries made from them, stay in the history. The log stays in the store, unused.

## Using both

`@ruby-agent/connectome-ext-dreams` is the companion package: dreams told by the agent or generated from its record (`dreams--record`, `dreams--dream`, `dreams--list`), placed as labelled rows, and a **Dreams** tab. Each package has its own module, tools, injection namespace, log, panel and log prefix, so they load side by side, and undoing one's tool call never touches the other's state. Link both to the same host, then name each under its own key:

```sh
/opt/connectome-ext-dreams/scripts/link-host.sh /path/to/connectome-host
/opt/connectome-ext-future/scripts/link-host.sh /path/to/connectome-host
```

```json
{
  "agent": {
    "name": "agent",
    "strategy": { "type": "autobiographical", "identityReminder": "…the dreams package's recall rule (its recipe/recall-fragment.json)…" }
  },
  "extensions": {
    "dreams": {
      "kind": "module",
      "path": "/opt/connectome-ext-dreams/src/index.ts",
      "config": { "seedFile": "/opt/agent/seed.json", "dreaming": { "maxTokensPerDay": 30000 } }
    },
    "future": {
      "kind": "module",
      "path": "/opt/connectome-ext-future/src/index.ts",
      "config": { "debounceMinutes": 10 }
    }
  }
}
```

On a host with `registerPanel` the main tab row then reads `Chat | Context | Dreams | Future`. Options such as `primaryAgent`, `agents` and `timeZone` are set per extension; give both the same values if you set them.

## Development

```sh
scripts/link-host.sh /path/to/connectome-host   # node_modules -> the host's; records it in .host
bun test                                        # unit + integration, on that host (HOST_DIR overrides)
scripts/released-host.sh /tmp/released 0.33.0   # or: a released connectome-host from npm, linked
scripts/overlay-af.sh <host> <agent-framework checkout> .hosts/nm-x   # try another agent-framework (e.g. one that keeps injection sources)
bun run typecheck
```

`test/integration/both.test.ts` loads this package and its companion together. It looks for the companion at `../connectome-ext-dreams` (or `SIBLING_DIR`) and is skipped, saying so, when it isn't there. Link the companion to the same host.

## License

MIT, see LICENSE.
