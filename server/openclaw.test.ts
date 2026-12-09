import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { loadConfig } from './config.js'
import { OpenClawAdapter } from './openclaw.js'

const apiToken = 'a-secure-test-token-with-32-characters'

function buildConfig(overrides: NodeJS.ProcessEnv = {}) {
  return loadConfig({
    VITRUVIAN_API_TOKEN: apiToken,
    ...overrides,
  })
}

async function withTempDir(run: (directory: string) => Promise<void>): Promise<void> {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'vitruvian-openclaw-'))
  try {
    await run(directory)
  } finally {
    await fs.rm(directory, { recursive: true, force: true })
  }
}

async function writeOpenclawConfig(directory: string, content: unknown): Promise<string> {
  const configPath = path.join(directory, 'openclaw.json')
  await fs.writeFile(configPath, JSON.stringify(content))
  return configPath
}

/**
 * Writes a stub `openclaw` binary that records its own argv to `argvPath` and prints
 * `payload` as its JSON stdout, so auditPage's argv-building and response-shaping can be
 * driven through the real config.openclawBinary seam instead of a module mock.
 */
async function writeStub(directory: string, argvPath: string, payload: unknown): Promise<string> {
  const stubPath = path.join(directory, 'openclaw-stub')
  const script = [
    '#!/usr/bin/env node',
    `require('node:fs').writeFileSync(${JSON.stringify(argvPath)}, JSON.stringify(process.argv.slice(2)))`,
    `process.stdout.write(${JSON.stringify(JSON.stringify(payload))})`,
    '',
  ].join('\n')
  await fs.writeFile(stubPath, script)
  await fs.chmod(stubPath, 0o755)
  return stubPath
}

describe('OpenClawAdapter.configuredAgents', () => {
  it('resolves model precedence: agent.model.primary wins over a bare model string and the default primary', () =>
    withTempDir(async (directory) => {
      const configPath = await writeOpenclawConfig(directory, {
        agents: {
          defaults: { model: { primary: 'default-model' } },
          list: [
            {
              id: 'agent-primary',
              name: 'Agent Primary',
              model: { primary: 'primary-model' },
            },
          ],
        },
      })
      const adapter = new OpenClawAdapter(buildConfig({ VITRUVIAN_OPENCLAW_CONFIG: configPath }))

      const agents = await adapter.configuredAgents()

      expect(agents).toEqual([
        {
          id: 'agent-primary',
          displayName: 'Agent Primary',
          configuredModel: 'primary-model',
          allowedSubagents: [],
        },
      ])
    }))

  it('falls back to a bare agent.model string when there is no model.primary', () =>
    withTempDir(async (directory) => {
      const configPath = await writeOpenclawConfig(directory, {
        agents: {
          defaults: { model: { primary: 'default-model' } },
          list: [{ id: 'agent-bare', model: 'bare-model-string' }],
        },
      })
      const adapter = new OpenClawAdapter(buildConfig({ VITRUVIAN_OPENCLAW_CONFIG: configPath }))

      const [agent] = await adapter.configuredAgents()

      expect(agent.configuredModel).toBe('bare-model-string')
    }))

  it('falls back to agents.defaults.model.primary when the agent sets no model of its own', () =>
    withTempDir(async (directory) => {
      const configPath = await writeOpenclawConfig(directory, {
        agents: {
          defaults: { model: { primary: 'default-model' } },
          list: [{ id: 'agent-default' }],
        },
      })
      const adapter = new OpenClawAdapter(buildConfig({ VITRUVIAN_OPENCLAW_CONFIG: configPath }))

      const [agent] = await adapter.configuredAgents()

      expect(agent.configuredModel).toBe('default-model')
    }))

  it('resolves configuredModel to null when none of the three sources is present', () =>
    withTempDir(async (directory) => {
      const configPath = await writeOpenclawConfig(directory, {
        agents: { list: [{ id: 'agent-none' }] },
      })
      const adapter = new OpenClawAdapter(buildConfig({ VITRUVIAN_OPENCLAW_CONFIG: configPath }))

      const [agent] = await adapter.configuredAgents()

      expect(agent.configuredModel).toBeNull()
    }))

  it("defaults a missing agent id to 'unknown' and falls the display name back to the id", () =>
    withTempDir(async (directory) => {
      const configPath = await writeOpenclawConfig(directory, {
        agents: {
          list: [{}, { id: 'agent-no-name' }],
        },
      })
      const adapter = new OpenClawAdapter(buildConfig({ VITRUVIAN_OPENCLAW_CONFIG: configPath }))

      const agents = await adapter.configuredAgents()

      expect(agents[0]).toMatchObject({ id: 'unknown', displayName: 'unknown' })
      expect(agents[1]).toMatchObject({ id: 'agent-no-name', displayName: 'agent-no-name' })
    }))

  it('drops allowedSubagents entries that are not non-empty strings', () =>
    withTempDir(async (directory) => {
      const configPath = await writeOpenclawConfig(directory, {
        agents: {
          list: [
            {
              id: 'agent-subagents',
              subagents: { allowAgents: ['valid-1', '', 42, null, {}, 'valid-2', '   '] },
            },
          ],
        },
      })
      const adapter = new OpenClawAdapter(buildConfig({ VITRUVIAN_OPENCLAW_CONFIG: configPath }))

      const [agent] = await adapter.configuredAgents()

      expect(agent.allowedSubagents).toEqual(['valid-1', 'valid-2'])
    }))

  it('yields an empty list when the config has no agents.list', () =>
    withTempDir(async (directory) => {
      const configPath = await writeOpenclawConfig(directory, {})
      const adapter = new OpenClawAdapter(buildConfig({ VITRUVIAN_OPENCLAW_CONFIG: configPath }))

      await expect(adapter.configuredAgents()).resolves.toEqual([])
    }))
})

