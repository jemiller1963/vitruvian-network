import { useState } from 'react'
import { consoleBackends, consoleSettingKeys, type ConsoleBackend, type ConsoleSettingKey } from '@shared/contracts'
import { useConsole } from '@/hooks/useConsole'
import { WorkerTable } from './WorkerTable'
import { ApprovalQueue } from './ApprovalQueue'
import { WrapperSettings } from './WrapperSettings'
import { CommandOutput } from './CommandOutput'

/**
 * Every write here leaves through `orca-raph`, so the wrapper's allowlist, its
 * `--orchestrator openclaw --spawned-by openclaw` provenance and its worker caps apply
 * unchanged. Actions `registry.yaml` marks `explicit_user_approval` — kill, gc and any
 * change to `orca-raph.env` — are raised as requests for the owner to run; this console
 * deliberately cannot approve them.
 */
export function ControlConsole() {
  const control = useConsole()
  const [task, setTask] = useState('')
  const [backend, setBackend] = useState<ConsoleBackend>('codex')
  const [dir, setDir] = useState('')
  const [baseBranch, setBaseBranch] = useState('')

  if (control.loading) return <div className="text-center py-12">Loading the control plane…</div>
  if (control.error) return <div className="text-red-400 text-center py-12">Error: {control.error}</div>

  const submitSpawn = async (event: React.FormEvent) => {
    event.preventDefault()
    const spawned = await control.spawn({
      task: task.trim(),
      backend,
      dir: dir.trim(),
      ...(baseBranch.trim() ? { baseBranch: baseBranch.trim() } : {}),
    })
    if (spawned) setTask('')
  }

  return (
    <div className="space-y-4">
      {control.stale && (
        <p className="text-xs text-dvn-text-muted text-right">
          Showing the last good read — the observation service is not responding.
        </p>
      )}
      {control.actionError && (
        <p role="alert" className="glass-card border border-amber-500/40 p-3 text-xs font-mono text-amber-300">
          {control.actionError}
        </p>
      )}

      <section className="glass-card p-4 space-y-3">
        <header>
          <h2 className="text-sm font-semibold text-dvn-text-primary">Spawn a worker</h2>
          <p className="text-xs text-dvn-text-muted">
            Routed through orca-raph: the project registry decides where a spawn is allowed, and the
            wrapper injects provenance and caps. Only registered, active projects are spawnable.
          </p>
        </header>
        <form onSubmit={submitSpawn} className="grid gap-3 md:grid-cols-2">
          <label className="md:col-span-2 text-xs text-dvn-text-secondary space-y-1">
            <span>Task</span>
            <textarea
              required
              maxLength={4000}
              rows={3}
              value={task}
              onChange={(event) => setTask(event.target.value)}
              className="w-full rounded-md bg-white/5 p-2 font-mono text-xs text-dvn-text-primary outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
              placeholder="What the worker must deliver"
            />
          </label>
          <label className="text-xs text-dvn-text-secondary space-y-1">
            <span>Repository directory</span>
            <input
              required
              value={dir}
              onChange={(event) => setDir(event.target.value)}
              className="w-full rounded-md bg-white/5 p-2 font-mono text-xs text-dvn-text-primary outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
              placeholder="/srv/devatomic/projects/<project>"
            />
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label className="text-xs text-dvn-text-secondary space-y-1">
              <span>Backend</span>
              <select
                value={backend}
                onChange={(event) => setBackend(event.target.value as ConsoleBackend)}
                className="w-full rounded-md bg-white/5 p-2 text-xs text-dvn-text-primary outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
              >
                {consoleBackends.map((option) => (
                  <option key={option} value={option} className="bg-dvn-bg">
                    {option}
                  </option>
                ))}
              </select>
            </label>
            <label className="text-xs text-dvn-text-secondary space-y-1">
              <span>Base branch</span>
              <input
                value={baseBranch}
                onChange={(event) => setBaseBranch(event.target.value)}
                className="w-full rounded-md bg-white/5 p-2 font-mono text-xs text-dvn-text-primary outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
                placeholder="optional"
              />
            </label>
          </div>
          <div className="md:col-span-2">
            <button
              type="submit"
              disabled={control.busy}
              className="min-h-10 rounded-md bg-emerald-500/20 px-4 text-sm text-emerald-300 outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 disabled:opacity-50"
            >
              {control.busy ? 'Working…' : 'Spawn through orca-raph'}
            </button>
          </div>
        </form>
      </section>

      <WorkerTable
        view={control.workers}
        busy={control.busy}
        onSteer={(worker, message) => void control.steer({ worker, message })}
        onDiagnose={(worker, kind) => void control.diagnose(worker, kind)}
        onRequestKill={(worker, reason) =>
          void control.requestApproval({ action: 'kill', worker, reason })
        }
      />

      <ApprovalQueue
        requests={control.requests}
        busy={control.busy}
        onWithdraw={(id) => void control.withdraw(id)}
        onRequestGc={(sessionId, reason) =>
          void control.requestApproval({
            action: 'gc',
            reason,
            ...(sessionId ? { sessionId } : {}),
          })
        }
      />

      <WrapperSettings
        settings={control.settings}
        busy={control.busy}
        onRequestChange={(key, value, reason) =>
          void control.requestApproval({
            action: 'settings',
            key: key as ConsoleSettingKey,
            value,
            reason,
          })
        }
        keys={consoleSettingKeys}
      />

      <CommandOutput output={control.output} onDismiss={control.clearOutput} />
    </div>
  )
}
