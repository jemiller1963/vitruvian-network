import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ConsoleAdapter, type ConsoleConfig, type Exec } from './console.js'
import { openDatabase, type Db } from './db.js'

const cleanup: Array<() => Promise<void> | void> = []

afterEach(async () => {
  for (const action of cleanup.splice(0).reverse()) await action()
})

async function fixture(options: { fixtureIsolation?: boolean; exec?: Exec } = {}) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'vitruvian-console-'))
  const eventsDir = path.join(directory, 'events')
  await fs.mkdir(eventsDir, { recursive: true })
  const db = openDatabase(path.join(directory, 'console.db'))
  cleanup.push(() => {
    db.close()
    return fs.rm(directory, { recursive: true, force: true })
  })

  const config: ConsoleConfig = {
    orcaRaphBinary: '/opt/orca-raph',
    orcaRaphEnvPath: path.join(directory, 'orca-raph.env'),
    orcaStatePath: path.join(directory, 'state.json'),
    orcaEventsDir: eventsDir,
    orcaStaleEventMs: 3_600_000,
    consoleCommandTimeoutMs: 5_000,
    fixtureIsolation: options.fixtureIsolation ?? false,
  }
  const exec = vi.fn<Exec>(options.exec ?? (async () => ({ code: 0, stdout: 'ok\n', stderr: '' })))
  return { directory, config, db, exec, console: new ConsoleAdapter(config, db, exec) }
}

const audit = (db: Db) =>
  (db.prepare('SELECT action, payload FROM audit_log ORDER BY id').all() as Array<{
    action: string
    payload: string
  }>).map((row) => ({ action: row.action, payload: JSON.parse(row.payload) as Record<string, unknown> }))

describe('control console worker view', () => {
  it('reports state.json records with live event status, and marks L0 entries unkillable', async () => {
    const { config, console: adapter } = await fixture()
    await fs.writeFile(
      config.orcaStatePath,
      JSON.stringify({
        taj: { name: 'taj', depth: 0, spawned_by: '', status: 'running', backend: 'claude' },
        gem: {
          name: 'gem',
          depth: 1,
          spawned_by: 'taj',
          status: 'running',
          backend: 'codex',
          workdir: '/srv/app/.worktrees/gem',
          session_id: 'raph-1',
        },
      }),
    )
    await fs.writeFile(
      path.join(config.orcaEventsDir, 'gem.jsonl'),
      `${JSON.stringify({ event: 'spawned', timestamp: '2026-01-01T00:00:00Z' })}\n` +
        `${JSON.stringify({ event: 'progress', timestamp: new Date().toISOString() })}\n`,
    )

    const view = await adapter.workers()

    expect(view.advisory).toBe(true)
    expect(view.errors).toEqual([])
    expect(view.workers.map((worker) => worker.name)).toEqual(['gem', 'taj'])
    const [gem, taj] = view.workers
    expect(gem.killable).toBe(true)
    expect(gem.lastEvent).toBe('progress')
    expect(gem.stale).toBe(false)
    // Orca refuses kill on an L0 orchestrator entry, so the console must not offer it.
    expect(taj.killable).toBe(false)
    expect(taj.lastEvent).toBeNull()
  })

  it('reports a stale worker whose last event is older than the threshold', async () => {
    const { config, console: adapter } = await fixture()
    await fs.writeFile(
      config.orcaStatePath,
      JSON.stringify({ hex: { depth: 1, spawned_by: 'ash', status: 'running' } }),
    )
    await fs.writeFile(
      path.join(config.orcaEventsDir, 'hex.jsonl'),
      `${JSON.stringify({ event: 'spawned', timestamp: '2026-01-01T00:00:00Z' })}\n`,
    )

    const [hex] = (await adapter.workers()).workers
    expect(hex.stale).toBe(true)
  })

  it('returns an empty view with no error when Orca has no state file', async () => {
    const { console: adapter } = await fixture()
    const view = await adapter.workers()
    expect(view.workers).toEqual([])
    expect(view.errors).toEqual([])
  })

  it('reports an unreadable state file instead of pretending there are no workers', async () => {
    const { config, console: adapter } = await fixture()
    await fs.mkdir(config.orcaStatePath)
    const view = await adapter.workers()
    expect(view.workers).toEqual([])
    expect(view.errors[0]?.code).toBe('ORCA_STATE_UNREADABLE')
  })
})