describe('OpenClawAdapter.auditPage', () => {
  it('builds argv ending with --limit 500 --json and omits --after/--cursor by default', () =>
    withTempDir(async (directory) => {
      const argvPath = path.join(directory, 'argv.json')
      const stubPath = await writeStub(directory, argvPath, {})
      const adapter = new OpenClawAdapter(buildConfig({ VITRUVIAN_OPENCLAW_BINARY: stubPath }))

      await adapter.auditPage()

      const argv = JSON.parse(await fs.readFile(argvPath, 'utf8')) as string[]
      expect(argv.slice(-3)).toEqual(['--limit', '500', '--json'])
      expect(argv).not.toContain('--after')
      expect(argv).not.toContain('--cursor')
    }))

  it('includes --after, --cursor and the given --limit when options are provided', () =>
    withTempDir(async (directory) => {
      const argvPath = path.join(directory, 'argv.json')
      const stubPath = await writeStub(directory, argvPath, {})
      const adapter = new OpenClawAdapter(buildConfig({ VITRUVIAN_OPENCLAW_BINARY: stubPath }))

      await adapter.auditPage({ after: 'after-token', cursor: 'cursor-token', limit: 10 })

      const argv = JSON.parse(await fs.readFile(argvPath, 'utf8')) as string[]
      expect(argv).toEqual([
        'audit',
        '--after', 'after-token',
        '--cursor', 'cursor-token',
        '--limit', '10',
        '--json',
      ])
    }))

  it('picks up records from a payload keyed "records"', () =>
    withTempDir(async (directory) => {
      const argvPath = path.join(directory, 'argv.json')
      const stubPath = await writeStub(directory, argvPath, { records: [{ id: 'r-1' }] })
      const adapter = new OpenClawAdapter(buildConfig({ VITRUVIAN_OPENCLAW_BINARY: stubPath }))

      const page = await adapter.auditPage()

      expect(page.records).toEqual([{ id: 'r-1' }])
    }))

  it('picks up records from a payload keyed "items"', () =>
    withTempDir(async (directory) => {
      const argvPath = path.join(directory, 'argv.json')
      const stubPath = await writeStub(directory, argvPath, { items: [{ id: 'i-1' }] })
      const adapter = new OpenClawAdapter(buildConfig({ VITRUVIAN_OPENCLAW_BINARY: stubPath }))

      const page = await adapter.auditPage()

      expect(page.records).toEqual([{ id: 'i-1' }])
    }))

  it('picks up records from a payload keyed "activity"', () =>
    withTempDir(async (directory) => {
      const argvPath = path.join(directory, 'argv.json')
      const stubPath = await writeStub(directory, argvPath, { activity: [{ id: 'a-1' }] })
      const adapter = new OpenClawAdapter(buildConfig({ VITRUVIAN_OPENCLAW_BINARY: stubPath }))

      const page = await adapter.auditPage()

      expect(page.records).toEqual([{ id: 'a-1' }])
    }))

  it('resolves nextCursor to null when the payload omits it', () =>
    withTempDir(async (directory) => {
      const argvPath = path.join(directory, 'argv.json')
      const stubPath = await writeStub(directory, argvPath, { records: [] })
      const adapter = new OpenClawAdapter(buildConfig({ VITRUVIAN_OPENCLAW_BINARY: stubPath }))

      const page = await adapter.auditPage()

      expect(page.nextCursor).toBeNull()
    }))

  it('prefers payload.version over payload.schemaVersion', () =>
    withTempDir(async (directory) => {
      const argvPath = path.join(directory, 'argv.json')
      const stubPath = await writeStub(directory, argvPath, { version: 'v2', schemaVersion: 'v1' })
      const adapter = new OpenClawAdapter(buildConfig({ VITRUVIAN_OPENCLAW_BINARY: stubPath }))

      const page = await adapter.auditPage()

      expect(page.schemaVersion).toBe('v2')
    }))

  it('falls back to payload.schemaVersion when version is absent', () =>
    withTempDir(async (directory) => {
      const argvPath = path.join(directory, 'argv.json')
      const stubPath = await writeStub(directory, argvPath, { schemaVersion: 'v1' })
      const adapter = new OpenClawAdapter(buildConfig({ VITRUVIAN_OPENCLAW_BINARY: stubPath }))

      const page = await adapter.auditPage()

      expect(page.schemaVersion).toBe('v1')
    }))

  it("falls back to 'unknown' when neither version nor schemaVersion is present", () =>
    withTempDir(async (directory) => {
      const argvPath = path.join(directory, 'argv.json')
      const stubPath = await writeStub(directory, argvPath, {})
      const adapter = new OpenClawAdapter(buildConfig({ VITRUVIAN_OPENCLAW_BINARY: stubPath }))

      const page = await adapter.auditPage()

      expect(page.schemaVersion).toBe('unknown')
    }))
})
