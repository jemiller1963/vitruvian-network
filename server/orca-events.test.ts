import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { isStaleEvent, readCapped, readLastEvent, readTail } from './orca-events.js'

async function withTempDir(run: (directory: string) => Promise<void>): Promise<void> {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'vitruvian-orca-events-'))
  try {
    await run(directory)
  } finally {
    await fs.rm(directory, { recursive: true, force: true })
  }
}

describe('readCapped', () => {
  it('returns the full contents of a file at or under the limit', () =>
    withTempDir(async (directory) => {
      const file = path.join(directory, 'small.txt')
      await fs.writeFile(file, 'hello world')

      await expect(readCapped(file, 1024)).resolves.toBe('hello world')
    }))

  it('rejects with EFBIG when the file exceeds the limit', () =>
    withTempDir(async (directory) => {
      const file = path.join(directory, 'big.txt')
      await fs.writeFile(file, 'x'.repeat(100))

      await expect(readCapped(file, 10)).rejects.toMatchObject({ code: 'EFBIG' })
    }))

  it('rejects with ENOTFILE when the path is a directory, not a regular file', () =>
    withTempDir(async (directory) => {
      const sub = path.join(directory, 'subdir')
      await fs.mkdir(sub)

      await expect(readCapped(sub, 1024)).rejects.toMatchObject({ code: 'ENOTFILE' })
    }))
})

describe('readTail', () => {
  it('returns the whole file when it is smaller than the limit', () =>
    withTempDir(async (directory) => {
      const file = path.join(directory, 'small.txt')
      await fs.writeFile(file, 'hello world')

      await expect(readTail(file, 1024)).resolves.toBe('hello world')
    }))

  it('returns only the last `limit` bytes, read from the correct offset', () =>
    withTempDir(async (directory) => {
      const file = path.join(directory, 'large.txt')
      await fs.writeFile(file, `${'A'.repeat(50)}${'B'.repeat(50)}`)

      await expect(readTail(file, 50)).resolves.toBe('B'.repeat(50))
    }))

  it('returns an empty string for an empty file', () =>
    withTempDir(async (directory) => {
      const file = path.join(directory, 'empty.txt')
      await fs.writeFile(file, '')

      await expect(readTail(file, 1024)).resolves.toBe('')
    }))
})

describe('readLastEvent', () => {
  it('returns the last event when several lines are present', () =>
    withTempDir(async (directory) => {
      const file = path.join(directory, 'worker-a.jsonl')
      const lines = [
        JSON.stringify({ event: 'started', timestamp: '2026-01-01T00:00:00.000Z' }),
        JSON.stringify({ event: 'progress', timestamp: '2026-01-02T00:00:00.000Z' }),
        JSON.stringify({ event: 'done', timestamp: '2026-01-03T00:00:00.000Z' }),
      ]
      await fs.writeFile(file, `${lines.join('\n')}\n`)

      await expect(readLastEvent(directory, 'worker-a')).resolves.toEqual({
        event: 'done',
        at: '2026-01-03T00:00:00.000Z',
      })
    }))

  it('walks past a truncated or malformed final line rather than throwing', () =>
    withTempDir(async (directory) => {
      const file = path.join(directory, 'worker-b.jsonl')
      const goodLine = JSON.stringify({ event: 'progress', timestamp: '2026-01-02T00:00:00.000Z' })
      const truncated = '{"event":"done","timesta'
      await fs.writeFile(file, `${goodLine}\n${truncated}`)

      await expect(readLastEvent(directory, 'worker-b')).resolves.toEqual({
        event: 'progress',
        at: '2026-01-02T00:00:00.000Z',
      })
    }))

  it('returns null event/at without touching the filesystem when the worker name is invalid', () =>
    withTempDir(async (directory) => {
      const openSpy = vi.spyOn(fs, 'open')
      try {
        await expect(readLastEvent(directory, '../escape')).resolves.toEqual({
          event: null,
          at: null,
        })
        expect(openSpy).not.toHaveBeenCalled()
      } finally {
        openSpy.mockRestore()
      }
    }))

  it('returns null event/at rather than throwing when the journal file is missing', () =>
    withTempDir(async (directory) => {
      await expect(readLastEvent(directory, 'no-such-worker')).resolves.toEqual({
        event: null,
        at: null,
      })
    }))
})

describe('isStaleEvent', () => {
  it('is not stale when `at` is null', () => {
    expect(isStaleEvent(null, 1000)).toBe(false)
  })

  it('is not stale when `at` cannot be parsed as a date', () => {
    expect(Number.isNaN(Date.parse('not-a-date'))).toBe(true)
    expect(isStaleEvent('not-a-date', 1000)).toBe(false)
  })

  it('is stale when the timestamp is older than the threshold', () => {
    const at = new Date(Date.now() - 10_000).toISOString()

    expect(isStaleEvent(at, 5_000)).toBe(true)
  })

  it('is not stale when the timestamp is within the threshold', () => {
    const at = new Date(Date.now() - 1_000).toISOString()

    expect(isStaleEvent(at, 5_000)).toBe(false)
  })
})
