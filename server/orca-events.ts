import fs from 'node:fs/promises'
import path from 'node:path'
import { workerNamePattern } from '../shared/contracts.js'

/** Enough to hold the last event line of a worker journal without reading the whole file. */
export const EVENT_TAIL_BYTES = 64 * 1024

export interface LastEvent {
  event: string | null
  at: string | null
}

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function string(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null
}

export async function readCapped(file: string, limit: number): Promise<string> {
  const handle = await fs.open(file, 'r')
  try {
    const stat = await handle.stat()
    if (!stat.isFile()) throw Object.assign(new Error('not a regular file'), { code: 'ENOTFILE' })
    if (stat.size > limit) throw Object.assign(new Error('file too large'), { code: 'EFBIG' })
    const buffer = Buffer.alloc(stat.size)
    await handle.read(buffer, 0, stat.size, 0)
    return buffer.toString('utf8')
  } finally {
    await handle.close()
  }
}

export async function readTail(file: string, limit: number): Promise<string> {
  const handle = await fs.open(file, 'r')
  try {
    const stat = await handle.stat()
    if (!stat.isFile()) throw Object.assign(new Error('not a regular file'), { code: 'ENOTFILE' })
    const length = Math.min(stat.size, limit)
    if (length === 0) return ''
    const buffer = Buffer.alloc(length)
    await handle.read(buffer, 0, length, stat.size - length)
    return buffer.toString('utf8')
  } finally {
    await handle.close()
  }
}

/**
 * Live run status from Orca's own event journal. `~/.orca/state.json` is deliberately not
 * the source: it holds workers marked `running` that exited weeks ago, so it would report
 * activity that does not exist.
 */
export async function readLastEvent(
  eventsDir: string,
  worker: string | null,
): Promise<LastEvent> {
  if (!worker || !workerNamePattern.test(worker)) return { event: null, at: null }
  let tail: string
  try {
    tail = await readTail(path.join(eventsDir, `${worker}.jsonl`), EVENT_TAIL_BYTES)
  } catch {
    return { event: null, at: null }
  }
  const lines = tail.split('\n').filter((line) => line.trim())
  for (const line of lines.reverse()) {
    try {
      const entry = record(JSON.parse(line))
      const event = string(entry.event)
      if (event) return { event, at: string(entry.timestamp) }
    } catch {
      // A truncated final line is expected when reading a tail; keep walking back.
    }
  }
  return { event: null, at: null }
}

/** A worker whose last event is older than the threshold is reported stale, never active. */
export function isStaleEvent(at: string | null, thresholdMs: number): boolean {
  if (!at) return false
  const observed = Date.parse(at)
  if (Number.isNaN(observed)) return false
  return Date.now() - observed > thresholdMs
}
