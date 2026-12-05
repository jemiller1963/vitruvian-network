import { useCallback, useEffect, useRef, useState } from 'react'
import type { BoardError, BoardTask, BoardTasks } from '@shared/contracts'
import { getApi } from '@/lib/api'
import { useLiveRefresh } from './useLiveRefresh'

/**
 * Board state from the local observation service, which reads Raph's own task files.
 * `errors` carries the sources the service could not read; the board must show them,
 * because a silently shorter task list is indistinguishable from a quiet board.
 */
export function useTasks() {
  const [tasks, setTasks] = useState<BoardTask[]>([])
  const [errors, setErrors] = useState<BoardError[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [stale, setStale] = useState(false)
  const hasData = useRef(false)

  const refresh = useCallback(async () => {
    try {
      const board = await getApi<BoardTasks>('/tasks')
      setTasks(board.tasks)
      setErrors(board.errors)
      hasData.current = true
      setError(null)
      setStale(false)
    } catch {
      if (hasData.current) setStale(true)
      else setError('Vitruvian cannot reach the local observation service.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])
  useLiveRefresh(refresh)

  return { tasks, errors, loading, error, stale }
}
