import { afterEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { buildApp } from './app.js'
import { ConsoleAdapter, type Exec } from './console.js'
import { openDatabase } from './db.js'
import { sessionCookieName } from './auth.js'
import type { AppConfig } from './config.js'

const testToken = 'a-secure-test-token-with-32-characters'
const authHeaders = { authorization: `Bearer ${testToken}` }

const cleanup: Array<() => Promise<void> | void> = []

afterEach(async () => {
  for (const action of cleanup.splice(0).reverse()) await action()
})

async function fixture(options: {
  fixtureIsolation?: boolean
  openclaw?: { configuredAgents(): Promise<never> }
  exec?: Exec
} = {}) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'vitruvian-'))
  const configPath = path.join(directory, 'openclaw.json')
  const staticDir = path.join(directory, 'dist')
  await fs.mkdir(path.join(staticDir, 'assets'), { recursive: true })
  await fs.writeFile(
    configPath,
    JSON.stringify({
      auth: { token: 'must-not-leak' },
      agents: {
        defaults: { model: { primary: 'provider/default' } },
        list: [
          {
            id: 'main',
            name: 'Leo',
            model: { primary: 'provider/leo' },
            subagents: { allowAgents: ['researcher', 'raph'] },
          },
          { id: 'researcher', name: 'Researcher' },
        ],
      },
    }),
  )
  await fs.writeFile(path.join(staticDir, 'index.html'), '<main>Vitruvian shell</main>')
  await fs.writeFile(path.join(staticDir, 'assets', 'app.js'), 'window.VITRUVIAN = true')

  const config: AppConfig = {
    host: '127.0.0.1',
    port: 50_123,
    databasePath: path.join(directory, 'test.db'),
    openclawConfigPath: configPath,
    openclawBinary: 'definitely-not-openclaw',
    telemetryHmacSecret: 'a-secure-test-secret-with-32-characters',
    apiToken: testToken,
    fixtureIsolation: options.fixtureIsolation ?? false,
    collectorConcurrency: 7,
    collectorStartupStaggerMs: 0,
    staticDir,
    allowedOrigins: ['http://127.0.0.1:5173'],
    // Kept inside the temp fixture so no test reads the live Raph workspace or Orca journals.
    raphProjectsDir: path.join(directory, 'raph-projects'),
    projectRegistryPath: path.join(directory, 'registry.yaml'),
    orcaEventsDir: path.join(directory, 'orca-events'),
    orcaStaleEventMs: 3_600_000,
    orcaRaphBinary: 'definitely-not-orca-raph',
    orcaRaphEnvPath: path.join(directory, 'orca-raph.env'),
    orcaStatePath: path.join(directory, 'orca-state.json'),
    consoleCommandTimeoutMs: 5_000,
  }
  const db = openDatabase(config.databasePath)
  // No test may reach the real wrapper: an unstubbed console command fails to spawn.
  const exec: Exec =
    options.exec ??
    (async () => {
      throw new Error('EXEC_NOT_STUBBED')
    })
  const app = buildApp({
    config,
    db,
    openclaw: options.openclaw,
    orcaConsole: new ConsoleAdapter(config, db, exec),
  })
  cleanup.push(async () => {
    await app.close()
    db.close()
    await fs.rm(directory, { recursive: true, force: true })
  })
  return { app, config, db }
}

