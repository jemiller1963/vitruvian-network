import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { TaskAdapter, type AdapterConfig } from './tasks.js'

const cleanup: Array<() => Promise<void> | void> = []

// Real 40-hex object names: resolveRef rejects anything else, so a placeholder would
// silently read as "no commit" and the assertions would pass for the wrong reason.
const HEAD_SHA = 'c'.repeat(40)
const MAIN_SHA = 'b'.repeat(40)

afterEach(async () => {
  for (const action of cleanup.splice(0).reverse()) await action()
})

interface RawTask {
  task_id: string
  title: string
  [key: string]: unknown
}

async function fixture(options: {
  registry?: string
  projects?: Record<string, unknown>
  events?: Record<string, string>
  staleMs?: number
  orcaState?: unknown
  /**
   * Builds a real repo + linked worktree on disk, registers the worker in Orca state
   * with that worktree's absolute path, and resolves `__REPO__` in `registry` to it.
   */
  repo?: { worker: string; branch: string; head: string; protectedHead?: string }
} = {}) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'vitruvian-tasks-'))
  cleanup.push(() => fs.rm(directory, { recursive: true, force: true }))

  const config: AdapterConfig = {
    raphProjectsDir: path.join(directory, 'projects'),
    projectRegistryPath: path.join(directory, 'registry.yaml'),
    orcaEventsDir: path.join(directory, 'events'),
    orcaStaleEventMs: options.staleMs ?? 3_600_000,
    orcaStatePath: path.join(directory, 'state.json'),
  }

  const repoPath = path.join(directory, 'repo')
  if (options.repo) {
    const { worker, branch, head, protectedHead } = options.repo
    const gitDir = path.join(repoPath, '.git')
    const linked = path.join(gitDir, 'worktrees', worker)
    const worktree = path.join(repoPath, '.worktrees', worker)
    await fs.mkdir(path.join(gitDir, 'refs', 'heads', path.dirname(branch)), { recursive: true })
    await fs.writeFile(path.join(gitDir, 'refs', 'heads', branch), `${head}\n`)
    await fs.writeFile(path.join(gitDir, 'refs', 'heads', 'main'), `${protectedHead ?? MAIN_SHA}\n`)
    await fs.mkdir(linked, { recursive: true })
    await fs.writeFile(path.join(linked, 'HEAD'), `ref: refs/heads/${branch}\n`)
    await fs.writeFile(path.join(linked, 'commondir'), '../..\n')
    await fs.mkdir(worktree, { recursive: true })
    await fs.writeFile(path.join(worktree, '.git'), `gitdir: ${linked}\n`)
    await fs.writeFile(
      config.orcaStatePath,
      JSON.stringify({
        ...(typeof options.orcaState === 'object' && options.orcaState !== null ? options.orcaState : {}),
        [worker]: { depth: 1, status: 'running', process_exited: false, workdir: worktree },
      }),
    )
  } else if (options.orcaState !== undefined) {
    await fs.writeFile(
      config.orcaStatePath,
      typeof options.orcaState === 'string' ? options.orcaState : JSON.stringify(options.orcaState),
    )
  }

  if (options.registry !== undefined) {
    await fs.writeFile(config.projectRegistryPath, options.registry.replaceAll('__REPO__', repoPath))
  }
  for (const [id, body] of Object.entries(options.projects ?? {})) {
    await fs.mkdir(path.join(config.raphProjectsDir, id), { recursive: true })
    await fs.writeFile(
      path.join(config.raphProjectsDir, id, 'tasks.json'),
      typeof body === 'string' ? body : JSON.stringify(body),
    )
  }
  if (options.events) {
    await fs.mkdir(config.orcaEventsDir, { recursive: true })
    for (const [worker, body] of Object.entries(options.events)) {
      await fs.writeFile(path.join(config.orcaEventsDir, `${worker}.jsonl`), body)
    }
  }
  return new TaskAdapter(config)
}

const registry = (ids: string[]) =>
  ['version: 1', 'projects:', ...ids.map((id) => `  ${id}:\n    display_name: ${id} shown\n    status: active\n    protected_branch: main`)].join('\n')

const tasksFile = (projectId: string, tasks: RawTask[]) => ({
  schema: 'devatomic-tasks/v1.1',
  project_id: projectId,
  tasks,
})

