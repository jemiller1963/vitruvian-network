---
name: run-vitruvian-network
description: Build, start, run, and drive the Vitruvian Network dashboard (React UI + Fastify/SQLite API) safely alongside the live production service. Use when asked to run or launch vitruvian, take a screenshot of the dashboard, click through its tabs, check an API endpoint, exercise the telemetry collectors end-to-end with fake OpenClaw data, or run its tests.
---

Vitruvian Network is a single Node process: a Fastify API on loopback that also serves the built React UI. An agent drives it like this: build with `run.sh build`, launch a throwaway instance with `run.sh start`, then pipe commands to `driver.mjs` (headless system Chrome through playwright-core) or `curl` the API.

All paths are relative to `vitruvian-network/`. `$H` means `tools/run-vitruvian-network`.

This harness used to live under `.claude/skills/`. It moved on 2026-12-09 because
the Orca execution clone replaces that whole directory with a symlink to its
pinned agent skills, so every tracked file under it conflicted on each rebase of
that pin. `tools/` is outside everything the pin owns (`.agents/`, `.claude/`,
`CLAUDE.md`).

> **This machine (Leonardo) runs the production service.** The `vitruvian-network` systemd user unit listens on `127.0.0.1:50123`, serves `dist/`, and reads the real OpenClaw install. Never run `npm run build`, `npm run dev`, or `npm run start:api` for testing. `run.sh` uses port **50200**, builds into `/tmp/vitruvian-run/dist`, and creates a fresh DB in `/tmp/vitruvian-run/db/` on every start.

## Prerequisites (one-time)

Node 24 (nvm) and `/usr/bin/google-chrome` are already installed. The driver's only dependency lives outside the repo, so `package.json` stays untouched:

```bash
D=$HOME/.cache/run-vitruvian-network; mkdir -p $D && cd $D && npm init -y >/dev/null && npm i playwright-core@1.49.1
```

The repo's own deps: `npm ci` (or just use the existing `node_modules`).

## Build

```bash
H=tools/run-vitruvian-network
$H/run.sh build                      # vite build -> /tmp/vitruvian-run/dist (~4s)
# Frontend-only fixture preview (9 fake agents, "Isolated fixture preview" banner, no API data):
VITE_VITRUVIAN_FIXTURE_MODE=true VITE_VITRUVIAN_LEGACY_SCREENS_DISABLED=true $H/run.sh build
```

`VITE_*` flags are baked in at build time, so rebuild without them to get the normal UI back.

## Run (agent path)

Pick a server mode:

```bash
$H/run.sh start isolated      # collectors OFF, empty DB -> every card says "Unavailable"
$H/run.sh start collectors    # collectors ON against $H/fake-openclaw.mjs -> 2 agents, runs, tasks, Gateway: Healthy
$H/run.sh stop

Every `/api/` route needs a token (`server/app.ts:67`), so `start` generates one
per run and prints it as `token: <hex>`. Paste it into the login form, or send
it as `Authorization: Bearer <hex>`. Set `VN_TOKEN` to pin a known value when a
driver session needs the same token twice. The telemetry HMAC secret is
generated the same way; neither is stored in the repository.
```

Use `collectors` for any change under `server/` (collectors, telemetry, runtime, command), which is where most recent commits land. `fake-openclaw.mjs` serves `server/fixtures/openclaw/*.json` with timestamps shifted to about 5 minutes ago, and `fake-openclaw.json` is the roster (`main`, `researcher`). Within about 1s of start, all six collectors report `ready`:

```bash
curl -s http://127.0.0.1:50200/api/v1/telemetry/health | jq -c '.data | {backfillComplete, c:[.collectors[]|[.source,.state,.errorCode]]}'
curl -s "http://127.0.0.1:50200/api/v1/events?limit=10" | jq -c '.data.items[] | [.eventType,.agentId,.status]'
```

Then drive the UI. The driver reads one command per line from stdin:

```bash
node $H/driver.mjs <<'EOF'
nav /
wait-for text=Gateway: Healthy
screenshot deck
click button:text-is("Agents")
wait-for text=Researcher
screenshot agents
click button:text-is("Inspect details")
wait-for text=Recent lifecycle
text [role=dialog]
press Escape
console --errors
EOF
```

Screenshots are saved to `/tmp/vitruvian-run/shots/NN-<name>.png` as full-page 1440px-wide images. Open them with Read.

| command | does |
|---|---|
| `nav <path>` | goto `http://127.0.0.1:50200<path>` (deep links like `/agents` work) |
| `wait-for <selector>` | wait up to 15s; Playwright selectors (`text=…`, `button:text-is("…")`, CSS) |
| `click <sel>` / `fill <sel> <text>` / `press <key>` | input (first match) |
| `screenshot [name]` | full-page PNG, prints path |
| `text [sel]` | innerText (first 4000 chars) |
| `eval <js>` | evaluate in page, prints JSON |
| `console [--errors]` | console, page errors, failed requests, HTTP ≥400 seen so far |
| `sleep <ms>`, `viewport <w> <h>`, `help`, `quit` | |