describe('API', () => {
  it('does not access OpenClaw while backend fixture isolation is enabled', async () => {
    const configuredAgents = vi.fn(async (): Promise<never> => {
      throw new Error('OPENCLAW_MUST_NOT_BE_ACCESSED')
    })
    const { app } = await fixture({ fixtureIsolation: true, openclaw: { configuredAgents } })

    const agents = await app.inject({ method: 'GET', headers: authHeaders, url: '/api/v1/agents' })
    const agent = await app.inject({ method: 'GET', headers: authHeaders, url: '/api/v1/agents/main' })
    const metrics = await app.inject({ method: 'GET', headers: authHeaders, url: '/api/v1/metrics/summary' })
    const activity = await app.inject({
      method: 'GET',
      headers: authHeaders, url: '/api/v1/metrics/activity?days=7&timezone=UTC',
    })

    expect(agents.statusCode).toBe(200)
    expect(agents.json().data).toEqual([])
    expect(agent.statusCode).toBe(404)
    expect(metrics.statusCode).toBe(200)
    expect(metrics.json().data.configuredAgents.value).toBe(0)
    expect(activity.statusCode).toBe(200)
    expect(configuredAgents).not.toHaveBeenCalled()

    const health = await app.inject({ method: 'GET', headers: authHeaders, url: '/api/v1/health' })
    expect(health.json().data).toMatchObject({
      status: 'ready',
      version: '0.2.0',
      mode: 'fixture-isolated',
      collectorsEnabled: false,
    })
  })

  it('returns a safe config-derived roster', async () => {
    const { app } = await fixture()
    const response = await app.inject({ method: 'GET', headers: authHeaders, url: '/api/v1/agents' })
    expect(response.statusCode).toBe(200)
    expect(response.json().data.map((agent: any) => agent.id)).toEqual(['main', 'researcher'])
    expect(response.json().data[0]).toMatchObject({
      runtimeStatus: 'unknown',
      evidenceLevel: 'unavailable',
      activeRuns: 0,
      activeTasks: 0,
    })
    expect(response.body).not.toContain('must-not-leak')
    expect(response.body).not.toContain('/tmp/')
  })

  it('returns unavailable coverage instead of pretending empty telemetry is ready', async () => {
    const { app } = await fixture()
    const response = await app.inject({
      method: 'GET',
      headers: authHeaders, url: '/api/v1/metrics/activity?days=7&timezone=UTC',
    })
    expect(response.json().data.daily).toHaveLength(7)
    expect(response.json().data.byAgentHour).toHaveLength(336)
    expect(response.json().data.byAgentHour.every((item: any) => item.count === 0)).toBe(true)
    expect(response.json().data.status).toBe('unavailable')
    const metrics = await app.inject({ method: 'GET', headers: authHeaders, url: '/api/v1/metrics/summary' })
    expect(metrics.json().data.workingNow).toMatchObject({
      value: null,
      status: 'unavailable',
    })
    const health = await app.inject({ method: 'GET', headers: authHeaders, url: '/api/v1/telemetry/health' })
    expect(health.statusCode).toBe(200)
    expect(health.json().data.collectors).toEqual([])
  })

  it('rejects unapproved origins and malformed limits', async () => {
    const { app } = await fixture()
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/v1/health',
          // Authenticated, to show the origin check refuses the request on its own.
          headers: { ...authHeaders, origin: 'https://evil.example' },
        })
      ).statusCode,
    ).toBe(403)
    expect(
      (await app.inject({ method: 'GET', headers: authHeaders, url: '/api/v1/events?limit=999' })).statusCode,
    ).toBe(400)
  })

  it('serves the built dashboard and static assets', async () => {
    const { app } = await fixture()
    const shell = await app.inject({ method: 'GET', url: '/' })
    const asset = await app.inject({ method: 'GET', url: '/assets/app.js' })
    expect(shell.statusCode).toBe(200)
    expect(shell.body).toContain('Vitruvian shell')
    expect(shell.headers['cache-control']).toContain('no-store')
    expect(asset.statusCode).toBe(200)
    expect(asset.body).toContain('VITRUVIAN')
  })

  it('uses the SPA shell for browser routes but preserves API 404s', async () => {
    const { app } = await fixture()
    const browserRoute = await app.inject({ method: 'GET', url: '/agents' })
    const apiRoute = await app.inject({ method: 'GET', headers: authHeaders, url: '/api/v1/missing' })
    expect(browserRoute.statusCode).toBe(200)
    expect(browserRoute.body).toContain('Vitruvian shell')
    expect(apiRoute.statusCode).toBe(404)
    expect(apiRoute.json().error.code).toBe('NOT_FOUND')
  })

  it('refuses every API route without a token, the event stream included', async () => {
    const { app } = await fixture()
    const routes = [
      '/api/v1/health',
      '/api/v1/agents',
      '/api/v1/agents/main',
      '/api/v1/agents/main/activity',
      '/api/v1/events',
      '/api/v1/metrics/summary',
      '/api/v1/metrics/activity?days=7&timezone=UTC',
      '/api/v1/system/summary',
      '/api/v1/telemetry/health',
      '/api/v1/models',
      '/api/v1/sessions',
      '/api/v1/jobs',
      '/api/v1/projects',
      '/api/v1/tasks',
      '/api/v1/stream',
    ]

    for (const url of routes) {
      const response = await app.inject({ method: 'GET', url })
      expect(response.statusCode, url).toBe(401)
      expect(response.json().error.code, url).toBe('UNAUTHENTICATED')
      // No route may answer with data before the token is checked.
      expect(response.json().data, url).toBeUndefined()
    }
  })

  it('rejects a wrong token as firmly as a missing one', async () => {
    const { app } = await fixture()
    for (const authorization of [`Bearer ${testToken}x`, 'Bearer ', `Basic ${testToken}`, '']) {
      const response = await app.inject({
        method: 'GET',
        url: '/api/v1/health',
        headers: { authorization },
      })
      expect(response.statusCode, authorization).toBe(401)
    }
  })

  it('accepts the token as a bearer header or as the session cookie', async () => {
    const { app } = await fixture()
    const bearer = await app.inject({
      method: 'GET',
      url: '/api/v1/health',
      headers: authHeaders,
    })
    const cookie = await app.inject({
      method: 'GET',
      url: '/api/v1/health',
      headers: { cookie: `${sessionCookieName}=${testToken}` },
    })
    expect(bearer.statusCode).toBe(200)
    expect(cookie.statusCode).toBe(200)
  })

  it('exchanges the token for a cookie the browser cannot read, and that cookie works', async () => {
    const { app } = await fixture()
    const login = await app.inject({
      method: 'POST',
      url: '/api/v1/session',
      payload: { token: testToken },
    })
    expect(login.statusCode).toBe(200)
    expect(login.json().data).toEqual({ authenticated: true })

    const setCookie = String(login.headers['set-cookie'])
    expect(setCookie).toContain(`${sessionCookieName}=`)
    expect(setCookie).toContain('HttpOnly')
    expect(setCookie).toContain('SameSite=Strict')
    expect(setCookie).toContain('Secure')
    // The cookie is never echoed anywhere a script could read it.
    expect(login.body).not.toContain(testToken)

    const authenticated = await app.inject({
      method: 'GET',
      url: '/api/v1/tasks',
      headers: { cookie: setCookie.split(';')[0] },
    })
    expect(authenticated.statusCode).toBe(200)
  })

  it('refuses to issue a cookie for a wrong or malformed login', async () => {
    const { app } = await fixture()
    for (const payload of [{ token: 'wrong' }, { token: '' }, {}, { token: 1 }]) {
      const response = await app.inject({ method: 'POST', url: '/api/v1/session', payload })
      expect(response.statusCode, JSON.stringify(payload)).toBe(401)
      expect(response.headers['set-cookie'], JSON.stringify(payload)).toBeUndefined()
    }
  })
})

