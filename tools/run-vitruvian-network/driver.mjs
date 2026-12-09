#!/usr/bin/env node
// Headless-Chrome driver for Vitruvian Network.
// Reads one command per line from stdin (pipe a heredoc, or run under tmux).
// Uses playwright-core from $PW_HOME (default ~/.cache/run-vitruvian-network)
// and the system Chrome, so the repo gains no dependencies.
/* global process, console, URL */
import { createRequire } from 'node:module'
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'
import os from 'node:os'

const PW_HOME = process.env.PW_HOME ?? path.join(os.homedir(), '.cache/run-vitruvian-network')
const BASE = process.env.VN_URL ?? 'http://127.0.0.1:50200'
const SHOTS = process.env.VN_SHOTS ?? '/tmp/vitruvian-run/shots'
const CHROME = process.env.CHROME ?? '/usr/bin/google-chrome'

const require = createRequire(path.join(PW_HOME, 'package.json'))
const { chromium } = require('playwright-core')

mkdirSync(SHOTS, { recursive: true })
const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] })
const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage()
const consoleLog = []
page.on('console', (m) => consoleLog.push(`[${m.type()}] ${m.text()}`))
page.on('pageerror', (e) => consoleLog.push(`[pageerror] ${e.message}`))
page.on('requestfailed', (r) => consoleLog.push(`[requestfailed] ${r.url()} ${r.failure()?.errorText}`))
page.on('response', (r) => { if (r.status() >= 400) consoleLog.push(`[http ${r.status()}] ${r.url()}`) })

let n = 0
const loc = (sel) => (sel.startsWith('text=') || sel.startsWith('role=') ? page.locator(sel) : page.locator(sel))
const cmds = {
  async nav(arg) { await page.goto(new URL(arg || '/', BASE).href, { waitUntil: 'domcontentloaded' }); return page.url() },
  async 'wait-for'(sel) { await loc(sel).first().waitFor({ timeout: 15000 }); return 'ok' },
  async click(sel) { await loc(sel).first().click({ timeout: 10000 }); return 'ok' },
  async fill(rest) { const [sel, ...v] = rest.split(' '); await loc(sel).first().fill(v.join(' ')); return 'ok' },
  async press(key) { await page.keyboard.press(key); return 'ok' },
  async screenshot(name) {
    const file = path.join(SHOTS, `${String(++n).padStart(2, '0')}-${name || 'shot'}.png`)
    await page.screenshot({ path: file, fullPage: true }); return file
  },
  async text(sel) { return (await loc(sel || 'body').first().innerText()).slice(0, 4000) },
  async eval(js) { return JSON.stringify(await page.evaluate(js)) },
  async console(flag) {
    const out = flag === '--errors' ? consoleLog.filter((l) => !/^\[(log|info|debug)\]/.test(l)) : consoleLog
    return out.length ? out.join('\n') : '(none)'
  },
  async sleep(ms) { await page.waitForTimeout(Number(ms) || 500); return 'ok' },
  async viewport(rest) { const [w, h] = rest.split(' ').map(Number); await page.setViewportSize({ width: w, height: h }); return 'ok' },
  async help() { return Object.keys(cmds).join(' ') },
}

const rl = readline.createInterface({ input: process.stdin })
console.log(`driver ready (base ${BASE}, shots ${SHOTS})`)
for await (const raw of rl) {
  const line = raw.trim()
  if (!line || line.startsWith('#')) continue
  const [cmd, ...rest] = line.split(' ')
  if (cmd === 'quit') break
  const fn = cmds[cmd]
  if (!fn) { console.log(`? unknown command: ${cmd} (try help)`); continue }
  try { console.log(`> ${line}\n${await fn(rest.join(' '))}`) }
  catch (e) { console.log(`> ${line}\nERROR ${e.message.split('\n')[0]}`) }
}
await browser.close()
