import { z } from 'zod'

export const runtimeStatuses = ['working', 'idle', 'blocked', 'error', 'offline', 'unknown'] as const
export type RuntimeStatus = (typeof runtimeStatuses)[number]
export const evidenceLevels = ['authoritative', 'reconciled', 'contextual', 'unavailable'] as const
export type EvidenceLevel = (typeof evidenceLevels)[number]
export const coverageStatuses = ['ready', 'partial', 'stale', 'unavailable'] as const
export type CoverageStatus = (typeof coverageStatuses)[number]

export interface AgentSummary {
  id: string
  displayName: string
  configuredModel: string | null
  observedModel: string | null
  allowedSubagents: string[]
  runtimeStatus: RuntimeStatus
  statusReason: string
  currentActivity: string | null
  activeRuns: number
  activeTasks: number
  lastSeenAt: string | null
  observedAt: string
  evidenceLevel: EvidenceLevel
  stale: boolean
  runSuccessRate7d: number | null
  medianRunDurationMs7d: number | null
}

export interface CanonicalEvent {
  id: string
  eventType: string
  entityType: 'agent_run' | 'task' | 'flow' | 'health_finding'
  agentId: string | null
  parentAgentId: string | null
  status: string
  runtimeKind: string | null
  channel: string | null
  model: string | null
  action: string | null
  occurredAt: string
  startedAt: string | null
  endedAt: string | null
  durationMs: number | null
  observedAt: string
  evidenceLevel: EvidenceLevel
}

export interface EventPage { items: CanonicalEvent[]; nextCursor: string | null }

export interface MetricValue {
  value: number | null
  status: CoverageStatus
  coverage: number
  windowStart: string
  windowEnd: string
}

export interface MetricSummary {
  configuredAgents: MetricValue
  workingNow: MetricValue
  activeTasks: MetricValue
  tasksCompleted24h: MetricValue
  taskFailures24h: MetricValue
  agentRuns24h: MetricValue
  runSuccessRate7d: MetricValue
  medianRunDurationMs7d: MetricValue
  observedAt: string
}

export interface ActivityBucket {
  start: string
  successfulRuns: number
  failedRuns: number
  successfulTasks: number
  failedTasks: number
  coverage: CoverageStatus
}

export interface AgentActivityBucket { agentId: string; day: string; hour: number; count: number }

export interface ActivityMetrics {
  timezone: string
  days: number
  daily: ActivityBucket[]
  byAgentHour: AgentActivityBucket[]
  status: CoverageStatus
  observedAt: string
}

export interface CollectorHealth {
  source: string
  state: CoverageStatus
  lastAttemptAt: string | null
  lastSuccessAt: string | null
  coverageStart: string | null
  coverageEnd: string | null
  consecutiveFailures: number
  errorCode: string | null
}

export interface TelemetryHealth {
  collectors: CollectorHealth[]
  gaps: number
  databaseBytes: number
  backfillComplete: boolean
  observedAt: string
}

export interface SystemSummary {
  gateway: {
    status: 'healthy' | 'degraded' | 'unknown'
    version: string | null
    observedAt: string
    reason?: string
  }
  serviceUptimeSeconds: number
  loadAverage: number[]
  memory: { totalBytes: number; freeBytes: number }
  swap: { totalBytes: number | null; freeBytes: number | null }
  disk: { totalBytes: number | null; freeBytes: number | null }
  observedAt: string
}

export interface AgentDetail extends AgentSummary {
  recentEvents: CanonicalEvent[]
  storedSessions: number
  sessionsUpdatedAt: string | null
}

export interface ApiResponse<T> { data: T }

function validTimezone(value: string) {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value })
    return true
  } catch {
    return false
  }
}

export const activityQuerySchema = z.object({
  days: z.coerce.number().int().refine((value) => value === 7 || value === 30, 'days must be 7 or 30').default(7),
  timezone: z.string().max(100).refine(validTimezone, 'timezone must be an IANA identifier').default('UTC'),
})

export const eventQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(25),
  cursor: z.string().max(512).optional(),
  agentId: z.string().max(100).optional(),
  entityType: z.enum(['agent_run', 'task', 'flow', 'health_finding']).optional(),
  status: z.string().max(50).optional(),
  from: z.iso.datetime().optional(),
  to: z.iso.datetime().optional(),
})

export const boardColumns = ['todo', 'doing', 'needsInput', 'done'] as const
export type BoardColumn = (typeof boardColumns)[number]
export const taskPriorities = ['low', 'medium', 'high', 'urgent'] as const
export type TaskPriority = (typeof taskPriorities)[number]