describe('control console routes', () => {
  it('requires the token on every console route', async () => {
    const { app } = await fixture()
    for (const [method, url] of [
      ['GET', '/api/v1/console/workers'],
      ['GET', '/api/v1/console/settings'],
      ['GET', '/api/v1/console/requests'],
      ['GET', '/api/v1/console/workers/gem/status'],
      ['POST', '/api/v1/console/spawn'],
      ['POST', '/api/v1/console/steer'],
      ['POST', '/api/v1/console/requests'],
    ] as const) {
      const response = await app.inject({ method, url, payload: {} })
      expect(response.statusCode, `${method} ${url}`).toBe(401)
    }
  })

  it('spawns through the wrapper and returns its output', async () => {
    const exec = vi.fn<Exec>(async () => ({ code: 0, stdout: 'spawned gem\n', stderr: '' }))
    const { app } = await fixture({ exec })

    const response = await app.inject({
      method: 'POST',
      headers: authHeaders,
      url: '/api/v1/console/spawn',
      payload: { task: 'Ship it', backend: 'codex', dir: '/srv/app' },
    })

    expect(response.statusCode).toBe(200)
    expect(response.json().data).toMatchObject({ action: 'spawn', stdout: 'spawned gem' })
    expect(exec.mock.calls[0][1]).toEqual(['spawn', 'Ship it', '-b', 'codex', '-d', '/srv/app'])
  })

  it('rejects a spawn the wrapper would never accept', async () => {
    const exec = vi.fn<Exec>(async () => ({ code: 0, stdout: '', stderr: '' }))
    const { app } = await fixture({ exec })

    const response = await app.inject({
      method: 'POST',
      headers: authHeaders,
      url: '/api/v1/console/spawn',
      payload: { task: 'Ship it', backend: 'bash', dir: '/srv/app' },
    })

    expect(response.statusCode).toBe(400)
    expect(exec).not.toHaveBeenCalled()
  })

  it('returns 422 with the reason the wrapper gave when orca-raph refuses', async () => {
    const { app } = await fixture({
      exec: async () => ({ code: 64, stdout: '', stderr: 'orca-raph: session is not Raph\'s\n' }),
    })

    const response = await app.inject({
      method: 'POST',
      headers: authHeaders,
      url: '/api/v1/console/steer',
      payload: { worker: 'gem', message: 'go' },
    })

    expect(response.statusCode).toBe(422)
    expect(response.json().error).toMatchObject({ code: 'ORCA_RAPH_REFUSED' })
    expect(response.json().error.message).toContain('session is not Raph')
  })

  it('returns 503 when the wrapper cannot be run at all', async () => {
    const { app } = await fixture()
    const response = await app.inject({
      method: 'GET',
      headers: authHeaders,
      url: '/api/v1/console/workers/gem/status',
    })
    expect(response.statusCode).toBe(503)
    expect(response.json().error.code).toBe('ORCA_RAPH_UNAVAILABLE')
  })

  it('records an approval-gated action as a request and never executes it', async () => {
    const exec = vi.fn<Exec>(async () => ({ code: 0, stdout: '', stderr: '' }))
    const { app } = await fixture({ exec })

    const created = await app.inject({
      method: 'POST',
      headers: authHeaders,
      url: '/api/v1/console/requests',
      payload: { action: 'kill', worker: 'gem', reason: 'wedged since November' },
    })

    expect(created.statusCode).toBe(201)
    expect(created.json().data).toMatchObject({ action: 'kill', status: 'pending' })
    expect(created.json().data.command).toContain('kill')
    expect(exec).not.toHaveBeenCalled()

    const listed = await app.inject({
      method: 'GET',
      headers: authHeaders,
      url: '/api/v1/console/requests',
    })
    expect(listed.json().data.requests).toHaveLength(1)

    const withdrawn = await app.inject({
      method: 'POST',
      headers: authHeaders,
      url: `/api/v1/console/requests/${created.json().data.id}/withdraw`,
    })
    expect(withdrawn.json().data.status).toBe('withdrawn')

    const missing = await app.inject({
      method: 'POST',
      headers: authHeaders,
      url: '/api/v1/console/requests/4242/withdraw',
    })
    expect(missing.statusCode).toBe(404)
  })

  it('serves the advisory worker view and the wrapper settings', async () => {
    const { app, config } = await fixture()
    await fs.writeFile(
      config.orcaStatePath,
      JSON.stringify({ gem: { depth: 1, spawned_by: 'taj', status: 'running' } }),
    )
    await fs.writeFile(config.orcaRaphEnvPath, 'ORCA_RAPH_DEFAULT_SESSION=raph-main\n')

    const workers = await app.inject({
      method: 'GET',
      headers: authHeaders,
      url: '/api/v1/console/workers',
    })
    const settings = await app.inject({
      method: 'GET',
      headers: authHeaders,
      url: '/api/v1/console/settings',
    })

    expect(workers.json().data).toMatchObject({ advisory: true })
    expect(workers.json().data.workers[0]).toMatchObject({ name: 'gem', killable: true })
    expect(
      (settings.json().data.values as Array<{ key: string; value: string | null }>).find(
        (entry) => entry.key === 'ORCA_RAPH_DEFAULT_SESSION',
      ),
    ).toEqual({ key: 'ORCA_RAPH_DEFAULT_SESSION', value: 'raph-main' })
  })
})
