import { useState } from 'react'
import type { ConsoleSettings } from '@shared/contracts'

/**
 * `orca-raph.env` is the wrapper's own authorization input: mode 600, owner-held, and
 * read by every call. The console shows it and proposes changes; it never writes it.
 */
export function WrapperSettings({
  settings,
  busy,
  keys,
  onRequestChange,
}: {
  settings: ConsoleSettings | null
  busy: boolean
  keys: readonly string[]
  onRequestChange: (key: string, value: string, reason: string) => void
}) {
  const [key, setKey] = useState(keys[0] ?? '')
  const [value, setValue] = useState('')
  const [reason, setReason] = useState('')

  return (
    <section className="glass-card p-4 space-y-3">
      <header>
        <h2 className="text-sm font-semibold text-dvn-text-primary">Wrapper settings</h2>
        <p className="text-xs text-dvn-text-muted">
          Read-only here: {settings?.path ?? 'orca-raph.env'} is owner-held, so a change goes to the
          approval queue with the edit spelled out.
        </p>
      </header>

      {settings?.errors.map((entry) => (
        <p key={entry.code} role="alert" className="text-xs font-mono text-amber-300">
          {entry.code} · {entry.message}
        </p>
      ))}

      <dl className="grid gap-x-4 gap-y-1 sm:grid-cols-[auto_1fr] text-xs">
        {(settings?.values ?? []).map((entry) => (
          <div key={entry.key} className="sm:col-span-2 grid sm:grid-cols-subgrid">
            <dt className="font-mono text-dvn-text-secondary">{entry.key}</dt>
            <dd className="font-mono text-dvn-text-muted break-all">{entry.value ?? '—'}</dd>
          </div>
        ))}
      </dl>

      <form
        className="flex flex-wrap gap-2 border-t border-white/5 pt-3"
        onSubmit={(event) => {
          event.preventDefault()
          onRequestChange(key, value.trim(), reason.trim())
          setValue('')
          setReason('')
        }}
      >
        <label className="text-xs text-dvn-text-secondary space-y-1">
          <span>Setting</span>
          <select
            value={key}
            onChange={(event) => setKey(event.target.value)}
            className="rounded-md bg-white/5 p-2 text-xs text-dvn-text-primary outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
          >
            {keys.map((option) => (
              <option key={option} value={option} className="bg-dvn-bg">
                {option}
              </option>
            ))}
          </select>
        </label>
        <label className="flex-1 min-w-40 text-xs text-dvn-text-secondary space-y-1">
          <span>New value</span>
          <input
            required
            maxLength={500}
            value={value}
            onChange={(event) => setValue(event.target.value)}
            className="w-full rounded-md bg-white/5 p-2 font-mono text-xs text-dvn-text-primary outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
          />
        </label>
        <label className="flex-1 min-w-40 text-xs text-dvn-text-secondary space-y-1">
          <span>Reason</span>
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
          Request change
        </button>
      </form>
    </section>
  )
}
