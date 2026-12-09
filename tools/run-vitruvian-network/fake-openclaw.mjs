#!/usr/bin/env node
// Stand-in for the `openclaw` CLI. Serves server/fixtures/openclaw/*.json so the
// real collectors can run end-to-end without touching a live OpenClaw install.
// Timestamps are shifted so the newest fixture event lands ~5 minutes ago,
// which keeps the data inside the dashboard's 24h / 7-day windows.
// Point VITRUVIAN_OPENCLAW_BINARY at this file (it must stay executable).
/* global process */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const fixtures = path.resolve(here, '../../../server/fixtures/openclaw')
const args = process.argv.slice(2).filter((a) => a !== '--json')
const key = args.slice(0, 2).join(' ')
const ISO = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/g

const load = (name) => readFileSync(path.join(fixtures, name), 'utf8')
const all = ['audit-page.json', 'tasks.json', 'sessions.json'].map(load).join('\n')
const newest = Math.max(...(all.match(ISO) ?? []).map((s) => Date.parse(s)))
const shift = Date.now() - 5 * 60_000 - newest
const rebase = (text) => text.replace(ISO, (s) => new Date(Date.parse(s) + shift).toISOString())

let out
if (args[0] === 'status') {
  out = JSON.stringify({ runtimeVersion: 'fake-2026.11.0', gateway: { reachable: true, misconfigured: false, error: null } })
} else if (args[0] === 'audit') {
  // Collectors always pass --after; only a --cursor (page 2+) gets an empty page.
  out = args.includes('--cursor')
    ? JSON.stringify({ version: 'audit-v1', nextCursor: null, records: [] })
    : rebase(load('audit-page.json'))
} else if (key === 'tasks list') out = rebase(load('tasks.json'))
else if (key === 'tasks flow') out = JSON.stringify({ flows: [] })
else if (key === 'tasks audit') out = JSON.stringify({ findings: [] })
else if (args[0] === 'sessions') out = rebase(load('sessions.json'))
else { process.stderr.write(`fake-openclaw: unsupported args: ${args.join(' ')}\n`); process.exit(2) }

process.stdout.write(out + '\n')
