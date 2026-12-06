import { useCallback, useEffect, useState } from 'react'
import { createSession, getApi, isFixturePreview, unauthenticated } from '@/lib/api'

type Gate = 'checking' | 'locked' | 'open'

const isUnauthenticated = (cause: unknown): boolean =>
  cause instanceof Error && cause.message === unauthenticated

/**
 * The API refuses every route under /api/ without the token, so there is nothing for the
 * dashboard to render until one is held. Only a 401 locks the gate: a service that is
 * merely down leaves it open, so the panels show their own connection state instead of a
 * login form that would not help.
 */
export function AuthGate({ children }: { children: React.ReactNode }) {
  const [gate, setGate] = useState<Gate>(isFixturePreview ? 'open' : 'checking')
  const [token, setToken] = useState('')
  const [rejected, setRejected] = useState(false)
  const [submitting, setSubmitting] = useState(false)

  const probe = useCallback(async () => {
    try {
      await getApi('/health')
      setGate('open')
    } catch (cause) {
      setGate(isUnauthenticated(cause) ? 'locked' : 'open')
    }
  }, [])

  useEffect(() => {
    if (!isFixturePreview) void probe()
  }, [probe])

  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!token.trim() || submitting) return
    setSubmitting(true)
    setRejected(false)
    try {
      await createSession(token.trim())
      setToken('')
      await probe()
    } catch {
      setRejected(true)
    } finally {
      setSubmitting(false)
    }
  }

  if (gate === 'checking') return <div className="min-h-screen bg-dvn-bg" />
  if (gate === 'open') return <>{children}</>

  return (
    <div className="min-h-screen bg-dvn-bg flex items-center justify-center px-4">
      <form onSubmit={submit} className="glass-card w-full max-w-sm space-y-4 p-6">
        <div className="space-y-1">
          <h1 className="text-lg font-semibold text-dvn-text-primary">Vitruvian Network</h1>
          <p className="text-xs text-dvn-text-muted">
            This console controls live agents. Enter its access token to continue.
          </p>
        </div>
        <input
          type="password"
          value={token}
          onChange={(event) => setToken(event.target.value)}
          autoFocus
          autoComplete="current-password"
          aria-label="Access token"
          placeholder="Access token"
          className="w-full rounded-lg border border-white/10 bg-black/30 px-3 py-2 text-sm text-dvn-text-primary outline-none focus:border-dvn-primary"
        />
        {rejected && (
          <p role="alert" className="text-xs text-red-400">
            That token was refused.
          </p>
        )}
        <button
          type="submit"
          disabled={submitting || !token.trim()}
          className="w-full rounded-lg bg-dvn-primary/20 px-3 py-2 text-sm font-medium text-dvn-text-primary disabled:opacity-40"
        >
          {submitting ? 'Checking…' : 'Unlock'}
        </button>
      </form>
    </div>
  )
}