Env overrides: `VN_PORT`/`VN_WORK` (run.sh), `VN_URL`/`VN_SHOTS`/`CHROME`/`PW_HOME` (driver). For step-by-step debugging, run the driver under tmux (`node $H/driver.mjs` with no heredoc) and use `send-keys` to send one command at a time.

## Direct invocation / tests

```bash
npm test                                  # vitest: 10 files, 61 tests, ~2s
npx vitest run server/collectors.test.ts  # one file
npm run lint                              # expect 0 errors, 5 pre-existing warnings
npx tsc -p tsconfig.json --noEmit && npx tsc -p tsconfig.node.json --noEmit && npx tsc -p tsconfig.server.json --noEmit
```

Inspect what the collectors wrote, using the repo's own better-sqlite3:

```bash
node -e "const D=require('better-sqlite3');const db=new D('/tmp/vitruvian-run/db/vitruvian.db',{readonly:true});console.log(db.prepare(\"select name from sqlite_master where type='table'\").all().map(r=>r.name).join(' '))"
```

## Run (human path)

Production is `npm run build && npm run start:api` under `deploy/vitruvian-network.service`. Don't use it for testing (see the warning at the top).

## Gotchas

- **`npm run build` rewrites the live UI.** Production serves `dist/` straight from this checkout, so building there changes what Leonardo serves. `run.sh build` passes `--outDir /tmp/vitruvian-run/dist`.
- **`npm run dev` shows production data.** `vite.config.ts` proxies `/api` to `127.0.0.1:50123`, which is the live service.
- **Every JS/CSS asset returns 403 and the page is blank, yet curl works fine.** Vite's `<script type="module" crossorigin>` makes Chrome send an `Origin` header even for same-origin requests, and the `onRequest` hook rejects origins missing from `VITRUVIAN_ALLOWED_ORIGINS` (default: only `:5173`). `run.sh` adds `http://127.0.0.1:$PORT`.
- **Task Board, AI Log, Council, and Meetings are legacy Supabase screens.** In a normal build they call `http://127.0.0.1:54321/rest/v1/...` and get stuck on "Loading tasks..." with `ERR_CONNECTION_REFUSED`. Build with `VITE_VITRUVIAN_LEGACY_SCREENS_DISABLED=true` to get the "intentionally disconnected" placeholder instead.
- **The tabs are plain `<button>`s, not `role=tab`.** `role=tab[name=…]` times out; use `button:text-is("Agents")`.
- **`text main` floods the output.** Every heatmap and chart includes a screen-reader table with 168 rows (one per hour of the week). Target a specific element (`text [role=dialog]`, `text header`) instead.
- **Clicks hit the first match.** `click button:text-is("Inspect details")` opens *Main*, not Researcher.
- **The agent dialog opens before its data arrives.** `wait-for [role=dialog]` passes while the dialog still shows "Loading verified agent detail…". Wait for content such as `text=Recent lifecycle`.
- **`[requestfailed] /api/v1/stream net::ERR_ABORTED` is normal.** The SSE stream gets torn down on every navigation; it isn't an error.
- **The collectors always pass `--after` to `openclaw audit`.** A fake that treats `--after` as "page 2" ingests no runs, and coverage start ends up equal to coverage end. Only `--cursor` means a later page.
- **`run.sh` launches the server with `env -i`.** That keeps your shell's `VITRUVIAN_*` variables (for example the production HMAC secret or OpenClaw paths) from leaking into the test instance.
- **ESLint lints `.claude/**/*.mjs`.** Node globals are configured only for `*.ts`, so the `.mjs` files here carry `/* global process … */` headers. Without them `npm run lint` fails with `'process' is not defined`.
- **Screenshot numbering restarts at `01` on every driver run,** so a repeated name overwrites the earlier file.

## Troubleshooting

- **`no build at /tmp/vitruvian-run/dist`**: `/tmp` was cleared. Run `$H/run.sh build`.
- **`API did not come up`**: `run.sh` prints `/tmp/vitruvian-run/api.log`. Something else is probably holding 50200; try `VN_PORT=50201 $H/run.sh start …` (and set `VN_URL` for the driver to match).
- **`Cannot find module 'playwright-core'` from the driver**: the one-time prerequisite install hasn't been done, or `PW_HOME` points somewhere else.
- **zsh: `no matches found: …/vitruvian.db*`**: zsh fails on an unmatched glob. `run.sh` is bash and removes the whole `db/` dir instead.