/**
 * Structurally compatible with the UI's `Task` type (src/data/mock.ts) so the existing
 * board components need no change, plus the provenance the board shows beside a card.
 */
export interface BoardTask {
  id: string
  title: string
  columnId: BoardColumn
  assignedAgent: string
  /**
   * Who holds the task — a person, an agent, or the owner — as the task file records it,
   * or null when nothing does. This is deliberately not `assignedAgent`: that field is
   * the worker running the task right now, so it is empty for every task nobody is
   * executing, which is most of them. An assignee survives the run ending.
   */
  assignee: string | null
  /**
   * True when `assignee` came from the live worker rather than the task file's own
   * `assignee`. Same distinction as `runStateDerived`: a name the orchestrator recorded
   * is not the same claim as one the board worked out.
   */
  assigneeDerived: boolean
  priority: TaskPriority
  progress: number
  description: string
  projectId: string
  /**
   * The registry's `display_name` for `projectId`, carried on the task so the board can
   * label and group by project from one read. Both endpoints come from a single load, and
   * a second request for names could disagree with the tasks it is labelling.
   */
  projectName: string
  epicId: string | null
  rawStatus: string
  blocker: string | null
  ownerDecisionRequired: boolean
  qaState: string | null
  lastEvent: string | null
  lastEventAt: string | null
  stale: boolean
  branch: string | null
  candidateCommit: string | null
  /**
   * True when the run fields above came from Orca and the worktree rather than from the
   * task file. The distinction is shown, never hidden: it is the difference between
   * "the orchestrator recorded this" and "nobody did, so the board worked it out".
   */
  runStateDerived: boolean
  updatedAt: string | null
}

export interface BoardProject {
  id: string
  displayName: string
  status: string | null
  protectedBranch: string | null
  executionRepo: string | null
  taskCount: number
}

export const boardErrorCodes = [
  'REGISTRY_UNREADABLE',
  'REGISTRY_INVALID',
  'TASKS_UNREADABLE',
  'TASKS_INVALID',
  'PROJECT_ID_REJECTED',
  'ORCA_STATE_UNREADABLE',
  'WORKERS_UNCLAIMED',
] as const
export type BoardErrorCode = (typeof boardErrorCodes)[number]

/**
 * A source the board could not read. Surfaced in the payload rather than swallowed: a
 * silently shorter task list is the failure mode this exists to make impossible.
 */
export interface BoardError {
  projectId: string
  code: BoardErrorCode
  message: string
}

export interface BoardTasks {
  tasks: BoardTask[]
  errors: BoardError[]
  observedAt: string
}

export interface BoardProjects {
  projects: BoardProject[]
  errors: BoardError[]
  observedAt: string
}

/** Orca's own project rule (orca-ledger): a path component, never a traversal. */
export const sessionRequestSchema = z.object({ token: z.string().min(1).max(512) })

export const projectIdPattern = /^[a-z0-9][a-z0-9-]{0,63}$/
/** Orca worker names, used as `<worker>.jsonl` under the events directory. */
export const workerNamePattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

const trimmedOrNull = z
  .string()
  .nullish()
  .transform((value) => (typeof value === 'string' && value.trim() ? value : null))

/** One task in `devatomic-tasks/v1.1`. Unknown fields are stripped, not rejected. */
export const raphTaskSchema = z.object({
  task_id: z.string().min(1).max(200),
  title: z.string().min(1).max(1000),
  epic_id: trimmedOrNull,
  status: z.string().max(100).catch('UNKNOWN').default('UNKNOWN'),
  progress: z.coerce.number().min(0).max(100).catch(0).default(0),
  priority: trimmedOrNull,
  acceptance_criteria: z.array(z.string().max(2000)).catch([]).default([]),
  current_worker: trimmedOrNull,
  /**
   * Who the task belongs to, independent of whether anything is running it: the owner,
   * an agent, a person. Unset is not "nobody" — it is "not recorded", which the board
   * says rather than guessing.
   */
  assignee: trimmedOrNull,
  // Run state Raph may record. When absent the board derives it from Orca and the
  // worktree's refs instead, so a task file that was never updated still shows the run.
  branch: trimmedOrNull,
  candidate_commit: trimmedOrNull,
  baseline_sha: trimmedOrNull,
  blocker: trimmedOrNull,
  owner_decision_required: z.boolean().catch(false).default(false),
  qa_state: trimmedOrNull,
  completed_at: trimmedOrNull,
  updated_at: trimmedOrNull,
})

export const raphTasksFileSchema = z.object({
  schema: z.string().max(100),
  project_id: z.string().max(100),
  tasks: z.array(raphTaskSchema).default([]),
})

