import {
  approvalActions,
  consoleSettingKeys,
  type ApprovalAction,
  type ApprovalRequest,
  type ApprovalRequestInput,
  type ConsoleCommandResult,
  type ConsoleError,
  type ConsoleSettingKey,
  type ConsoleSettings,
  type ConsoleSpawnRequest,
  type ConsoleSteerRequest,
  type ConsoleWorker,
  type ConsoleWorkers,
} from '../shared/contracts.js'
import { execCapture, type CommandOutcome } from './command.js'
import type { AppConfig } from './config.js'
import { appendAudit, nextRevision, type Db } from './db.js'
import { isStaleEvent, readCapped, readLastEvent } from './orca-events.js'

const MAX_STATE_BYTES = 4 * 1024 * 1024
const MAX_ENV_BYTES = 256 * 1024
const MAX_OUTPUT_BYTES = 256 * 1024
/** Enough for an operator to read a refusal or a log tail, bounded for the audit row. */
const EXCERPT = 2_000
const AUDIT_EXCERPT = 500

export type ConsoleConfig = Pick<
  AppConfig,
  | 'orcaRaphBinary'
  | 'orcaRaphEnvPath'
  | 'orcaStatePath'
  | 'orcaEventsDir'
  | 'orcaStaleEventMs'
  | 'consoleCommandTimeoutMs'
  | 'fixtureIsolation'
>

export type ConsoleFailureCode =
  | 'ORCA_RAPH_REFUSED'
  | 'ORCA_RAPH_UNAVAILABLE'
  | 'CONSOLE_DISABLED'

export type ConsoleRun =
  | { ok: true; result: ConsoleCommandResult }
  | { ok: false; code: ConsoleFailureCode; message: string }

export type Exec = (
  binary: string,
  args: string[],
  options: { timeoutMs: number; maxBufferBytes: number },
) => Promise<CommandOutcome>

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function string(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null
}

function excerpt(value: string, limit: number): string {
  const trimmed = value.trim()
  return trimmed.length > limit ? `${trimmed.slice(0, limit)}…` : trimmed
}

