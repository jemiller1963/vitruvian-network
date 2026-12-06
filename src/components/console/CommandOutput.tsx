import type { ConsoleOutput } from '@/hooks/useConsole'

/** What the wrapper actually printed, stderr included: the console reports, never edits. */
export function CommandOutput({
  output,
  onDismiss,
}: {
  output: ConsoleOutput | null
  onDismiss: () => void
}) {
  if (!output) return null
  return (
    <section className="glass-card p-4 space-y-2" aria-live="polite">
      <header className="flex items-baseline justify-between gap-2">
        <h2 className="text-sm font-semibold text-dvn-text-primary">
          {output.title} · {output.at}
        </h2>
        <button
          type="button"
          onClick={onDismiss}
          className="min-h-10 rounded-md bg-white/5 px-3 text-xs text-dvn-text-secondary outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
        >
          Dismiss
        </button>
      </header>
      {output.stdout && (
        <pre className="overflow-x-auto rounded-md bg-black/40 p-2 text-xs font-mono text-dvn-text-primary whitespace-pre-wrap">
          {output.stdout}
        </pre>
      )}
      {output.stderr && (
        <pre className="overflow-x-auto rounded-md bg-black/40 p-2 text-xs font-mono text-amber-300 whitespace-pre-wrap">
          {output.stderr}
        </pre>
      )}
    </section>
  )
}
