import path from 'node:path'
import { readCapped } from './orca-events.js'

/** A `.git` pointer, `HEAD`, `commondir` or loose ref is a few dozen bytes. */
const MAX_REF_BYTES = 4 * 1024
/** `packed-refs` holds every ref of the repository, so it needs a real budget. */
const MAX_PACKED_BYTES = 4 * 1024 * 1024

const GIT_DIR = /^gitdir:\s*(.+)$/
const HEAD_REF = /^ref:\s*refs\/heads\/(.+)$/
const SHA = /^[0-9a-f]{40}$/

/**
 * A worker's worktree is group-writable by the worker's own identity, so everything
 * read out of it is untrusted input: the branch name reaches a path join, and `..`
 * or an absolute segment would escape the refs directory.
 */
const BRANCH_SAFE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,200}$/

/**
 * `worker-prompt.md` mandates `BRANCH: <feat|fix|chore>/<task_id-lowercase>-<slug>`,
 * which makes the task id recoverable from the branch a worker is sitting on. That is
 * the join key the board uses to associate a live worker with its task, so the view no
 * longer depends on anyone transcribing `current_worker` into the task file by hand.
 */
const TASK_IN_BRANCH = /^(?:feat|fix|chore)\/([a-z]+-\d+)-/

export interface WorktreeRun {
  branch: string
  taskId: string
  head: string | null
}

async function readRef(file: string, limit = MAX_REF_BYTES): Promise<string | null> {
  try {
    return (await readCapped(file, limit)).trim()
  } catch {
    return null
  }
}

/** Resolve a branch to its commit from the ref files alone: no `git` process. */
export async function resolveRef(commonDir: string, branch: string): Promise<string | null> {
  if (!BRANCH_SAFE.test(branch) || branch.includes('..')) return null
  const loose = await readRef(path.join(commonDir, 'refs', 'heads', ...branch.split('/')))
  if (loose && SHA.test(loose)) return loose
  const packed = await readRef(path.join(commonDir, 'packed-refs'), MAX_PACKED_BYTES)
  if (!packed) return null
  for (const line of packed.split('\n')) {
    if (line.startsWith('#') || line.startsWith('^')) continue
    const [sha, name] = line.trim().split(/\s+/)
    if (name === `refs/heads/${branch}` && sha && SHA.test(sha)) return sha
  }
  return null
}

/**
 * The branch, task id and commit of a linked worktree, or null when it carries no
 * task: a detached HEAD, a branch outside the naming convention, or a path that is
 * not a worktree at all. A null is the caller's signal that the worker cannot be
 * joined to a task and must be reported rather than silently dropped.
 */
export async function readWorktreeRun(worktree: string): Promise<WorktreeRun | null> {
  const pointer = await readRef(path.join(worktree, '.git'))
  const gitDir = pointer?.match(GIT_DIR)?.[1]?.trim()
  if (!gitDir) return null

  const head = (await readRef(path.join(gitDir, 'HEAD')))?.match(HEAD_REF)?.[1]?.trim()
  if (!head || !BRANCH_SAFE.test(head) || head.includes('..')) return null

  const task = head.match(TASK_IN_BRANCH)
  if (!task?.[1]) return null

  const relative = await readRef(path.join(gitDir, 'commondir'))
  const commonDir = relative ? path.resolve(gitDir, relative) : gitDir
  return { branch: head, taskId: task[1].toUpperCase(), head: await resolveRef(commonDir, head) }
}
