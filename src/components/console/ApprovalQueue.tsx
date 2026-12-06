import { useState } from 'react'
import type { ApprovalRequest } from '@shared/contracts'

/**
 * Actions `registry.yaml` marks `explicit_user_approval` end up here: recorded, with the
 * exact command that carries them out, for the owner to run. The console cannot approve
 * them — if it could, it would be a second, weaker copy of the authorization model.
 */
export function ApprovalQueue({
  requests,
  busy,
  onWithdraw,
  onRequestGc,
}: {
  requests: ApprovalRequest[]
  busy: boolean
  onWithdraw: (id: number) => void
  onRequestGc: (sessionId: string, reason: string) => void
}) {
  const [sessionId, setSessionId] = useState('')
  const [reason, setReason] = useState('')
  const pending = requests.filter((request) => request.status === 'pending')

  return (
    <section className="glass-card p-4 space-y-3">
      <header>
        <h2 className="text-sm font-semibold text-dvn-text-primary">
          Owner approval queue{pending.length > 0 && ` · ${pending.length} pending`}
        </h2>
        <p className="text-xs text-dvn-text-muted">
          Kill, gc and settings changes are owner decisions. This console records the request and
          the command; the owner runs it.
        </p>
      </header>

      {requests.length === 0 ? (
        <p className="text-xs text-dvn-text-muted">No requests have been raised.</p>
      ) : (
        <ul className="space-y-2">
          {requests.map((request) => (
            <li key={request.id} className="rounded-md border border-white/5 p-3 space-y-2">
              <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs">
                <span className="text-dvn-text-primary">
                  #{request.id} · {request.action} · {request.summary}
                </span>
                <span
                  className={
                    request.status === 'pending' ? 'text-amber-300' : 'text-dvn-text-muted'
                  }
                >
                  {request.status}
                </span>
              </div>
              <p className="text-xs text-dvn-text-muted">
                {request.reason} — raised by {request.requestedBy} at {request.createdAt}
              </p>
              <pre className="overflow-x-auto rounded-md bg-black/40 p-2 text-xs font-mono text-emerald-200">
                {request.command}
              </pre>
              {request.status === 'pending' && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => onWithdraw(request.id)}
                  className="min-h-10 rounded-md bg-white/5 px-3 text-xs text-dvn-text-secondary outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 disabled:opacity-50"
                >
                  Withdraw
                </button>
              )}
            </li>
          ))}
        </ul>
      )}

      <form
        className="flex flex-wrap gap-2 border-t border-white/5 pt-3"
        onSubmit={(event) => {
          event.preventDefault()
          onRequestGc(sessionId.trim(), reason.trim())
          setSessionId('')
          setReason('')
        }}
      >
        <label className="text-xs text-dvn-text-secondary space-y-1">
          <span>Session id (optional)</span>
          <input
            value={sessionId}
            onChange={(event) => setSessionId(event.target.value)}
            placeholder="default Raph session"
            className="rounded-md bg-white/5 p-2 font-mono text-xs text-dvn-text-primary outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
          />
        </label>
        <label className="flex-1 min-w-48 text-xs text-dvn-text-secondary space-y-1">
          <span>Why finished workers should be collected</span>
          <input
            required
            maxLength={500}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            className="w-full rounded-md bg-white/5 p-2 text-xs text-dvn-text-primary outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
          />
        </label>
        <button
          type="submit"
          disabled={busy}
          className="min-h-10 self-end rounded-md bg-amber-500/20 px-3 text-xs text-amber-300 outline-none focus-visible:ring-2 focus-visible:ring-amber-400 disabled:opacity-50"
        >
          Request gc
        </button>
      </form>
    </section>
  )
}
