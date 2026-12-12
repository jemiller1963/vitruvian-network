import { useMemo, useState } from 'react'
import { KanbanColumn } from './KanbanColumn'
import { useTasks } from '@/hooks/useTasks'
import { projectPalette } from '@/lib/projects'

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
 *
 * Every column mixes projects, so each card carries its project's colour band and the
 * filter below hides a project's rows. The filter keeps the set of *hidden* projects
 * rather than the selected ones, for two reasons: the default needs no seeding from data
 * that arrives later, and a project added to the registry shows up by itself instead of
 * being silently excluded until someone notices and ticks it.
 */
export function TaskBoard() {
  const { tasks, errors, loading, error, stale } = useTasks()
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set())

  // Derived from the rows the board actually received, so a count here can never disagree
  // with the cards. A registered project contributing no rows has nothing to filter; that
  // it exists at all is the registry's business, and an unreadable one is in `errors`.
  const projects = useMemo(() => {
    const seen = new Map<string, { id: string; name: string; count: number }>()
    for (const task of tasks) {
      if (!task.projectId) continue
      const entry = seen.get(task.projectId)
      if (entry) entry.count += 1
      else seen.set(task.projectId, { id: task.projectId, name: task.projectName ?? task.projectId, count: 1 })
    }
    return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name))
  }, [tasks])

  const accents = useMemo(() => projectPalette(projects.map((project) => project.id)), [projects])
  const visible = useMemo(
    () => tasks.filter((task) => !task.projectId || !hidden.has(task.projectId)),
    [tasks, hidden],
  )

  function toggle(projectId: string) {
    setHidden((current) => {
      const next = new Set(current)
      if (!next.delete(projectId)) next.add(projectId)
      return next
    })
  }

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
              ? 'One problem with this board'
              : `${errors.length} problems with this board`}
            {' — what it shows may be incomplete.'}
          </p>
          {errors.map((entry) => (
            <p key={`${entry.projectId}:${entry.code}`} className="text-xs text-dvn-text-muted font-mono">
              {entry.projectId} · {entry.code} · {entry.message}
            </p>
          ))}
        </div>
      )}

      {/* One project needs no filter, and a row of one chip reads as a control that does
          nothing. The bar appears when there is actually a choice to make. */}
      {projects.length > 1 && (
        <div className="flex items-center gap-2 flex-wrap" role="group" aria-label="Filter by project">
          {projects.map((project) => {
            const isHidden = hidden.has(project.id)
            const accent = accents.get(project.id)
            return (
              <button
                key={project.id}
                type="button"
                onClick={() => toggle(project.id)}
                aria-pressed={!isHidden}
                title={
                  isHidden
                    ? `Show ${project.name}'s ${project.count} task(s)`
                    : `Hide ${project.name}'s ${project.count} task(s)`
                }
                className={`text-xs px-2.5 py-1 rounded-full inline-flex items-center gap-1.5 transition-colors ${
                  isHidden
                    ? 'bg-white/5 text-dvn-text-muted line-through'
                    : (accent?.chip ?? 'bg-white/10 text-dvn-text-secondary')
                }`}
              >
                <span
                  className={`w-2 h-2 rounded-full ${accent?.dot ?? 'bg-white/30'} ${isHidden ? 'opacity-30' : ''}`}
                />
                {project.name}
                <span className="font-mono opacity-70">{project.count}</span>
              </button>
            )
          })}
          {hidden.size > 0 && (
            <button
              type="button"
              onClick={() => setHidden(new Set())}
              className="text-xs px-2.5 py-1 rounded-full bg-white/10 text-dvn-text-secondary hover:bg-white/20 transition-colors"
            >
              Show all
            </button>
          )}
          {/* Said in words, not only by a struck-through chip: a filtered board looks
              exactly like a quiet one, and that is the confusion worth paying a line for. */}
          {hidden.size > 0 && (
            <span className="text-xs text-dvn-text-muted">
              Showing {visible.length} of {tasks.length} tasks — {hidden.size} project
              {hidden.size === 1 ? '' : 's'} hidden.
            </span>
          )}
        </div>
      )}

      {tasks.length === 0 && errors.length === 0 && (
        <p className="text-xs text-dvn-text-muted">No tasks are recorded for any registered project.</p>
      )}
      {tasks.length > 0 && visible.length === 0 && (
        <p className="text-xs text-dvn-text-muted">
          Every project is hidden, so no cards are shown. Use “Show all” above.
        </p>
      )}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4 overflow-x-auto pb-2">
        {columns.map((col) => (
          <KanbanColumn
            key={col.id}
            id={col.id}
            title={col.title}
            tasks={visible.filter((task) => task.columnId === col.id)}
            accent={col.accent}
            projectAccents={accents}
          />
        ))}
      </div>
    </div>
  )
}