describe('control console writes', () => {
  it('spawns through orca-raph with only the arguments the wrapper accepts', async () => {
    const { console: adapter, db, exec } = await fixture()

    const run = await adapter.spawn(
      { task: 'Ship the thing', backend: 'codex', dir: '/srv/app', baseBranch: 'main' },
      'api-token@127.0.0.1',
    )

    expect(run.ok).toBe(true)
    expect(exec).toHaveBeenCalledTimes(1)
    const [binary, args] = exec.mock.calls[0]
    expect(binary).toBe('/opt/orca-raph')
    expect(args).toEqual([
      'spawn',
      'Ship the thing',
      '-b',
      'codex',
      '-d',
      '/srv/app',
      '--base-branch',
      'main',
    ])
    // Provenance and routing are the wrapper's to inject; the console must not send them.
    expect(args.join(' ')).not.toContain('--orchestrator')
    expect(args.join(' ')).not.toContain('--spawned-by')
    expect(audit(db)).toEqual([
      expect.objectContaining({
        action: 'console.spawn',
        payload: expect.objectContaining({ actor: 'api-token@127.0.0.1', outcome: 'ok', dir: '/srv/app' }),
      }),
    ])
  })

  it('steers a worker by name and message', async () => {
    const { console: adapter, exec } = await fixture()
    await adapter.steer({ worker: 'gem', message: 'report your state' }, 'tester')
    expect(exec.mock.calls[0][1]).toEqual(['steer', 'gem', 'report your state'])
  })

  it('surfaces an orca-raph refusal with its reason, and audits it', async () => {
    const { console: adapter, db } = await fixture({
      exec: async () => ({ code: 64, stdout: '', stderr: 'orca-raph: WIP ceiling reached\n' }),
    })

    const run = await adapter.steer({ worker: 'gem', message: 'go' }, 'tester')

    expect(run).toEqual({
      ok: false,
      code: 'ORCA_RAPH_REFUSED',
      message: 'orca-raph: WIP ceiling reached',
    })
    expect(audit(db)[0].payload.outcome).toBe('refused')
  })

  it('reports an unrunnable wrapper as unavailable rather than as a refusal', async () => {
    const { console: adapter } = await fixture({
      exec: async () => {
        throw new Error('OPENCLAW_COMMAND_SPAWN_FAILED')
      },
    })

    const run = await adapter.steer({ worker: 'gem', message: 'go' }, 'tester')
    expect(run.ok).toBe(false)
    expect(run.ok === false && run.code).toBe('ORCA_RAPH_UNAVAILABLE')
  })

  it('runs nothing in fixture-isolated mode', async () => {
    const { console: adapter, exec } = await fixture({ fixtureIsolation: true })
    const run = await adapter.spawn({ task: 'x', backend: 'cc', dir: '/srv/app' }, 'tester')
    expect(run.ok === false && run.code).toBe('CONSOLE_DISABLED')
    expect(exec).not.toHaveBeenCalled()
  })

  it('refuses to execute an approval-gated subcommand even when asked directly', async () => {
    const { console: adapter, exec } = await fixture()
    await expect(
      adapter.diagnose('kill' as 'status', 'gem', 'tester'),
    ).rejects.toThrow('CONSOLE_ACTION_REQUIRES_APPROVAL')
    expect(exec).not.toHaveBeenCalled()
  })
})

describe('owner approval requests', () => {
  it('records a kill as a pending request with the exact command, and executes nothing', async () => {
    const { console: adapter, db, exec } = await fixture()

    const request = adapter.createRequest(
      { action: 'kill', worker: 'gem', reason: 'wedged for 24 days' },
      'api-token@127.0.0.1',
    )

    expect(exec).not.toHaveBeenCalled()
    expect(request).toMatchObject({
      action: 'kill',
      status: 'pending',
      command: "/opt/orca-raph kill 'gem'",
      requestedBy: 'api-token@127.0.0.1',
    })
    expect(adapter.requests()).toHaveLength(1)
    expect(audit(db)[0]).toMatchObject({
      action: 'console.request.created',
      payload: { outcome: 'pending-owner-approval' },
    })
  })

  it('records gc and settings requests without touching the file or the wrapper', async () => {
    const { config, console: adapter, exec } = await fixture()

    const gc = adapter.createRequest(
      { action: 'gc', sessionId: 'raph-main', reason: 'finished workers' },
      'tester',
    )
    const settings = adapter.createRequest(
      { action: 'settings', key: 'ORCA_RAPH_DEFAULT_SESSION', value: 'raph-main', reason: 'rotate' },
      'tester',
    )

    expect(gc.command).toBe("/opt/orca-raph gc --session-id 'raph-main'")
    expect(settings.command).toContain(config.orcaRaphEnvPath)
    expect(settings.command).toContain('ORCA_RAPH_DEFAULT_SESSION=')
    expect(exec).not.toHaveBeenCalled()
    await expect(fs.access(config.orcaRaphEnvPath)).rejects.toThrow()
  })

  it('withdraws a pending request once and reports a missing one as null', async () => {
    const { console: adapter } = await fixture()
    const request = adapter.createRequest({ action: 'gc', reason: 'tidy' }, 'tester')

    const withdrawn = adapter.withdrawRequest(request.id, 'tester')
    expect(withdrawn).toMatchObject({ status: 'withdrawn' })
    expect(withdrawn?.withdrawnAt).toBeTruthy()
    expect(adapter.withdrawRequest(request.id, 'tester')?.status).toBe('withdrawn')
    expect(adapter.withdrawRequest(9_999, 'tester')).toBeNull()
  })
})

describe('wrapper settings view', () => {
  it('shows the allowlisted keys and nothing else', async () => {
    const { config, console: adapter } = await fixture()
    await fs.writeFile(
      config.orcaRaphEnvPath,
      [
        'ORCA_RAPH_DEFAULT_SESSION=raph-main',
        'export ORCA_WORKER_PATH="/usr/bin:/bin"',
        'ORCA_CLAUDE_BIN=/usr/local/libexec/devatomic/shim',
        '# a comment',
      ].join('\n'),
    )

    const settings = await adapter.settings()
    const byKey = new Map(settings.values.map((entry) => [entry.key, entry.value]))

    expect(byKey.get('ORCA_RAPH_DEFAULT_SESSION')).toBe('raph-main')
    expect(byKey.get('ORCA_WORKER_PATH')).toBe('/usr/bin:/bin')
    expect(byKey.get('ORCA_CANARY_ROOT')).toBeNull()
    expect(settings.values.map((entry) => entry.key)).not.toContain('ORCA_CLAUDE_BIN')
    expect(settings.errors).toEqual([])
  })

  it('reports an unreadable settings file', async () => {
    const { console: adapter } = await fixture()
    const settings = await adapter.settings()
    expect(settings.errors[0]?.code).toBe('ORCA_RAPH_ENV_UNREADABLE')
  })
})
