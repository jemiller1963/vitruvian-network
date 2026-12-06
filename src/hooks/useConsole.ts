import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  ApprovalRequest,
  ApprovalRequestInput,
  ConsoleCommandResult,
  ConsoleSettings,
  ConsoleSpawnRequest,
  ConsoleSteerRequest,
  ConsoleWorkers,
} from '@shared/contracts'
import { ApiError, getApi, postApi } from '@/lib/api'
import { useLiveRefresh } from './useLiveRefresh'

export interface ConsoleOutput {
  title: string
  stdout: string
  stderr: string
  at: string
}

function failure(error: unknown): string {
  if (error instanceof ApiError) return `${error.code}: ${error.message}`
  return error instanceof Error && error.message
    ? error.message
    : 'The control plane could not be reached.'
}

/**
 * The control console's state. Reads poll like the rest of the dashboard; writes go to
 * `orca-raph` through the API and report back whatever the wrapper said, refusals
 * included — a refusal is the authorization model working, not a dashboard error.
 */
export function useConsole() {
  const [workers, setWorkers] = useState<ConsoleWorkers | null>(null)
  const [requests, setRequests] = useState<ApprovalRequest[]>([])
  const [settings, setSettings] = useState<ConsoleSettings | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [stale, setStale] = useState(false)
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [output, setOutput] = useState<ConsoleOutput | null>(null)
  const hasData = useRef(false)

  const refresh = useCallback(async () => {
    try {
      const [nextWorkers, nextRequests, nextSettings] = await Promise.all([
        getApi<ConsoleWorkers>('/console/workers'),
        getApi<{ requests: ApprovalRequest[] }>('/console/requests'),
        getApi<ConsoleSettings>('/console/settings'),
      ])
      setWorkers(nextWorkers)
      setRequests(nextRequests.requests)
      setSettings(nextSettings)
      hasData.current = true
      setError(null)
      setStale(false)
    } catch (caught) {
      if (hasData.current) setStale(true)
      else setError(failure(caught))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])
  useLiveRefresh(refresh)

  /** Runs one console action, keeps its output, and always re-reads the live state. */
  const act = useCallback(
    async <T,>(title: string, call: () => Promise<T>, show?: (value: T) => ConsoleOutput) => {
      setBusy(true)
      setActionError(null)
      try {
        const value = await call()
        setOutput(show ? show(value) : { title, stdout: 'Done.', stderr: '', at: new Date().toISOString() })
        return value
      } catch (caught) {
        setActionError(`${title} — ${failure(caught)}`)
        return null
      } finally {
        setBusy(false)
        void refresh()
      }
    },
    [refresh],
  )

  const asOutput = (title: string) => (result: ConsoleCommandResult) => ({
    title,
    stdout: result.stdout,
    stderr: result.stderr,
    at: result.ranAt,
  })

  return {
    workers,
    requests,
    settings,
    loading,
    error,
    stale,
    busy,
    actionError,
    output,
    clearOutput: () => setOutput(null),
    refresh,
    spawn: (input: ConsoleSpawnRequest) =>
      act('spawn', () => postApi<ConsoleCommandResult>('/console/spawn', input), asOutput('spawn')),
    steer: (input: ConsoleSteerRequest) =>
      act('steer', () => postApi<ConsoleCommandResult>('/console/steer', input), asOutput('steer')),
    diagnose: (worker: string, kind: 'status' | 'logs') =>
      act(
        `${kind} ${worker}`,
        () => getApi<ConsoleCommandResult>(`/console/workers/${worker}/${kind}`),
        asOutput(`${kind} ${worker}`),
      ),
    requestApproval: (input: ApprovalRequestInput) =>
      act(`request ${input.action}`, () =>
        postApi<ApprovalRequest>('/console/requests', input),
      ),
    withdraw: (id: number) =>
      act(`withdraw request ${id}`, () =>
        postApi<ApprovalRequest>(`/console/requests/${id}/withdraw`),
      ),
  }
}