const task = (overrides: Partial<RawTask> & { task_id: string }): RawTask => ({
  title: `title of ${overrides.task_id}`,
  epic_id: 'E-01',
  status: 'READY',
  progress: 0,
  priority: 'P2',
  acceptance_criteria: ['first criterion', 'second criterion'],
  current_worker: null,
  blocker: null,
  owner_decision_required: false,
  qa_state: 'not_started',
  completed_at: null,
  updated_at: '2026-11-09T00:00:00Z',
  ...overrides,
})

describe('TaskAdapter', () => {
  it('reads the registry and each project task file', async () => {
    const adapter = await fixture({
      registry: registry(['alpha', 'beta']),
      projects: {
        alpha: tasksFile('alpha', [task({ task_id: 'T-001' })]),
        beta: tasksFile('beta', [task({ task_id: 'T-002' }), task({ task_id: 'T-003' })]),
      },
    })

    const board = await adapter.board()
    expect(board.errors).toEqual([])
    expect(board.tasks.map((item) => item.id)).toEqual(['T-001', 'T-002', 'T-003'])
    expect(board.tasks[0]).toMatchObject({
      projectId: 'alpha',
      projectName: 'alpha shown',
      title: 'title of T-001',
      columnId: 'todo',
      priority: 'medium',
      epicId: 'E-01',
      rawStatus: 'READY',
      assignedAgent: '',
      description: 'first criterion\nsecond criterion',
    })
    // The board labels and groups by project from this one read, so the name on a task
    // must be the same name the project endpoint reports for it.
    expect(board.tasks.map((item) => item.projectName)).toEqual([
      'alpha shown',
      'beta shown',
      'beta shown',
    ])

    const projects = await adapter.projects()
    expect(projects.projects).toEqual([
      { id: 'alpha', displayName: 'alpha shown', status: 'active', protectedBranch: 'main', executionRepo: null, taskCount: 1 },
      { id: 'beta', displayName: 'beta shown', status: 'active', protectedBranch: 'main', executionRepo: null, taskCount: 2 },
    ])
  })

  it('falls back to the project id when the registry declares no display name', async () => {
    const adapter = await fixture({
      registry: ['version: 1', 'projects:', '  gamma:', '    status: active', '    protected_branch: main'].join('\n'),
      projects: { gamma: tasksFile('gamma', [task({ task_id: 'T-009' })]) },
    })

    const board = await adapter.board()
    expect(board.errors).toEqual([])
    expect(board.tasks[0]).toMatchObject({ projectId: 'gamma', projectName: 'gamma' })
    expect((await adapter.projects()).projects[0]).toMatchObject({ displayName: 'gamma' })
  })

  it('reports the recorded assignee, and falls back to the worker as derived', async () => {
    const adapter = await fixture({
      registry: registry(['alpha']),
      projects: {
        alpha: tasksFile('alpha', [
          task({ task_id: 'recorded', assignee: 'owner' }),
          // A recorded assignee is not overruled by whoever happens to be running it.
          task({ task_id: 'both', assignee: 'owner', current_worker: 'max' }),
          task({ task_id: 'worker-only', current_worker: 'max' }),
          task({ task_id: 'neither' }),
          task({ task_id: 'blank', assignee: '   ' }),
        ]),
      },
    })

    const board = await adapter.board()
    const byId = Object.fromEntries(board.tasks.map((item) => [item.id, item]))
    expect(byId.recorded).toMatchObject({ assignee: 'owner', assigneeDerived: false })
    expect(byId.both).toMatchObject({ assignee: 'owner', assigneeDerived: false, assignedAgent: 'max' })
    expect(byId['worker-only']).toMatchObject({ assignee: 'max', assigneeDerived: true })
    // Unrecorded is reported as unrecorded: the board never invents a holder.
    expect(byId.neither).toMatchObject({ assignee: null, assigneeDerived: false })
    expect(byId.blank).toMatchObject({ assignee: null, assigneeDerived: false })
  })

  it('derives the column from the fields Raph maintains, not from status', async () => {
    const adapter = await fixture({
      registry: registry(['alpha']),
      projects: {
        alpha: tasksFile('alpha', [
          task({ task_id: 'plain' }),
          task({ task_id: 'running', current_worker: 'gem' }),
          task({ task_id: 'finished', completed_at: '2026-11-10T00:00:00Z' }),
          task({ task_id: 'blocked', blocker: 'needs a credential' }),
          task({ task_id: 'decision', owner_decision_required: true }),
          // Contradictory on purpose: finished but still awaiting the owner.
          task({ task_id: 'both', completed_at: '2026-11-10T00:00:00Z', owner_decision_required: true }),
          // Contradictory on purpose: finished but a worker is still attached.
          task({ task_id: 'lingering', completed_at: '2026-11-10T00:00:00Z', current_worker: 'gem' }),
        ]),
      },
    })

    const columns = Object.fromEntries((await adapter.board()).tasks.map((item) => [item.id, item.columnId]))
    expect(columns).toEqual({
      plain: 'todo',
      running: 'doing',
      finished: 'done',
      blocked: 'needsInput',
      decision: 'needsInput',
      both: 'needsInput',
      lingering: 'done',
    })
  })

  it('maps P0-P3 priorities onto the vocabulary the card can render', async () => {
    const adapter = await fixture({
      registry: registry(['alpha']),
      projects: {
        alpha: tasksFile('alpha', [
          task({ task_id: 'a', priority: 'P0' }),
          task({ task_id: 'b', priority: 'P1' }),
          task({ task_id: 'c', priority: 'P2' }),
          task({ task_id: 'd', priority: 'P3' }),
          task({ task_id: 'e', priority: 'nonsense' }),
          task({ task_id: 'f', priority: null }),
        ]),
      },
    })

    expect((await adapter.board()).tasks.map((item) => item.priority)).toEqual([
      'urgent',
      'high',
      'medium',
      'low',
      'medium',
      'medium',
    ])
  })

  it('treats a project with no task file as empty, not as an error', async () => {
    const adapter = await fixture({ registry: registry(['alpha']) })
    const board = await adapter.board()
    expect(board.tasks).toEqual([])
    expect(board.errors).toEqual([])
    expect((await adapter.projects()).projects[0]).toMatchObject({ id: 'alpha', taskCount: 0 })
  })

  it('reports an unreadable task file instead of returning a shorter list', async () => {
    const adapter = await fixture({
      registry: registry(['alpha', 'beta']),
      projects: {
        alpha: '{ this is not json',
        beta: tasksFile('beta', [task({ task_id: 'T-002' })]),
      },
    })

    const board = await adapter.board()
    expect(board.tasks.map((item) => item.id)).toEqual(['T-002'])
    expect(board.errors).toEqual([
      {
        projectId: 'alpha',
        code: 'TASKS_INVALID',
        message: 'Task file is not valid devatomic-tasks JSON; its tasks are not shown.',
      },
    ])
  })

  it('refuses a task file that declares a different project', async () => {
    const adapter = await fixture({
      registry: registry(['alpha']),
      projects: { alpha: tasksFile('somewhere-else', [task({ task_id: 'T-001' })]) },
    })

    const board = await adapter.board()
    expect(board.tasks).toEqual([])
    expect(board.errors[0]).toMatchObject({ projectId: 'alpha', code: 'TASKS_INVALID' })
    expect(board.errors[0].message).toContain('somewhere-else')
  })

  it('never reads a project id that is not a safe path component', async () => {
    const adapter = await fixture({
      registry: ['version: 1', 'projects:', '  ../../etc:', '    display_name: traversal', '  alpha:', '    display_name: fine'].join('\n'),
      projects: { alpha: tasksFile('alpha', [task({ task_id: 'T-001' })]) },
    })

    const board = await adapter.board()
    expect(board.tasks.map((item) => item.id)).toEqual(['T-001'])
    expect(board.errors).toEqual([
      { projectId: '../../etc', code: 'PROJECT_ID_REJECTED', message: 'Project id is not a safe path component and was not read.' },
    ])
    expect((await adapter.projects()).projects.map((item) => item.id)).toEqual(['alpha'])
  })

  it('reports a missing or empty registry rather than an empty board', async () => {
    const missing = await fixture({})
    const absent = await missing.board()
    expect(absent.tasks).toEqual([])
    expect(absent.errors[0]).toMatchObject({ projectId: '*', code: 'REGISTRY_UNREADABLE' })

    const empty = await fixture({ registry: 'version: 1\ndefaults:\n  worker_backend: codex\n' })
    expect((await empty.board()).errors[0]).toMatchObject({ projectId: '*', code: 'REGISTRY_INVALID' })
  })

  it('overlays the last Orca event for the attached worker', async () => {
    const recent = new Date(Date.now() - 60_000).toISOString()
    const adapter = await fixture({
      registry: registry(['alpha']),
      projects: {
        alpha: tasksFile('alpha', [
          task({ task_id: 'live', current_worker: 'gem' }),
          task({ task_id: 'quiet', current_worker: 'hex' }),
          task({ task_id: 'unknown-worker', current_worker: 'nobody' }),
        ]),
      },
      events: {
        gem: [
          JSON.stringify({ event: 'heartbeat', message: 'x', source: 'agent', timestamp: '2026-11-05T04:00:00Z' }),
          JSON.stringify({ event: 'blocked', message: 'y', source: 'agent', timestamp: recent }),
          '',
        ].join('\n'),
        hex: JSON.stringify({ event: 'done', source: 'agent', timestamp: '2026-11-05T04:25:47Z' }),
      },
    })

    const byId = Object.fromEntries((await adapter.board()).tasks.map((item) => [item.id, item]))
    expect(byId.live).toMatchObject({ lastEvent: 'blocked', lastEventAt: recent, stale: false, assignedAgent: 'gem' })
    expect(byId.quiet).toMatchObject({ lastEvent: 'done', lastEventAt: '2026-11-05T04:25:47Z', stale: true })
    // A claimed worker that has never reported is silence, not activity.
    expect(byId['unknown-worker']).toMatchObject({ lastEvent: null, lastEventAt: null, stale: true })
  })

  it('reports a claimed worker with no journal as stale rather than running', async () => {
    const adapter = await fixture({
      registry: registry(['alpha']),
      projects: {
        alpha: tasksFile('alpha', [
          task({ task_id: 'claimed', current_worker: 'max' }),
          task({ task_id: 'unclaimed', current_worker: null }),
        ]),
      },
    })

    const byId = Object.fromEntries((await adapter.board()).tasks.map((item) => [item.id, item]))
    expect(byId.claimed).toMatchObject({ columnId: 'doing', lastEvent: null, stale: true })
    // No worker, no claim of staleness.
    expect(byId.unclaimed).toMatchObject({ columnId: 'todo', lastEvent: null, stale: false })
  })

  it('reports an Orca worker in the project repo that no task claims', async () => {
    const adapter = await fixture({
      registry: [
        'version: 1',
        'projects:',
        '  alpha:',
        '    display_name: alpha shown',
        '    status: active',
        '    protected_branch: main',
        '    execution_repo_linux: /srv/devatomic/projects/alpha',
      ].join('\n'),
      projects: { alpha: tasksFile('alpha', [task({ task_id: 'T-001', current_worker: null })]) },
      orcaState: {
        max: {
          name: 'max',
          depth: 1,
          status: 'running',
          process_exited: false,
          dir: '/srv/devatomic/projects/alpha/.worktrees/max',
        },
      },
    })

    const board = await adapter.board()
    expect(board.errors).toHaveLength(1)
    expect(board.errors[0]).toMatchObject({ projectId: 'alpha', code: 'WORKERS_UNCLAIMED' })
    expect(board.errors[0]?.message).toContain('max')
  })

  it('does not report a worker a task already claims, an L0 record, or another repo', async () => {
    const adapter = await fixture({
      registry: [
        'version: 1',
        'projects:',
        '  alpha:',
        '    display_name: alpha shown',
        '    status: active',
        '    protected_branch: main',
        '    execution_repo_linux: /srv/devatomic/projects/alpha',
      ].join('\n'),
      projects: { alpha: tasksFile('alpha', [task({ task_id: 'T-001', current_worker: 'max' })]) },
      orcaState: {
        max: { depth: 1, status: 'running', dir: '/srv/devatomic/projects/alpha/.worktrees/max' },
        taj: { depth: 0, status: 'running', dir: '/srv/devatomic/projects/alpha' },
        other: { depth: 1, status: 'running', dir: '/srv/devatomic/projects/alpha-other/.worktrees/other' },
        gone: { depth: 1, status: 'running', process_exited: true, dir: '/srv/devatomic/projects/alpha/.worktrees/gone' },
        finished: { depth: 1, status: 'done', dir: '/srv/devatomic/projects/alpha/.worktrees/finished' },
      },
    })

    expect((await adapter.board()).errors).toEqual([])
  })

  it('reports an unclaimed worker that has gone quiet, not only a running one', async () => {
    const adapter = await fixture({
      registry: [
        'version: 1',
        'projects:',
        '  alpha:',
        '    display_name: alpha shown',
        '    status: active',
        '    protected_branch: main',
        '    execution_repo_linux: /srv/devatomic/projects/alpha',
      ].join('\n'),
      projects: { alpha: tasksFile('alpha', [task({ task_id: 'T-001', current_worker: null })]) },
      orcaState: {
        quiet: {
          depth: 1,
          status: 'blocked',
          process_exited: false,
          dir: '/srv/devatomic/projects/alpha/.worktrees/quiet',
        },
      },
    })

    const board = await adapter.board()
    expect(board.errors).toHaveLength(1)
    expect(board.errors[0]).toMatchObject({ projectId: 'alpha', code: 'WORKERS_UNCLAIMED' })
    expect(board.errors[0]?.message).toContain('quiet')
  })

  it('reports unreadable Orca state instead of silently dropping the cross-check', async () => {
    const adapter = await fixture({
      registry: registry(['alpha']),
      projects: { alpha: tasksFile('alpha', [task({ task_id: 'T-001' })]) },
      orcaState: 'not json',
    })

    const board = await adapter.board()
    expect(board.errors).toHaveLength(1)
    expect(board.errors[0]).toMatchObject({ projectId: '*', code: 'ORCA_STATE_UNREADABLE' })
  })

  it('ignores a worker name that is not a safe file component', async () => {
    const adapter = await fixture({
      registry: registry(['alpha']),
      projects: { alpha: tasksFile('alpha', [task({ task_id: 'T-001', current_worker: '../../../etc/passwd' })]) },
    })

    const board = await adapter.board()
    expect(board.tasks[0]).toMatchObject({ lastEvent: null, lastEventAt: null, columnId: 'doing' })
    expect(board.errors).toEqual([])
  })

  const derivedRegistry = [
    'version: 1',
    'projects:',
    '  alpha:',
    '    display_name: alpha shown',
    '    status: active',
    '    protected_branch: main',
    '    execution_repo_linux: __REPO__',
  ].join('\n')

  it('derives the worker, branch and commit from the worktree when the task file records none', async () => {
    const adapter = await fixture({
      registry: derivedRegistry,
      projects: { alpha: tasksFile('alpha', [task({ task_id: 'T-001', current_worker: null })]) },
      repo: { worker: 'fin', branch: 'feat/t-001-server-tests', head: HEAD_SHA },
      events: { fin: `${JSON.stringify({ event: 'heartbeat', timestamp: new Date().toISOString() })}\n` },
    })

    const board = await adapter.board()
    expect(board.tasks[0]).toMatchObject({
      id: 'T-001',
      columnId: 'doing',
      assignedAgent: 'fin',
      branch: 'feat/t-001-server-tests',
      candidateCommit: HEAD_SHA,
      runStateDerived: true,
      lastEvent: 'heartbeat',
      stale: false,
    })
    expect(board.errors).toEqual([])
  })

  it('prefers what the task file records over the derived run', async () => {
    const adapter = await fixture({
      registry: derivedRegistry,
      projects: {
        alpha: tasksFile('alpha', [
          task({ task_id: 'T-001', current_worker: 'recorded', branch: 'feat/t-001-recorded' }),
        ]),
      },
      repo: { worker: 'fin', branch: 'feat/t-001-server-tests', head: HEAD_SHA },
    })

    expect((await adapter.board()).tasks[0]).toMatchObject({
      assignedAgent: 'recorded',
      branch: 'feat/t-001-recorded',
      runStateDerived: false,
    })
  })

  it('reports a worker whose branch names no task instead of joining it to one', async () => {
    const adapter = await fixture({
      registry: derivedRegistry,
      projects: { alpha: tasksFile('alpha', [task({ task_id: 'T-001', current_worker: null })]) },
      repo: { worker: 'fin', branch: 'scratch/no-task-here', head: HEAD_SHA },
    })

    const board = await adapter.board()
    expect(board.tasks[0]).toMatchObject({ columnId: 'todo', assignedAgent: '', runStateDerived: false })
    expect(board.errors).toHaveLength(1)
    expect(board.errors[0]).toMatchObject({ code: 'WORKERS_UNCLAIMED' })
    expect(board.errors[0]?.message).toContain('fin')
  })

  it('treats a branch still at the protected head as having no candidate commit', async () => {
    const adapter = await fixture({
      registry: derivedRegistry,
      projects: { alpha: tasksFile('alpha', [task({ task_id: 'T-001', current_worker: null })]) },
      repo: { worker: 'fin', branch: 'feat/t-001-server-tests', head: MAIN_SHA, protectedHead: MAIN_SHA },
    })

    expect((await adapter.board()).tasks[0]).toMatchObject({
      columnId: 'doing',
      assignedAgent: 'fin',
      candidateCommit: null,
    })
  })
})