/** Single-quoted for a shell, so a request's command can be copied and run verbatim. */
function quote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`
}

interface ApprovalRow {
  id: number
  created_at: string
  action: string
  summary: string
  command: string
  reason: string
  requested_by: string
  status: string
  withdrawn_at: string | null
}

function toApproval(row: ApprovalRow): ApprovalRequest {
  return {
    id: row.id,
    createdAt: row.created_at,
    action: row.action as ApprovalAction,
    summary: row.summary,
    command: row.command,
    reason: row.reason,
    status: row.status === 'withdrawn' ? 'withdrawn' : 'pending',
    requestedBy: row.requested_by,
    withdrawnAt: row.withdrawn_at,
  }
}

/**
 * The control console's one executable is `orca-raph`. Calling `orca` directly would
 * bypass the wrapper's subcommand allowlist, its `--orchestrator openclaw --spawned-by
 * openclaw` provenance injection and its 4-worker/depth-1 caps, so this adapter never
 * does. Nor does it execute anything `registry.yaml` marks `explicit_user_approval`:
 * `kill`, `gc` and any change to `orca-raph.env` are recorded as requests for the owner
 * to run, because a console that could approve them would be a second, weaker copy of
 * the authorization model.
 */
export class ConsoleAdapter {
  constructor(
    private config: ConsoleConfig,
    private db: Db,
    private exec: Exec = execCapture,
  ) {}

  /** Workers as `state.json` records them, with live status from the event journal. */
  async workers(): Promise<ConsoleWorkers> {
    const errors: ConsoleError[] = []
    const workers: ConsoleWorker[] = []
    let parsed: unknown = null

    if (!this.config.fixtureIsolation) {
      try {
        parsed = JSON.parse(await readCapped(this.config.orcaStatePath, MAX_STATE_BYTES))
      } catch (error) {
        const code = record(error).code
        if (code !== 'ENOENT') {
          errors.push({
            code: 'ORCA_STATE_UNREADABLE',
            message: `Orca state file could not be read (${
              typeof code === 'string' ? code : 'unknown error'
            }).`,
          })
        }
      }
    }

    for (const [name, value] of Object.entries(record(parsed))) {
      const source = record(value)
      const depth = Number(source.depth ?? 0)
      const spawnedBy = string(source.spawned_by)
      const last = await readLastEvent(this.config.orcaEventsDir, name)
      workers.push({
        name,
        backend: string(source.backend),
        depth: Number.isFinite(depth) ? depth : 0,
        spawnedBy,
        orchestrator: string(source.orchestrator),
        sessionId: string(source.session_id),
        status: string(source.status),
        task: string(source.task),
        dir: string(source.dir),
        workdir: string(source.workdir),
        paneId: string(source.pane_id),
        startedAt: string(source.started_at),
        doneReported: source.done_reported === true,
        processExited: source.process_exited === true,
        lastEvent: last.event,
        lastEventAt: last.at,
        stale: isStaleEvent(last.at, this.config.orcaStaleEventMs),
        // Orca refuses `kill` on an L0 orchestrator entry (depth 0 with no parent), so
        // offering it would only produce a guaranteed failure.
        killable: (Number.isFinite(depth) ? depth : 0) > 0 && spawnedBy !== null,
      })
    }

    workers.sort((a, b) => a.name.localeCompare(b.name))
    return { workers, errors, advisory: true, observedAt: new Date().toISOString() }
  }

  spawn(input: ConsoleSpawnRequest, actor: string): Promise<ConsoleRun> {
    const args = ['spawn', input.task, '-b', input.backend, '-d', input.dir]
    if (input.baseBranch) args.push('--base-branch', input.baseBranch)
    if (input.replyThread) args.push('--reply-thread', input.replyThread)
    return this.run('spawn', args, actor, {
      backend: input.backend,
      dir: input.dir,
      task: excerpt(input.task, AUDIT_EXCERPT),
      baseBranch: input.baseBranch ?? null,
      replyThread: input.replyThread ?? null,
    })
  }

  steer(input: ConsoleSteerRequest, actor: string): Promise<ConsoleRun> {
    return this.run('steer', ['steer', input.worker, input.message], actor, {
      worker: input.worker,
      message: excerpt(input.message, AUDIT_EXCERPT),
    })
  }

  /** Read-only diagnostics, allowlisted by the wrapper to Raph's own workers. */
  diagnose(subcommand: 'status' | 'logs', worker: string, actor: string): Promise<ConsoleRun> {
    return this.run(subcommand, [subcommand, worker], actor, { worker })
  }

  validate(projectId: string | undefined, actor: string): Promise<ConsoleRun> {
    return this.run(
      'validate',
      projectId ? ['validate', projectId] : ['validate'],
      actor,
      { projectId: projectId ?? null },
    )
  }

  private async run(
    action: string,
    args: string[],
    actor: string,
    audited: Record<string, unknown>,
  ): Promise<ConsoleRun> {
    // A guard, not a convenience: `kill` and `gc` are approval-gated, and no caller may
    // reach them through this path even by passing them as a subcommand.
    if (approvalActions.includes(args[0] as ApprovalAction)) {
      throw new Error('CONSOLE_ACTION_REQUIRES_APPROVAL')
    }
    if (this.config.fixtureIsolation) {
      return this.fail(action, actor, audited, 'CONSOLE_DISABLED', 'The console is disabled in fixture-isolated mode.')
    }

    let outcome: CommandOutcome
    try {
      outcome = await this.exec(this.config.orcaRaphBinary, args, {
        timeoutMs: this.config.consoleCommandTimeoutMs,
        maxBufferBytes: MAX_OUTPUT_BYTES,
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : 'unknown error'
      return this.fail(
        action,
        actor,
        audited,
        'ORCA_RAPH_UNAVAILABLE',
        `orca-raph could not be run (${message}).`,
      )
    }

    if (outcome.code !== 0) {
      return this.fail(
        action,
        actor,
        audited,
        'ORCA_RAPH_REFUSED',
        excerpt(outcome.stderr || outcome.stdout, EXCERPT) || `orca-raph exited ${outcome.code}.`,
        outcome.code,
      )
    }

    appendAudit(this.db, `console.${action}`, {
      actor,
      outcome: 'ok',
      exitCode: outcome.code,
      ...audited,
    })
    nextRevision(this.db)
    return {
      ok: true,
      result: {
        action,
        stdout: excerpt(outcome.stdout, EXCERPT),
        stderr: excerpt(outcome.stderr, EXCERPT),
        ranAt: new Date().toISOString(),
      },
    }
  }

  private fail(
    action: string,
    actor: string,
    audited: Record<string, unknown>,
    code: ConsoleFailureCode,
    message: string,
    exitCode: number | null = null,
  ): ConsoleRun {
    appendAudit(this.db, `console.${action}`, {
      actor,
      outcome: code === 'ORCA_RAPH_REFUSED' ? 'refused' : 'unavailable',
      exitCode,
      detail: excerpt(message, AUDIT_EXCERPT),
      ...audited,
    })
    return { ok: false, code, message }
  }

  requests(): ApprovalRequest[] {
    const rows = this.db
      .prepare('SELECT * FROM approval_requests ORDER BY id DESC LIMIT 200')
      .all() as ApprovalRow[]
    return rows.map(toApproval)
  }

  /**
   * Records what the owner is being asked to do, and the exact command that does it.
   * Nothing here executes: that is the point of the gate.
   */
  createRequest(input: ApprovalRequestInput, actor: string): ApprovalRequest {
    const { summary, command } = this.render(input)
    const createdAt = new Date().toISOString()
    const { lastInsertRowid } = this.db
      .prepare(
        `INSERT INTO approval_requests(created_at, action, summary, command, reason, params, requested_by, status)
         VALUES(?,?,?,?,?,?,?,'pending')`,
      )
      .run(
        createdAt,
        input.action,
        summary,
        command,
        input.reason,
        JSON.stringify(input),
        actor,
      )
    appendAudit(this.db, 'console.request.created', {
      actor,
      outcome: 'pending-owner-approval',
      requestId: Number(lastInsertRowid),
      action: input.action,
      command,
    })
    nextRevision(this.db)
    return {
      id: Number(lastInsertRowid),
      createdAt,
      action: input.action,
      summary,
      command,
      reason: input.reason,
      status: 'pending',
      requestedBy: actor,
      withdrawnAt: null,
    }
  }

  withdrawRequest(id: number, actor: string): ApprovalRequest | null {
    const withdrawnAt = new Date().toISOString()
    const changed = this.db
      .prepare(
        `UPDATE approval_requests SET status='withdrawn', withdrawn_at=?
         WHERE id=? AND status='pending'`,
      )
      .run(withdrawnAt, id).changes
    const row = this.db.prepare('SELECT * FROM approval_requests WHERE id=?').get(id) as
      | ApprovalRow
      | undefined
    if (!row) return null
    if (changed) {
      appendAudit(this.db, 'console.request.withdrawn', { actor, outcome: 'ok', requestId: id })
      nextRevision(this.db)
    }
    return toApproval(row)
  }

  private render(input: ApprovalRequestInput): { summary: string; command: string } {
    const binary = this.config.orcaRaphBinary
    switch (input.action) {
      case 'kill':
        return {
          summary: `Kill worker ${input.worker} and remove its worktree.`,
          command: `${binary} kill ${quote(input.worker)}`,
        }
      case 'gc':
        return {
          summary: input.sessionId
            ? `Garbage-collect finished workers of session ${input.sessionId}.`
            : 'Garbage-collect finished workers of the default Raph session.',
          command: input.sessionId
            ? `${binary} gc --session-id ${quote(input.sessionId)}`
            : `${binary} gc`,
        }
      case 'settings':
        // Deliberately not a scripted edit: orca-raph.env is the wrapper's own
        // authorization input, mode 600 and owner-held, so the owner edits it by hand.
        return {
          summary: `Set ${input.key} to ${input.value} in orca-raph.env.`,
          command: `\${EDITOR:-vi} ${this.config.orcaRaphEnvPath}   # set ${input.key}=${quote(input.value)}`,
        }
    }
  }

  /** The wrapper's own configuration, read-only: changes to it go through the gate. */
  async settings(): Promise<ConsoleSettings> {
    const errors: ConsoleError[] = []
    const found = new Map<string, string>()
    if (!this.config.fixtureIsolation) {
      try {
        const raw = await readCapped(this.config.orcaRaphEnvPath, MAX_ENV_BYTES)
        for (const line of raw.split('\n')) {
          const match = /^\s*(?:export\s+)?([A-Z_][A-Z0-9_]*)=(.*)$/.exec(line)
          if (!match) continue
          const value = match[2].trim().replace(/^(['"])(.*)\1$/, '$2')
          found.set(match[1], value)
        }
      } catch (error) {
        const code = record(error).code
        errors.push({
          code: 'ORCA_RAPH_ENV_UNREADABLE',
          message: `orca-raph.env could not be read (${
            typeof code === 'string' ? code : 'unknown error'
          }).`,
        })
      }
    }
    return {
      path: this.config.orcaRaphEnvPath,
      values: consoleSettingKeys.map((key) => ({
        key: key as ConsoleSettingKey,
        value: found.get(key) ?? null,
      })),
      editable: [...consoleSettingKeys],
      errors,
      observedAt: new Date().toISOString(),
    }
  }
}
