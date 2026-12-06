# orca-tps

Orca plugin: **live agent count and output tokens/s in the status bar**, with a **live-wave
sidebar panel**.

![Agents live panel](docs/panel.png)
![Status bar item](docs/status-bar.png)

One status bar item (`tps-live`, bot glyph): `N · T t/s` — the number of running agent
sessions and their summed output rate. Press it, or open the panel from the right sidebar
(or `orca plugin open local.omp-tps --panel agents-live`), to see the **Agents live** panel:
headline (count + total), the output-tokens/s wave of the last 4 minutes, and a per-session
table.

## The number is OMP's own

- **Live:** the [`omp-tps` OMP extension](../omp-tps) drives OMP's own `TokenRateMeter`
  (the same meter OMP's status line uses) and publishes `{sessionId, rate, ts}` at most
  every 250 ms to `~/.omp/agent/tps/<sessionId>.json`.
- **Fallback:** OMP's whole-request average `usage.output * 1000 / duration` — TTFT
  included, exactly like OMP's own formula — from the session transcript's tail.
- A session whose OMP process has no extension loaded (started before the extension
  existed) shows the fallback until its process restarts.

## Install

```sh
orca plugin install steimerbyte/orca-tps
```

Then approve the plugin (it runs its own worker; it reads agent status and session
history, nothing else). The status bar item appears immediately; the panel is a tab in
the right sidebar.

> Orca cannot open a panel from a status bar item click — the plugin API has no
> panel-open method. Open the panel from the sidebar tab or the CLI command above.

## Develop

```sh
bunx --bun tsc -p .        # type-check
orca plugin validate .     # manifest
orca plugin test .         # 13 tests (node runner)
orca plugin check .        # contributions
orca plugin dev watch .    # load + reload on save
```

Reload after an edit: `orca plugin disable local.omp-tps` then
`orca plugin enable local.omp-tps --approve <fingerprint>` (the fingerprint Orca prints
when you run `enable` without `--approve`).

## Layout

| Path | What |
| --- | --- |
| `orca-plugin.json` | manifest: one status bar item, one sidebar panel |
| `src/worker.ts` | 2 s poll, ring buffer (120 samples), `panels.handle("agents.state")` |
| `src/tps.ts` | rate math (OMP's formulas), views, panel state |
| `src/live.ts` | reads the extension's published rates |
| `src/sessions.ts` | transcript tails, running-session fallback |
| `panel/index.html` | the panel: headline, SVG wave, session table |
| `scripts/probe.ts` | prints every session's rate (`bun scripts/probe.ts`) |

## Known limits

- The status bar item cannot carry a click action that opens the panel (Orca API).
- The wave starts empty and fills over 4 minutes; it is not persisted across worker
  restarts.
- Sessions above the 50-session list limit are not counted.
