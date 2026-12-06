import { useState } from 'react'
import type { ConsoleWorker, ConsoleWorkers } from '@shared/contracts'

/**
 * `state.json` is advisory and says so here: it has held workers marked `running` that
 * stopped weeks earlier. The live signal is the event journal, so each row shows its last
 * event and whether that event is stale.
 */
export function WorkerTable({
  view,
  busy,
  onSteer,
  onDiagnose,
  onRequestKill,
}: {
  view: ConsoleWorkers | null
  busy: boolean
  onSteer: (worker: string, message: string) => void
  onDiagnose: (worker: string, kind: 'status' | 'logs') => void
  onRequestKill: (worker: string, reason: string) => void
}) {
  const [open, setOpen] = useState<string | null>(null)
  const [message, setMessage] = useState('')
  const [killReason, setKillReason] = useState('')

  const workers = view?.workers ?? []

  return (
    <section className="glass-card p-4 space-y-3">
      <header className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-sm font-semibold text-dvn-text-primary">Workers</h2>
        <p className="text-xs text-dvn-text-muted">
          Orca&rsquo;s state file is advisory; the last event is the live signal.
        </p>
      </header>

      {(view?.errors.length ?? 0) > 0 && (
        <div role="alert" className="border border-amber-500/40 rounded-md p-2 space-y-1">
          {view?.errors.map((entry) => (
            <p key={entry.code} className="text-xs font-mono text-amber-300">
              {entry.code} · {entry.message}
            </p>
          ))}
        </div>
      )}

      {workers.length === 0 ? (
        <p className="text-xs text-dvn-text-muted">Orca records no workers.</p>
      ) : (
        <ul className="divide-y divide-white/5">
          {workers.map((worker) => (
            <li key={worker.name} className="py-2 space-y-2">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                <span className="font-mono text-sm text-dvn-text-primary">{worker.name}</span>
                <span className="text-dvn-text-muted">L{worker.depth}</span>
                {worker.backend && <span className="text-dvn-text-muted">{worker.backend}</span>}
                <StatusChip worker={worker} />
                {worker.workdir && (
                  <span className="font-mono text-dvn-text-muted truncate max-w-full">{worker.workdir}</span>
                )}
              </div>
              <div className="flex flex-wrap gap-2">
                <Action label="Status" disabled={busy} onClick={() => onDiagnose(worker.name, 'status')} />
                <Action label="Logs" disabled={busy} onClick={() => onDiagnose(worker.name, 'logs')} />
                <Action
                  label={open === `steer:${worker.name}` ? 'Cancel steer' : 'Steer'}
                  disabled={busy}
                  onClick={() => {
                    setOpen(open === `steer:${worker.name}` ? null : `steer:${worker.name}`)
                    setMessage('')
                  }}
                />
                {worker.killable ? (
                  <Action
                    label={open === `kill:${worker.name}` ? 'Cancel' : 'Request kill'}
                    disabled={busy}
                    onClick={() => {
                      setOpen(open === `kill:${worker.name}` ? null : `kill:${worker.name}`)
                      setKillReason('')
                    }}
                  />
                ) : (
                  <span className="text-xs text-dvn-text-muted self-center">
                    Not killable: Orca refuses an L0 orchestrator entry.
                  </span>
                )}
              </div>

              {open === `steer:${worker.name}` && (
                <form
                  className="flex flex-wrap gap-2"
                  onSubmit={(event) => {
                    event.preventDefault()
                    onSteer(worker.name, message.trim())
                    setOpen(null)
                  }}
                >
                  <label className="flex-1 min-w-48 text-xs text-dvn-text-secondary space-y-1">
                    <span>Instruction for {worker.name}</span>
                    <input
                      required
                      maxLength={4000}
                      value={message}
                      onChange={(event) => setMessage(event.target.value)}
                      className="w-full rounded-md bg-white/5 p-2 font-mono text-xs text-dvn-text-primary outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
                    />
                  </label>
                  <button
                    type="submit"
                    disabled={busy}
                    className="min-h-10 self-end rounded-md bg-emerald-500/20 px-3 text-xs text-emerald-300 outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 disabled:opacity-50"
                  >
                    Send
                  </button>
                </form>
              )}

              {open === `kill:${worker.name}` && (
                <form
                  className="flex flex-wrap gap-2"
                  onSubmit={(event) => {
                    event.preventDefault()
                    onRequestKill(worker.name, killReason.trim())
                    setOpen(null)
                  }}
                >
                  <label className="flex-1 min-w-48 text-xs text-dvn-text-secondary space-y-1">
                    <span>Why {worker.name} should be killed (the owner reads this)</span>
                    <input
                      required
                      maxLength={500}
                      value={killReason}
                      onChange={(event) => setKillReason(event.target.value)}
                      className="w-full rounded-md bg-white/5 p-2 text-xs text-dvn-text-primary outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
                    />
                  </label>
                  <button
                    type="submit"
                    disabled={busy}
                    className="min-h-10 self-end rounded-md bg-amber-500/20 px-3 text-xs text-amber-300 outline-none focus-visible:ring-2 focus-visible:ring-amber-400 disabled:opacity-50"
                  >
                    Raise request
                  </button>
                </form>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

function StatusChip({ worker }: { worker: ConsoleWorker }) {
  const label = worker.lastEvent
    ? `${worker.lastEvent}${worker.stale ? ' · stale' : ''}`
    : 'no events reported'
  const tone = worker.lastEvent && !worker.stale ? 'text-emerald-300' : 'text-amber-300'
  return (
    <span className={`font-mono ${tone}`} title={worker.lastEventAt ?? 'no event journal'}>
      {label}
    </span>
  )
}

function Action({
  label,
  disabled,
  onClick,
}: {
  label: string
  disabled: boolean
  onClick: () => void
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className="min-h-10 rounded-md bg-white/5 px-3 text-xs text-dvn-text-secondary outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 disabled:opacity-50"
    >
      {label}
    </button>
  )
}
