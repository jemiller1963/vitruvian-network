import path from 'node:path'
import { parse as parseYaml } from 'yaml'
import { isStaleEvent, readCapped, readLastEvent } from './orca-events.js'
import {
  projectIdPattern,
  raphTasksFileSchema,
  workerNamePattern,
  type BoardColumn,
  type BoardError,
  type BoardProject,
  type BoardProjects,
  type BoardTask,
  type BoardTasks,
  type TaskPriority,
} from '../shared/contracts.js'

const MAX_REGISTRY_BYTES = 1024 * 1024
const MAX_TASKS_BYTES = 8 * 1024 * 1024
const MAX_STATE_BYTES = 16 * 1024 * 1024

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function string(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null
}

function reason(error: unknown): string {
  const code = record(error).code
  if (typeof code === 'string') return code
  return error instanceof Error ? error.message.slice(0, 200) : 'unknown error'
}

/**
 * Raph writes `priority` as P0..P3. The board's own vocabulary is low/medium/high/urgent,
 * and `TaskCard` indexes a lookup table with it, so an unmapped value must not reach the UI.
 */
function priority(value: string | null): TaskPriority {
  switch ((value ?? '').trim().toUpperCase()) {
    case 'P0':
    case 'URGENT':
      return 'urgent'
    case 'P1':
    case 'HIGH':
      return 'high'
    case 'P3':
    case 'LOW':
      return 'low'
    default:
      return 'medium'
  }
}

/**
 * The column is derived from the fields Raph actually maintains, never from `status` —
 * the live file carries only `READY`, so a status map would be guesswork.
 *
 * Precedence is deliberate: something waiting on the owner outranks everything, because
 * that is the one state the board exists to surface. A contradictory task (completed and
 * blocked) therefore shows as needing input rather than silently reading as finished.
 */
function column(task: {
  owner_decision_required: boolean
  blocker: string | null
  completed_at: string | null
  current_worker: string | null
}): BoardColumn {
  if (task.owner_decision_required || task.blocker) return 'needsInput'
  if (task.completed_at) return 'done'
  if (task.current_worker) return 'doing'
  return 'todo'
}

interface LoadedProject {
  project: BoardProject
  tasks: BoardTask[]
}

export class TaskAdapter {
  constructor(private config: AdapterConfig) {}

  async projects(): Promise<BoardProjects> {
    const { projects, errors } = await this.load()
    return { projects: projects.map((entry) => entry.project), errors, observedAt: new Date().toISOString() }
  }

  async board(): Promise<BoardTasks> {
    const { projects, errors } = await this.load()
    return { tasks: projects.flatMap((entry) => entry.tasks), errors, observedAt: new Date().toISOString() }
  }

  /** One read of the registry and every task file, so both endpoints always agree. */
  private async load(): Promise<{ projects: LoadedProject[]; errors: BoardError[] }> {
    const errors: BoardError[] = []
    const registry = await this.readRegistry(errors)
    const state = await this.readOrcaState(errors)
    const projects: LoadedProject[] = []

    for (const [id, entry] of registry) {
      if (!projectIdPattern.test(id)) {
        errors.push({
          projectId: id.slice(0, 100),
          code: 'PROJECT_ID_REJECTED',
          message: 'Project id is not a safe path component and was not read.',
        })
        continue
      }
      const source = record(entry)
      const tasks = await this.readTasks(id, errors)
      this.reportUnclaimedWorkers(id, string(source.execution_repo_linux), tasks, state, errors)
      projects.push({
        project: {
          id,
          displayName: string(source.display_name) ?? id,
          status: string(source.status),
          protectedBranch: string(source.protected_branch),
          executionRepo: string(source.execution_repo_linux),
          taskCount: tasks.length,
        },
        tasks,
      })
    }
    return { projects, errors }
  }

  /**
   * `state.json` is advisory: defect 2 of the plan is that it lists workers as `running`
   * that exited weeks ago, so it is never a source of run status for a task. It is read
   * for one purpose — to notice a worker Orca believes is live that no task claims. That
   * is the signature of work dispatched without the task file being updated, and without
   * this check the board shows nothing at all while a worker runs.
   */
  private async readOrcaState(errors: BoardError[]): Promise<Record<string, unknown>> {
    let raw: string
    try {
      raw = await readCapped(this.config.orcaStatePath, MAX_STATE_BYTES)
    } catch (error) {
      // No state file is normal: the daemon may never have run on this machine.
      if (record(error).code === 'ENOENT') return {}
      errors.push({
        projectId: '*',
        code: 'ORCA_STATE_UNREADABLE',
        message: `Orca worker state could not be read (${reason(error)}); unclaimed workers are not reported.`,
      })
      return {}
    }
    try {
      return record(JSON.parse(raw))
    } catch (error) {
      errors.push({
        projectId: '*',
        code: 'ORCA_STATE_UNREADABLE',
        message: `Orca worker state is not valid JSON (${reason(error)}); unclaimed workers are not reported.`,
      })
      return {}
    }
  }

