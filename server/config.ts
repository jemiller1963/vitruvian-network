import path from 'node:path'
import { z } from 'zod'

const schema = z.object({
  host: z.enum(['127.0.0.1', '::1', 'localhost']),
  port: z.coerce.number().int().min(1024).max(65535),
  databasePath: z.string(),
  openclawConfigPath: z.string(),
  openclawBinary: z.string(),
  telemetryHmacSecret: z.string().min(32).nullable(),
  // Required, not nullable: an API with no token must fail to start rather than serve
  // the control plane to anyone who can reach the port.
  apiToken: z.string().min(32, 'VITRUVIAN_API_TOKEN must be set, at least 32 characters'),
  fixtureIsolation: z.enum(['true', 'false']).transform((value) => value === 'true'),
  collectorConcurrency: z.coerce.number().int().min(1).max(7),
  collectorStartupStaggerMs: z.coerce.number().int().min(0).max(60_000),
  staticDir: z.string(),
  allowedOrigins: z.array(z.string()),
  raphProjectsDir: z.string(),
  projectRegistryPath: z.string(),
  orcaEventsDir: z.string(),
  orcaStaleEventMs: z.coerce.number().int().min(0).max(604_800_000),
  // The console's only executable: never `orca` itself, so the wrapper's allowlist,
  // provenance injection and worker caps cannot be bypassed from the web.
  orcaRaphBinary: z.string(),
  orcaRaphEnvPath: z.string(),
  orcaStatePath: z.string(),
  consoleCommandTimeoutMs: z.coerce.number().int().min(1_000).max(600_000),
})

export type AppConfig = z.infer<typeof schema>

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  return schema.parse({
    host: env.VITRUVIAN_API_HOST ?? '127.0.0.1',
    port: env.VITRUVIAN_API_PORT ?? '50123',
    databasePath: path.resolve(env.VITRUVIAN_DATABASE_PATH ?? 'data/vitruvian.db'),
    openclawConfigPath: path.resolve(
      env.VITRUVIAN_OPENCLAW_CONFIG ?? '/home/jem/.openclaw/openclaw.json',
    ),
    openclawBinary: env.VITRUVIAN_OPENCLAW_BINARY ?? 'openclaw',
    telemetryHmacSecret: env.VITRUVIAN_TELEMETRY_HMAC_SECRET ?? null,
    apiToken: env.VITRUVIAN_API_TOKEN ?? '',
    fixtureIsolation: env.VITRUVIAN_FIXTURE_ISOLATION ?? 'false',
    collectorConcurrency: env.VITRUVIAN_COLLECTOR_CONCURRENCY ?? '7',
    collectorStartupStaggerMs: env.VITRUVIAN_COLLECTOR_STARTUP_STAGGER_MS ?? '0',
    staticDir: path.resolve(env.VITRUVIAN_STATIC_DIR ?? 'dist'),
    allowedOrigins: (
      env.VITRUVIAN_ALLOWED_ORIGINS ??
      'http://127.0.0.1:5173,http://localhost:5173'
    ).split(','),
    raphProjectsDir: path.resolve(
      env.VITRUVIAN_RAPH_PROJECTS_DIR ?? '/home/jem/.openclaw/workspace-raph/projects',
    ),
    projectRegistryPath: path.resolve(
      env.VITRUVIAN_PROJECT_REGISTRY ??
        '/home/jem/.openclaw/workspace-raph/workspace/projects/registry.yaml',
    ),
    orcaEventsDir: path.resolve(env.VITRUVIAN_ORCA_EVENTS_DIR ?? '/home/jem/.orca/events'),
    orcaStaleEventMs: env.VITRUVIAN_ORCA_STALE_EVENT_MS ?? '3600000',
    orcaRaphBinary: env.VITRUVIAN_ORCA_RAPH_BINARY ?? '/home/jem/.local/bin/orca-raph',
    orcaRaphEnvPath: path.resolve(
      env.VITRUVIAN_ORCA_RAPH_ENV ?? '/home/jem/.config/devatomic/orca-raph.env',
    ),
    orcaStatePath: path.resolve(env.VITRUVIAN_ORCA_STATE_PATH ?? '/home/jem/.orca/state.json'),
    consoleCommandTimeoutMs: env.VITRUVIAN_CONSOLE_COMMAND_TIMEOUT_MS ?? '120000',
  })
}