// --- The control console (Slice 3) -------------------------------------------------
// Every write goes through `orca-raph`, never `orca`, so the wrapper's allowlist,
// provenance injection and caps apply. Actions that registry.yaml marks
// `explicit_user_approval` are recorded as requests here and executed by the owner.

export const consoleBackends = ['cx', 'codex', 'cc', 'claude'] as const
export type ConsoleBackend = (typeof consoleBackends)[number]

/** Mirrors orca-raph's own `spawn` contract; flags it sets itself are not accepted. */
export const consoleSpawnRequestSchema = z.object({
  task: z.string().trim().min(1).max(4000),
  backend: z.enum(consoleBackends),
  dir: z.string().trim().min(1).max(4096),
  baseBranch: z.string().regex(/^[A-Za-z0-9._/-]{1,100}$/).optional(),
  replyThread: z.string().regex(/^[A-Za-z0-9._:-]{1,100}$/).optional(),
})
export type ConsoleSpawnRequest = z.infer<typeof consoleSpawnRequestSchema>

export const consoleSteerRequestSchema = z.object({
  worker: z.string().regex(workerNamePattern),
  message: z.string().trim().min(1).max(4000),
})
export type ConsoleSteerRequest = z.infer<typeof consoleSteerRequestSchema>

export const consoleDiagnosticSchema = z.object({
  worker: z.string().regex(workerNamePattern),
})

/** Keys of orca-raph.env the console may show, and propose a change to. */
export const consoleSettingKeys = [
  'ORCA_RAPH_PROJECT_ROOTS',
  'ORCA_RAPH_PROJECTS_DIR',
  'ORCA_RAPH_SESSION_PREFIX',
  'ORCA_RAPH_DEFAULT_SESSION',
  'ORCA_CANARY_ROOT',
  'ORCA_WORKER_PATH',
  'ORCA_TMUX_TMPDIR',
  'ORCA_TMUX_SESSION',
] as const
export type ConsoleSettingKey = (typeof consoleSettingKeys)[number]

/** Actions the console records for the owner instead of running them itself. */
export const approvalActions = ['kill', 'gc', 'settings'] as const
export type ApprovalAction = (typeof approvalActions)[number]

export const approvalRequestInputSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('kill'),
    worker: z.string().regex(workerNamePattern),
    reason: z.string().trim().min(1).max(500),
  }),
  z.object({
    action: z.literal('gc'),
    sessionId: z.string().regex(/^[A-Za-z0-9._:-]{1,100}$/).optional(),
    reason: z.string().trim().min(1).max(500),
  }),
  z.object({
    action: z.literal('settings'),
    key: z.enum(consoleSettingKeys),
    value: z.string().trim().min(1).max(500).regex(/^[^\r\n]*$/),
    reason: z.string().trim().min(1).max(500),
  }),
])
export type ApprovalRequestInput = z.infer<typeof approvalRequestInputSchema>

export const approvalStatuses = ['pending', 'withdrawn'] as const
export type ApprovalStatus = (typeof approvalStatuses)[number]

export interface ApprovalRequest {
  id: number
  createdAt: string
  action: ApprovalAction
  summary: string
  /** The exact command the owner runs to carry the request out. */
  command: string
  reason: string
  status: ApprovalStatus
  requestedBy: string
  withdrawnAt: string | null
}

export interface ConsoleError { code: string; message: string }

/**
 * One Orca worker as `state.json` records it, with live status from the event journal.
 * `state.json` is advisory: it holds workers marked running that stopped weeks ago, so
 * `lastEvent`/`stale` are the live signal and `advisory` says so in the payload.
 */
export interface ConsoleWorker {
  name: string
  backend: string | null
  depth: number
  spawnedBy: string | null
  orchestrator: string | null
  sessionId: string | null
  status: string | null
  task: string | null
  dir: string | null
  workdir: string | null
  paneId: string | null
  startedAt: string | null
  doneReported: boolean
  processExited: boolean
  lastEvent: string | null
  lastEventAt: string | null
  stale: boolean
  /** Orca refuses `kill` on an L0 orchestrator entry, so the console must not offer it. */
  killable: boolean
}

export interface ConsoleWorkers {
  workers: ConsoleWorker[]
  errors: ConsoleError[]
  advisory: true
  observedAt: string
}

export interface ConsoleCommandResult {
  action: string
  stdout: string
  stderr: string
  ranAt: string
}

export interface ConsoleSettings {
  path: string
  values: Array<{ key: ConsoleSettingKey; value: string | null }>
  editable: ConsoleSettingKey[]
  errors: ConsoleError[]
  observedAt: string
}
