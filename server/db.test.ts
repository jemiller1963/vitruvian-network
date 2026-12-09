import fs from 'node:fs/promises'
import { statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { appendAudit, currentRevision, nextRevision, openDatabase, type Db } from './db.js'

async function withTempDir(run: (directory: string) => Promise<void>): Promise<void> {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'vitruvian-db-'))
  try {
    await run(directory)
  } finally {
    await fs.rm(directory, { recursive: true, force: true })
  }
}

function tableNames(db: Db): string[] {
  return (
    db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{
      name: string
    }>
  ).map((row) => row.name)
}

describe('openDatabase', () => {
  it('creates a missing nested parent directory and opens the database', () =>
    withTempDir(async (directory) => {
      const dbPath = path.join(directory, 'sub', 'dir', 'x.db')
      const db = openDatabase(dbPath)
      try {
        expect(tableNames(db)).toContain('audit_log')
      } finally {
        db.close()
      }
    }))

  it('creates the parent directory unreadable by group or other, regardless of umask masking', () =>
    withTempDir(async (directory) => {
      const dbPath = path.join(directory, 'sub', 'dir', 'x.db')
      const db = openDatabase(dbPath)
      try {
        const mode = statSync(path.dirname(dbPath)).mode
        expect(mode & 0o077).toBe(0)
      } finally {
        db.close()
      }
    }))

  it("sets journal_mode to 'wal' and foreign_keys to 1", () =>
    withTempDir(async (directory) => {
      const db = openDatabase(path.join(directory, 'pragmas.db'))
      try {
        expect(db.pragma('journal_mode', { simple: true })).toBe('wal')
        expect(db.pragma('foreign_keys', { simple: true })).toBe(1)
      } finally {
        db.close()
      }
    }))

  it('is idempotent: reopening the same file does not throw, and prior rows remain readable', () =>
    withTempDir(async (directory) => {
      const dbPath = path.join(directory, 'reopen.db')
      const first = openDatabase(dbPath)
      appendAudit(first, 'first-handle-action', { ok: true })
      first.close()

      let second: Db | undefined
      expect(() => {
        second = openDatabase(dbPath)
      }).not.toThrow()

      try {
        const row = second!.prepare('SELECT action FROM audit_log').get() as { action: string }
        expect(row.action).toBe('first-handle-action')
      } finally {
        second?.close()
      }
    }))

  it('applies all three schema phases, leaving audit_log and state_revisions in place', () =>
    withTempDir(async (directory) => {
      const db = openDatabase(path.join(directory, 'schema.db'))
      try {
        const names = tableNames(db)
        expect(names).toContain('audit_log')
        expect(names).toContain('state_revisions')
      } finally {
        db.close()
      }
    }))
})

describe('nextRevision / currentRevision', () => {
  it('currentRevision is 0 on a freshly opened database', () =>
    withTempDir(async (directory) => {
      const db = openDatabase(path.join(directory, 'revisions.db'))
      try {
        expect(currentRevision(db)).toBe(0)
      } finally {
        db.close()
      }
    }))

  it('nextRevision returns 1, then 2 on the next call', () =>
    withTempDir(async (directory) => {
      const db = openDatabase(path.join(directory, 'revisions.db'))
      try {
        expect(nextRevision(db)).toBe(1)
        expect(nextRevision(db)).toBe(2)
      } finally {
        db.close()
      }
    }))

  it('currentRevision returns the same value nextRevision just returned', () =>
    withTempDir(async (directory) => {
      const db = openDatabase(path.join(directory, 'revisions.db'))
      try {
        const next = nextRevision(db)
        expect(currentRevision(db)).toBe(next)
      } finally {
        db.close()
      }
    }))

  it('currentRevision does not change the stored value across repeated calls', () =>
    withTempDir(async (directory) => {
      const db = openDatabase(path.join(directory, 'revisions.db'))
      try {
        nextRevision(db)
        expect(currentRevision(db)).toBe(currentRevision(db))
      } finally {
        db.close()
      }
    }))
})

describe('appendAudit', () => {
  it('inserts exactly one row carrying the action and a JSON-round-trippable payload', () =>
    withTempDir(async (directory) => {
      const db = openDatabase(path.join(directory, 'audit.db'))
      try {
        const payload = { actor: 'console', args: ['--foo'], nested: { ok: true } }
        appendAudit(db, 'restart-agent', payload)

        const rows = db.prepare('SELECT action, payload FROM audit_log').all() as Array<{
          action: string
          payload: string
        }>

        expect(rows).toHaveLength(1)
        expect(rows[0].action).toBe('restart-agent')
        expect(JSON.parse(rows[0].payload)).toEqual(payload)
      } finally {
        db.close()
      }
    }))

  it('writes occurred_at as a parseable ISO-8601 timestamp', () =>
    withTempDir(async (directory) => {
      const db = openDatabase(path.join(directory, 'audit.db'))
      try {
        appendAudit(db, 'restart-agent', {})

        const row = db.prepare('SELECT occurred_at FROM audit_log').get() as {
          occurred_at: string
        }

        expect(Number.isNaN(Date.parse(row.occurred_at))).toBe(false)
      } finally {
        db.close()
      }
    }))

  it('appends rather than replaces: two calls leave two rows with both actions present', () =>
    withTempDir(async (directory) => {
      const db = openDatabase(path.join(directory, 'audit.db'))
      try {
        appendAudit(db, 'restart-agent', { step: 1 })
        appendAudit(db, 'withdraw-approval', { step: 2 })

        const rows = db.prepare('SELECT action FROM audit_log ORDER BY id').all() as Array<{
          action: string
        }>

        expect(rows).toHaveLength(2)
        expect(rows.map((row) => row.action)).toEqual(['restart-agent', 'withdraw-approval'])
      } finally {
        db.close()
      }
    }))
})
