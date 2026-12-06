import path from 'node:path'
import fastifyStatic from '@fastify/static'
import Fastify from 'fastify'
import { z } from 'zod'
import {
  activityQuerySchema,
  approvalRequestInputSchema,
  consoleSpawnRequestSchema,
  consoleSteerRequestSchema,
  eventQuerySchema,
  projectIdPattern,
  sessionRequestSchema,
} from '../shared/contracts.js'
import { presentedToken, sessionCookie, tokenMatches } from './auth.js'
import type { AppConfig } from './config.js'
import { ConsoleAdapter, type ConsoleRun } from './console.js'
import { currentRevision } from './db.js'
import type { Db } from './db.js'
import { OpenClawAdapter } from './openclaw.js'
import type { ConfiguredAgent } from './openclaw.js'
import { TaskAdapter } from './tasks.js'
import { TelemetryStore } from './telemetry.js'

const agentParams = z.object({ id: z.string().min(1).max(100).regex(/^[a-zA-Z0-9._-]+$/) })

export function buildApp({
  config,
  db,
  openclaw = new OpenClawAdapter(config),
  telemetry = new TelemetryStore(db, config.databasePath),
  tasks = new TaskAdapter(config),
  orcaConsole = new ConsoleAdapter(config, db),
}: {
  config: AppConfig
  db: Db
  openclaw?: Pick<OpenClawAdapter, 'configuredAgents'>
  telemetry?: TelemetryStore
  tasks?: Pick<TaskAdapter, 'board' | 'projects'>
  orcaConsole?: ConsoleAdapter
}) {
  const app = Fastify({ logger: false, bodyLimit: 65_536 })
  const configuredAgents = async (): Promise<ConfiguredAgent[]> =>
    config.fixtureIsolation ? [] : openclaw.configuredAgents()

  app.addHook('onRequest', async (request, reply) => {
    const origin = request.headers.origin
    if (origin && !config.allowedOrigins.includes(origin)) {
      return reply.code(403).send({
        error: {
          code: 'ORIGIN_NOT_ALLOWED',
          message: 'Request origin is not allowed.',
          requestId: request.id,
        },
      })
    }
    reply.headers({
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    })
    if (!request.url.startsWith('/api/')) return
    reply.header('Cache-Control', 'no-store')

    // The login route is the check, so it cannot require its own result. Everything else
    // under /api/ needs the token; the static shell stays open so the form can load.
    const route = request.url.split('?')[0]
    const isLogin = request.method === 'POST' && route === '/api/v1/session'
    if (isLogin || tokenMatches(presentedToken(request.headers), config.apiToken)) return
    return reply.code(401).send({
      error: {
        code: 'UNAUTHENTICATED',
        message: 'Authentication is required.',
        requestId: request.id,
      },
    })
  })

  app.setErrorHandler((error, request, reply) => {
    const code = error instanceof Error && error.message === 'INVALID_CURSOR'
      ? 'INVALID_CURSOR'
      : 'INVALID_REQUEST'
    return reply.code(400).send({
      error: { code, message: 'The request is invalid.', requestId: request.id },
    })
  })

  /**
   * Exchanges the token for a cookie the browser can carry everywhere, the event stream
   * included. There is no session store: the cookie holds the same single secret, so
   * nothing has to be revoked beyond rotating the token itself.
   */
  app.post('/api/v1/session', async (request, reply) => {
    const body = sessionRequestSchema.safeParse(request.body)
    if (!body.success || !tokenMatches(body.data.token, config.apiToken)) {
      return reply.code(401).send({
        error: {
          code: 'UNAUTHENTICATED',
          message: 'Authentication is required.',
          requestId: request.id,
        },
      })
    }
    reply.header('Set-Cookie', sessionCookie(config.apiToken))
    return { data: { authenticated: true } }
  })

  app.get('/api/v1/health', async () => ({
    data: {
      status: 'ready',
      version: '0.2.0',
      mode: config.fixtureIsolation ? 'fixture-isolated' : 'live',
      collectorsEnabled: !config.fixtureIsolation,
      observedAt: new Date().toISOString(),
    },
  }))

  app.get('/api/v1/agents', async () => {
    const roster = await configuredAgents()
    return { data: telemetry.agents(roster) }
  })

  app.get('/api/v1/agents/:id', async (request, reply) => {
    const { id } = agentParams.parse(request.params)
    const found = telemetry.agentDetail(await configuredAgents(), id)
    return found
      ? { data: found }
      : reply.code(404).send({
          error: { code: 'NOT_FOUND', message: 'Agent not found.', requestId: request.id },
        })
  })

  app.get('/api/v1/agents/:id/activity', async (request) => {
    const { id } = agentParams.parse(request.params)
    const query = eventQuerySchema.parse({ ...request.query as object, agentId: id })
    return { data: telemetry.events(query) }
  })

  app.get('/api/v1/events', async (request) => ({
    data: telemetry.events(eventQuerySchema.parse(request.query)),
  }))

  app.get('/api/v1/metrics/summary', async () => ({
    data: telemetry.metrics((await configuredAgents()).length),
  }))

  app.get('/api/v1/metrics/activity', async (request) => {
    const query = activityQuerySchema.parse(request.query)
    return {
      data: telemetry.activity(await configuredAgents(), query.days, query.timezone),
    }
  })

  app.get('/api/v1/system/summary', async () => ({ data: telemetry.systemSummary() }))
  app.get('/api/v1/telemetry/health', async () => ({ data: telemetry.telemetryHealth() }))
  app.get('/api/v1/models', async () => ({ data: [] }))
  app.get('/api/v1/sessions', async () => ({
    data: { capability: 'context-only', observedAt: new Date().toISOString() },
  }))
  app.get('/api/v1/jobs', async () => ({
    data: { capability: 'read-only', observedAt: new Date().toISOString() },
  }))

  // The board's task state comes from Raph's own task files, with Orca's event journal
  // supplying live run status. Read-only: Raph owns the task file, so the board mirrors it.
  app.get('/api/v1/projects', async () => ({
    data: config.fixtureIsolation
      ? { projects: [], errors: [], observedAt: new Date().toISOString() }
      : await tasks.projects(),
  }))
  app.get('/api/v1/tasks', async () => ({
    data: config.fixtureIsolation
      ? { tasks: [], errors: [], observedAt: new Date().toISOString() }
      : await tasks.board(),
  }))

  // --- The control console ---------------------------------------------------------
  // Writes go out through `orca-raph`, which owns the allowlist, the provenance flags
  // and the worker caps. `kill`, `gc` and settings changes are `explicit_user_approval`
  // in registry.yaml, so they are recorded here as requests and run by the owner.

  /** The token is the only identity there is, so the audit row records its carrier. */
  const actorOf = (request: { ip: string }) => `api-token@${request.ip}`

  const sendRun = (
    run: ConsoleRun,
    request: { id: string },
    reply: { code(status: number): { send(body: unknown): unknown } },
  ) => {
    if (run.ok) return { data: run.result }
    const status = run.code === 'ORCA_RAPH_REFUSED' ? 422 : 503
    return reply.code(status).send({
      error: { code: run.code, message: run.message, requestId: request.id },
    })
  }

  app.get('/api/v1/console/workers', async () => ({ data: await orcaConsole.workers() }))
  app.get('/api/v1/console/settings', async () => ({ data: await orcaConsole.settings() }))

  app.get('/api/v1/console/workers/:id/status', async (request, reply) => {
    const { id } = agentParams.parse(request.params)
    return sendRun(await orcaConsole.diagnose('status', id, actorOf(request)), request, reply)
  })

  app.get('/api/v1/console/workers/:id/logs', async (request, reply) => {
    const { id } = agentParams.parse(request.params)
    return sendRun(await orcaConsole.diagnose('logs', id, actorOf(request)), request, reply)
  })

  app.get('/api/v1/console/validate', async (request, reply) => {
    const query = z
      .object({ projectId: z.string().regex(projectIdPattern).optional() })
      .parse(request.query)
    return sendRun(await orcaConsole.validate(query.projectId, actorOf(request)), request, reply)
  })

  app.post('/api/v1/console/spawn', async (request, reply) => {
    const body = consoleSpawnRequestSchema.parse(request.body)
    return sendRun(await orcaConsole.spawn(body, actorOf(request)), request, reply)
  })

  app.post('/api/v1/console/steer', async (request, reply) => {
    const body = consoleSteerRequestSchema.parse(request.body)
    return sendRun(await orcaConsole.steer(body, actorOf(request)), request, reply)
  })

  app.get('/api/v1/console/requests', async () => ({
    data: { requests: orcaConsole.requests(), observedAt: new Date().toISOString() },
  }))

  app.post('/api/v1/console/requests', async (request, reply) => {
    const body = approvalRequestInputSchema.parse(request.body)
    return reply.code(201).send({ data: orcaConsole.createRequest(body, actorOf(request)) })
  })

  app.post('/api/v1/console/requests/:id/withdraw', async (request, reply) => {
    const { id } = z.object({ id: z.coerce.number().int().positive() }).parse(request.params)
    const withdrawn = orcaConsole.withdrawRequest(id, actorOf(request))
    return withdrawn
      ? { data: withdrawn }
      : reply.code(404).send({
          error: { code: 'NOT_FOUND', message: 'Approval request not found.', requestId: request.id },
        })
  })

  app.get('/api/v1/stream', async (request, reply) => {
    reply.hijack()
    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    })
    let revision = currentRevision(db)
    const lastEventId = Number(request.headers['last-event-id'])
    if (Number.isFinite(lastEventId) && lastEventId > revision) {
      reply.raw.write(`event: resync.required\ndata: {"revision":${revision}}\n\n`)
    }
    reply.raw.write(`event: ready\nid: ${revision}\ndata: {"revision":${revision}}\n\n`)
    const timer = setInterval(() => {
      const next = currentRevision(db)
      if (next > revision) {
        revision = next
        const data = JSON.stringify({ revision, observedAt: new Date().toISOString() })
        for (const type of ['agents.changed', 'events.changed', 'metrics.changed', 'system.changed', 'telemetry.health']) {
          reply.raw.write(`event: ${type}\nid: ${revision}\ndata: ${data}\n\n`)
        }
      } else if (!reply.raw.writableNeedDrain) {
        reply.raw.write(`: heartbeat ${new Date().toISOString()}\n\n`)
      }
    }, 5_000)
    request.raw.on('close', () => clearInterval(timer))
  })

  app.register(fastifyStatic, {
    root: config.staticDir,
    prefix: '/',
    maxAge: '30d',
    immutable: true,
    setHeaders(response, filePath) {
      if (path.basename(filePath) === 'index.html') response.header('Cache-Control', 'no-store')
    },
  })
  app.setNotFoundHandler((request, reply) => {
    if (request.method === 'GET' && !request.url.startsWith('/api/')) {
      return reply.sendFile('index.html', { maxAge: 0, immutable: false })
    }
    return reply.code(404).send({
      error: { code: 'NOT_FOUND', message: 'Resource not found.', requestId: request.id },
    })
  })

  return app
}
