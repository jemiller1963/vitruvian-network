import { KanbanColumn } from './KanbanColumn'
import { useTasks } from '@/hooks/useTasks'

const columns = [
  { id: 'todo', title: 'To Do', accent: 'bg-emerald-500' },
  { id: 'doing', title: 'Doing', accent: 'bg-amber-500' },
  { id: 'needsInput', title: 'Needs Input', accent: 'bg-cyan-500' },
  { id: 'done', title: 'Done', accent: 'bg-gray-400' },
] as const

/**
 * Read-only mirror of Raph's task files. Cards are not draggable: Raph owns the task
 * state, so a card that moved here without changing his file would make the board
 * disagree with the system it reports on. Moving a task belongs to the control console,
 * which writes through Raph.
 */
export function TaskBoard() {
  const { tasks, errors, loading, error, stale } = useTasks()

  if (loading) return <div className="text-center py-12">Loading tasks...</div>
  if (error) return <div className="text-red-400 text-center py-12">Error: {error}</div>

  return (
    <div className="space-y-2">
      {stale && (
        <p className="text-xs text-dvn-text-muted text-right">
          Showing the last good read — the observation service is not responding.
        </p>
      )}
      {errors.length > 0 && (
        <div role="alert" className="glass-card border border-amber-500/40 p-3 space-y-1">
          <p className="text-xs font-semibold text-amber-400">
            {errors.length === 1
              ? 'One task source could not be read'
              : `${errors.length} task sources could not be read`}
            {' — this board is incomplete.'}
          </p>
          {errors.map((entry) => (
            <p key={`${entry.projectId}:${entry.code}`} className="text-xs text-dvn-text-muted font-mono">
              {entry.projectId} · {entry.code} · {entry.message}
            </p>
          ))}
        </div>
      )}
      {tasks.length === 0 && errors.length === 0 && (
        <p className="text-xs text-dvn-text-muted">No tasks are recorded for any registered project.</p>
      )}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4 overflow-x-auto pb-2">
        {columns.map((col) => (
          <KanbanColumn
            key={col.id}
            id={col.id}
            title={col.title}
            tasks={tasks.filter((task) => task.columnId === col.id)}
            accent={col.accent}
          />
        ))}
      </div>
    </div>
  )
}
