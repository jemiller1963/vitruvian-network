import path from 'node:path'
import { parse as parseYaml } from 'yaml'
import { isStaleEvent, readCapped, readLastEvent } from './orca-events.js'
import { readWorktreeRun, resolveRef } from './worktree.js'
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

interface DerivedRun {
  worker: string
  branch: string
  head: string | null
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
      const executionRepo = string(source.execution_repo_linux)
      const workers = this.projectWorkers(executionRepo, state)
      const { runs, unjoined } = await this.deriveRuns(workers)
      const protectedHead = executionRepo
        ? await resolveRef(path.join(executionRepo, '.git'), string(source.protected_branch) ?? 'main')
        : null
      const displayName = string(source.display_name) ?? id
      const tasks = await this.readTasks(id, displayName, runs, protectedHead, errors)
      this.reportUnclaimedWorkers(id, unjoined, tasks, errors)
      projects.push({
        project: {
          id,
          displayName,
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

  /**
   * Workers Orca believes are live inside this project's execution repo. `state.json`
   * is advisory about *status* (defect 2: it lists workers that exited weeks ago), so a
   * record only ever nominates a worker to look at; the worktree and the event journal
   * decide what is true about it.
   */
  private projectWorkers(
    executionRepo: string | null,
    state: Record<string, unknown>,
  ): Array<[string, Record<string, unknown>]> {
    if (!executionRepo) return []
    return Object.entries(state)
      .filter(([name, value]) => {
        if (!workerNamePattern.test(name)) return false
        const entry = record(value)
        if (!(Number(entry.depth) > 0)) return false
        // Not just `running`: a worker that went quiet is marked `blocked`, which is
        // exactly the case this exists for — work dispatched and now stalled. Only an
        // accounted-for run is skipped.
        if (entry.status === 'done' || entry.status === 'dead' || entry.process_exited === true) return false
        const directory = string(entry.dir) ?? string(entry.workdir)
        return directory === executionRepo || (directory ?? '').startsWith(`${executionRepo}${path.sep}`)
      })
      .map(([name, value]): [string, Record<string, unknown>] => [name, record(value)])
      .sort(([a], [b]) => a.localeCompare(b))
  }

  /**
   * Join live workers to tasks through the branch their worktree is on. The task file
   * is authoritative for what a task *is* and for every judgement about it; which
   * worker is running it, on what branch, at what commit are observations the execution
   * system already holds, and transcribing them by hand is the step that keeps being
   * missed. A worker whose branch does not yield a task id is returned unjoined so it
   * can be reported rather than disappear.
   */
  private async deriveRuns(
    workers: Array<[string, Record<string, unknown>]>,
  ): Promise<{ runs: Map<string, DerivedRun>; unjoined: string[] }> {
    const runs = new Map<string, DerivedRun>()
    const unjoined: string[] = []
    for (const [name, entry] of workers) {
      const worktree = string(entry.workdir) ?? string(entry.dir)
      const run = worktree ? await readWorktreeRun(worktree) : null
      // Two workers on one task is not a join the board can resolve, so the first wins
      // and the rest are reported: silently preferring one would hide a real conflict.
      if (!run || runs.has(run.taskId)) {
        unjoined.push(name)
        continue
      }
      runs.set(run.taskId, { worker: name, branch: run.branch, head: run.head })
    }
    return { runs, unjoined }
  }

  /**
   * A live worker that no task claims is reported, never dropped. "Claims" means either
   * way a task can own a worker: named in the file's `current_worker`, or joined to it
   * through the branch. A name Raph recorded is authoritative even when the branch join
   * fails, so the file's claim is checked here rather than inside the derivation.
   */
  private reportUnclaimedWorkers(
    id: string,
    unjoined: string[],
    tasks: BoardTask[],
    errors: BoardError[],
  ): void {
    const claimed = new Set(tasks.map((task) => task.assignedAgent).filter(Boolean))
    unjoined = unjoined.filter((name) => !claimed.has(name))
    if (unjoined.length === 0) return
    errors.push({
      projectId: id,
      code: 'WORKERS_UNCLAIMED',
      message:
        `Orca reports ${unjoined.length} unfinished worker(s) in this project that no task claims ` +
        `(${unjoined.slice(0, 10).join(', ')}). Their branch does not name a task, so the work ` +
        `cannot be shown on a card.`,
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

  private async readTasks(
    id: string,
    displayName: string,
    runs: Map<string, DerivedRun>,
    protectedHead: string | null,
    errors: BoardError[],
  ): Promise<BoardTask[]> {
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
      // A value Raph recorded always wins: the derivation fills gaps, it does not
      // overrule the orchestrator.
      const run = runs.get(task.task_id) ?? null
      const worker = task.current_worker ?? run?.worker ?? null
      const runStateDerived = task.current_worker === null && run !== null
      // A commit is only a candidate once the branch has moved off the protected
      // branch; equal heads mean the branch exists and nothing has landed on it.
      const head = run?.head && run.head !== protectedHead ? run.head : null
      const last = await readLastEvent(this.config.orcaEventsDir, worker)
      // A claimed worker with no journal entry at all is silence, not activity. Nothing
      // guarantees a worker ever reports: `orca report` is absent from the worker PATH,
      // and the launcher's own report line is unreachable while an interactive agent
      // waits after its turn. Rendering that as a running task is the same lie as
      // trusting `state.json`, so it is reported stale.
      const unreported = worker !== null && last.at === null
      tasks.push({
        id: task.task_id,
        title: task.title,
        columnId: column({ ...task, current_worker: worker }),
        assignedAgent: worker ?? '',
        // A recorded assignee always wins. The worker is the fallback, not the source:
        // whoever is executing the task holds it, but when the run ends the name goes
        // with it, so the two are reported apart.
        assignee: task.assignee ?? worker,
        assigneeDerived: task.assignee === null && worker !== null,
        priority: priority(task.priority),
        progress: Math.round(task.progress),
        description: task.acceptance_criteria.join('\n'),
        projectId: id,
        projectName: displayName,
        epicId: task.epic_id,
        rawStatus: task.status,
        blocker: task.blocker,
        ownerDecisionRequired: task.owner_decision_required,
        qaState: task.qa_state,
        lastEvent: last.event,
        lastEventAt: last.at,
        stale: unreported || isStaleEvent(last.at, this.config.orcaStaleEventMs),
        branch: task.branch ?? run?.branch ?? null,
        candidateCommit: task.candidate_commit ?? head,
        runStateDerived,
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
