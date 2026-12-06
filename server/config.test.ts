import { describe, expect, it } from 'vitest'
import { loadConfig } from './config.js'

const token = 'a-secure-test-token-with-32-characters'
/** Every valid config carries a token; `loadConfig({})` is no longer loadable. */
const env = (extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv => ({
  VITRUVIAN_API_TOKEN: token,
  ...extra,
})

describe('runtime configuration', () => {
  it('refuses to load without an API token, so the server cannot start unauthenticated', () => {
    expect(() => loadConfig({})).toThrow()
    expect(() => loadConfig({ VITRUVIAN_API_TOKEN: 'too-short' })).toThrow()
    expect(loadConfig(env()).apiToken).toBe(token)
  })

  it('defaults backend fixture isolation off', () => {
    expect(loadConfig(env()).fixtureIsolation).toBe(false)
  })

  it('requires an explicit valid value to enable fixture isolation', () => {
    expect(loadConfig(env({ VITRUVIAN_FIXTURE_ISOLATION: 'true' })).fixtureIsolation).toBe(true)
    expect(() => loadConfig(env({ VITRUVIAN_FIXTURE_ISOLATION: 'yes' }))).toThrow()
  })

  it('preserves current collector startup behavior unless explicitly constrained', () => {
    const config = loadConfig(env())
    expect(config.collectorConcurrency).toBe(7)
    expect(config.collectorStartupStaggerMs).toBe(0)
  })

  it('accepts bounded preview collector controls and rejects unsafe values', () => {
    const config = loadConfig(env({
      VITRUVIAN_COLLECTOR_CONCURRENCY: '1',
      VITRUVIAN_COLLECTOR_STARTUP_STAGGER_MS: '750',
    }))
    expect(config.collectorConcurrency).toBe(1)
    expect(config.collectorStartupStaggerMs).toBe(750)
    expect(() => loadConfig(env({ VITRUVIAN_COLLECTOR_CONCURRENCY: '0' }))).toThrow()
    expect(() => loadConfig(env({ VITRUVIAN_COLLECTOR_CONCURRENCY: '8' }))).toThrow()
    expect(() => loadConfig(env({ VITRUVIAN_COLLECTOR_STARTUP_STAGGER_MS: '-1' }))).toThrow()
  })
})