  /** A worker inside the project's execution repo that no task names is reported, never dropped. */
  private reportUnclaimedWorkers(
    id: string,
    executionRepo: string | null,
    tasks: BoardTask[],
    state: Record<string, unknown>,
    errors: BoardError[],
  ): void {
    if (!executionRepo) return
    const claimed = new Set(tasks.map((task) => task.assignedAgent).filter(Boolean))
    const unclaimed = Object.entries(state)
      .filter(([name, value]) => {
        if (claimed.has(name) || !workerNamePattern.test(name)) return false
        const entry = record(value)
        if (!(Number(entry.depth) > 0)) return false
        // Not just `running`: a worker that went quiet is marked `blocked`, which is
        // exactly the case this warning exists for — work dispatched, nobody claiming
        // it, and now stalled. Only an accounted-for run is skipped.
        if (entry.status === 'done' || entry.status === 'dead' || entry.process_exited === true) return false
        const directory = string(entry.dir) ?? string(entry.workdir)
        return directory === executionRepo || (directory ?? '').startsWith(`${executionRepo}${path.sep}`)
      })
      .map(([name]) => name)
      .sort()
    if (unclaimed.length === 0) return
    errors.push({
      projectId: id,
      code: 'WORKERS_UNCLAIMED',
      message:
        `Orca reports ${unclaimed.length} unfinished worker(s) in this project that no task claims ` +
        `(${unclaimed.slice(0, 10).join(', ')}). The task file was not updated when the work was dispatched.`,
    })
  }

  private async readRegistry(errors: BoardError[]): Promise<Array<[string, unknown]>> {
    let raw: string
    try {
      raw = await readCapped(this.config.projectRegistryPath, MAX_REGISTRY_BYTES)
    } catch (error) {
      errors.push({
        projectId: '*',
        code: 'REGISTRY_UNREADABLE',
        message: `Project registry could not be read (${reason(error)}).`,
      })
      return []
    }
    let parsed: unknown
    try {
      parsed = parseYaml(raw)
    } catch (error) {
      errors.push({
        projectId: '*',
        code: 'REGISTRY_INVALID',
        message: `Project registry is not valid YAML (${reason(error)}).`,
      })
      return []
    }
    const projects = record(record(parsed).projects)
    if (Object.keys(projects).length === 0) {
      errors.push({
        projectId: '*',
        code: 'REGISTRY_INVALID',
        message: 'Project registry holds no projects: map.',
      })
      return []
    }
    return Object.entries(projects)
  }

  private async readTasks(id: string, errors: BoardError[]): Promise<BoardTask[]> {
    const file = path.join(this.config.raphProjectsDir, id, 'tasks.json')
    let raw: string
    try {
      raw = await readCapped(file, MAX_TASKS_BYTES)
    } catch (error) {
      // A project with no task file yet is normal and is not an error.
      if (record(error).code === 'ENOENT') return []
      errors.push({
        projectId: id,
        code: 'TASKS_UNREADABLE',
        message: `Task file could not be read (${reason(error)}).`,
      })
      return []
    }

    const parsed = raphTasksFileSchema.safeParse(((): unknown => {
      try {
        return JSON.parse(raw)
      } catch {
        return null
      }
    })())
    if (!parsed.success) {
      errors.push({
        projectId: id,
        code: 'TASKS_INVALID',
        message: 'Task file is not valid devatomic-tasks JSON; its tasks are not shown.',
      })
      return []
    }
    if (parsed.data.project_id !== id) {
      errors.push({
        projectId: id,
        code: 'TASKS_INVALID',
        message: `Task file declares project_id "${parsed.data.project_id.slice(0, 100)}"; its tasks are not shown.`,
      })
      return []
    }

    const tasks: BoardTask[] = []
    for (const task of parsed.data.tasks) {
      const last = await readLastEvent(this.config.orcaEventsDir, task.current_worker)
      // A claimed worker with no journal entry at all is silence, not activity. Nothing
      // guarantees a worker ever reports: `orca report` is absent from the worker PATH,
      // and the launcher's own report line is unreachable while an interactive agent
      // waits after its turn. Rendering that as a running task is the same lie as
      // trusting `state.json`, so it is reported stale.
      const unreported = task.current_worker !== null && last.at === null
      tasks.push({
        id: task.task_id,
        title: task.title,
        columnId: column(task),
        assignedAgent: task.current_worker ?? '',
        priority: priority(task.priority),
        progress: Math.round(task.progress),
        description: task.acceptance_criteria.join('\n'),
        projectId: id,
        epicId: task.epic_id,
        rawStatus: task.status,
        blocker: task.blocker,
        ownerDecisionRequired: task.owner_decision_required,
        qaState: task.qa_state,
        lastEvent: last.event,
        lastEventAt: last.at,
        stale: unreported || isStaleEvent(last.at, this.config.orcaStaleEventMs),
        updatedAt: task.updated_at,
      })
    }
    return tasks
  }

}

export type AdapterConfig = Pick<
  import('./config.js').AppConfig,
  'raphProjectsDir' | 'projectRegistryPath' | 'orcaEventsDir' | 'orcaStaleEventMs' | 'orcaStatePath'
>
