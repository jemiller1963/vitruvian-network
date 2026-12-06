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
  priority: TaskPriority
  progress: number
  description: string
  projectId: string
  epicId: string | null
  rawStatus: string
  blocker: string | null
  ownerDecisionRequired: boolean
  qaState: string | null
  lastEvent: string | null
  lastEventAt: string | null
  stale: boolean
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
