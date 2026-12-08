import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { readWorktreeRun, resolveRef } from './worktree.js'

const SHA_A = 'a'.repeat(40)
const SHA_B = 'b'.repeat(40)

async function withTempDir(run: (directory: string) => Promise<void>): Promise<void> {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'vitruvian-worktree-'))
  try {
    await run(directory)
  } finally {
    await fs.rm(directory, { recursive: true, force: true })
  }
}

describe('resolveRef', () => {
  it('resolves a top-level loose ref to its commit', () =>
    withTempDir(async (commonDir) => {
      await fs.mkdir(path.join(commonDir, 'refs', 'heads'), { recursive: true })
      await fs.writeFile(path.join(commonDir, 'refs', 'heads', 'main'), `${SHA_A}\n`)

      await expect(resolveRef(commonDir, 'main')).resolves.toBe(SHA_A)
    }))

  it('resolves a nested loose ref whose branch name contains slashes', () =>
    withTempDir(async (commonDir) => {
      await fs.mkdir(path.join(commonDir, 'refs', 'heads', 'feat'), { recursive: true })
      await fs.writeFile(
        path.join(commonDir, 'refs', 'heads', 'feat', 'sample'),
        `${SHA_A}\n`,
      )

      await expect(resolveRef(commonDir, 'feat/sample')).resolves.toBe(SHA_A)
    }))

  it('falls back to packed-refs when no loose ref file exists', () =>
    withTempDir(async (commonDir) => {
      const packed = [
        '# pack-refs with: peeled fully-peeled sorted',
        `${SHA_A} refs/heads/other`,
        `${SHA_B} refs/heads/target`,
        '',
      ].join('\n')
      await fs.writeFile(path.join(commonDir, 'packed-refs'), packed)

      await expect(resolveRef(commonDir, 'target')).resolves.toBe(SHA_B)
    }))

  it('returns null for a branch that exists nowhere (loose or packed)', () =>
    withTempDir(async (commonDir) => {
      await expect(resolveRef(commonDir, 'missing')).resolves.toBeNull()
    }))

  it('rejects an unsafe branch name without touching the filesystem', () =>
    withTempDir(async (commonDir) => {
      await expect(resolveRef(commonDir, '../escape')).resolves.toBeNull()
      await expect(resolveRef(commonDir, '/absolute')).resolves.toBeNull()
    }))
})

describe('readWorktreeRun', () => {
  it('reads the branch, task id, and resolved head of a linked worktree', () =>
    withTempDir(async (root) => {
      const mainGitDir = path.join(root, 'main', '.git')
      const worktreeGitDir = path.join(mainGitDir, 'worktrees', 'w1')
      const worktreeDir = path.join(root, 'worktree')

      await fs.mkdir(worktreeGitDir, { recursive: true })
      await fs.mkdir(worktreeDir, { recursive: true })
      await fs.writeFile(path.join(worktreeDir, '.git'), `gitdir: ${worktreeGitDir}\n`)
      await fs.writeFile(
        path.join(worktreeGitDir, 'HEAD'),
        'ref: refs/heads/feat/xyz-007-sample-feature\n',
      )
      await fs.writeFile(path.join(worktreeGitDir, 'commondir'), `${path.join('..', '..')}\n`)
      await fs.mkdir(path.join(mainGitDir, 'refs', 'heads', 'feat'), { recursive: true })
      await fs.writeFile(
        path.join(mainGitDir, 'refs', 'heads', 'feat', 'xyz-007-sample-feature'),
        `${SHA_A}\n`,
      )

      await expect(readWorktreeRun(worktreeDir)).resolves.toEqual({
        branch: 'feat/xyz-007-sample-feature',
        taskId: 'XYZ-007',
        head: SHA_A,
      })
    }))

  it('returns null when the worktree has no .git pointer file', () =>
    withTempDir(async (root) => {
      const worktreeDir = path.join(root, 'worktree')
      await fs.mkdir(worktreeDir, { recursive: true })

      await expect(readWorktreeRun(worktreeDir)).resolves.toBeNull()
    }))

  it('returns null when the .git pointer file exceeds MAX_REF_BYTES', () =>
    withTempDir(async (root) => {
      const worktreeDir = path.join(root, 'worktree')
      await fs.mkdir(worktreeDir, { recursive: true })
      await fs.writeFile(path.join(worktreeDir, '.git'), 'x'.repeat(5000))

      await expect(readWorktreeRun(worktreeDir)).resolves.toBeNull()
    }))

  it('returns null when the branch does not match the task naming convention', () =>
    withTempDir(async (root) => {
      const mainGitDir = path.join(root, 'main', '.git')
      const worktreeGitDir = path.join(mainGitDir, 'worktrees', 'w1')
      const worktreeDir = path.join(root, 'worktree')

      await fs.mkdir(worktreeGitDir, { recursive: true })
      await fs.mkdir(worktreeDir, { recursive: true })
      await fs.writeFile(path.join(worktreeDir, '.git'), `gitdir: ${worktreeGitDir}\n`)
      await fs.writeFile(path.join(worktreeGitDir, 'HEAD'), 'ref: refs/heads/scratch\n')
      await fs.writeFile(path.join(worktreeGitDir, 'commondir'), `${path.join('..', '..')}\n`)

      await expect(readWorktreeRun(worktreeDir)).resolves.toBeNull()
    }))
})
