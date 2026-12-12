import { useState } from 'react'
import type { Task } from '@/data/mock'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { Badge } from '@/components/ui/badge'
import { unknownProjectAccent, type ProjectAccent } from '@/lib/projects'

interface TaskCardProps {
  task: Task
  /**
   * The project's colour. Passed in rather than derived here because it is only distinct
   * across the whole set of projects on the board — see `projectPalette`.
   */
  accent?: ProjectAccent
  onDragStart?: (e: React.DragEvent, taskId: string) => void
}

const priorityConfig = {
  low: { color: 'bg-gray-500', border: 'hover:border-gray-500/30', variant: 'default' as const },
  medium: { color: 'bg-emerald-500', border: 'hover:border-emerald-500/30', variant: 'emerald' as const },
  high: { color: 'bg-amber-500', border: 'hover:border-amber-500/30', variant: 'amber' as const },
  urgent: { color: 'bg-red-500', border: 'hover:border-red-500/30', variant: 'orange' as const },
}

const columnLabels: Record<string, string> = {
  todo: 'To Do',
  doing: 'Doing',
  needsInput: 'Needs Input',
  done: 'Done',
}

export function TaskCard({ task, accent, onDragStart }: TaskCardProps) {
  const [open, setOpen] = useState(false)
  const config = priorityConfig[task.priority]
  const band = accent ?? unknownProjectAccent

  function handleDragStart(e: React.DragEvent) {
    onDragStart?.(e, task.id)
  }

  function handleClick(e: React.MouseEvent) {
    if (e.defaultPrevented) return
    setOpen(true)
  }

  return (
    <>
      <div
        draggable={Boolean(onDragStart)}
        onDragStart={handleDragStart}
        onClick={handleClick}
        className={`glass-card relative overflow-hidden pl-5 pr-4 py-4 cursor-pointer hover:scale-[1.02] transition-all duration-200 ${config.border}`}
      >
        {/* The project's colour band. Every column mixes projects, so the band is what
            makes a column scannable by project without reading a word; the project's
            name is still written out on the filter chip and in this card's dialog,
            because a colour alone is not a label. */}
        <span
          aria-hidden="true"
          className={`absolute left-0 top-0 bottom-0 w-1.5 ${band.band}`}
        />
        {/* The id leads the card and sits in the same place on every one of them:
            it is how a task named elsewhere — in a report, a commit, a message —
            is found in a column without opening each card in turn. */}
        <div className="flex items-start justify-between gap-2 mb-1">
          <div className="flex items-baseline gap-1.5 min-w-0">
            <span className="font-mono text-xs text-dvn-text-secondary flex-shrink-0">#{task.id}</span>
            {/* Who holds it, next to the id: the pair answers "which task" and "whose"
                in one glance, so scanning a column for your own work needs no clicks.
                Nothing is shown when nothing records an assignee — an empty chip would
                read as "nobody", which is a different claim from "not recorded". */}
            {task.assignee && (
              <span
                className={`text-xs px-1.5 py-0.5 rounded bg-white/10 truncate ${
                  task.assigneeDerived ? 'italic text-dvn-text-muted' : 'text-dvn-text-secondary'
                }`}
                title={
                  task.assigneeDerived
                    ? `Assigned to ${task.assignee} — derived from the live worker; the task file records no assignee.`
                    : `Assigned to ${task.assignee}`
                }
              >
                {task.assignee}
              </span>
            )}
          </div>
          {/* The worker glyph, only when it is not already the assignee chip above. */}
          {task.assignedAgent && task.assignedAgent !== task.assignee && (
            <span className="flex-shrink-0 text-base leading-none">{task.assignedAgent}</span>
          )}
        </div>
        <h4 className="text-sm font-medium text-dvn-text-primary leading-snug mb-2">{task.title}</h4>
        <div className="flex items-center gap-2">
          <span className={`w-2 h-2 rounded-full ${config.color}`} />
          <span className="text-xs text-dvn-text-muted capitalize">{task.priority}</span>
        </div>
        {(task.branch || task.candidateCommit) && (
          <div className="mt-2 flex items-center gap-2 text-xs text-dvn-text-muted">
            {task.branch && <span className="font-mono truncate">{task.branch}</span>}
            {task.candidateCommit && (
              <span className="font-mono text-dvn-text-primary">{task.candidateCommit.slice(0, 7)}</span>
            )}
            {task.runStateDerived && (
              <span title="Derived from Orca and the worktree: the task file does not record this run.">
                · derived
              </span>
            )}
          </div>
        )}
        {task.columnId === 'doing' && (
          <div className="mt-3">
            <div className="flex items-center justify-between text-xs mb-1">
              <span className="text-dvn-text-muted">Progress</span>
              <span className="font-mono text-dvn-text-primary">{task.progress}%</span>
            </div>
            <div className="h-1.5 rounded-full bg-white/10 overflow-hidden">
              <div
                className="h-full rounded-full bg-emerald-500 transition-all duration-300"
                style={{ width: `${task.progress}%` }}
              />
            </div>
          </div>
        )}
        {task.description && (
          <p className="text-xs text-dvn-text-muted mt-2 line-clamp-2">{task.description}</p>
        )}
      </div>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="bg-dvn-bg border border-dvn-border text-dvn-text-primary max-w-md">
          <div className="space-y-4">
            <div className="flex items-center gap-3 pr-6">
              <span className="text-2xl flex-shrink-0">{task.assignedAgent}</span>
              <h2 className="font-heading font-semibold text-lg leading-snug">{task.title}</h2>
            </div>

            <div className="flex items-center gap-2 flex-wrap">
              <Badge variant={config.variant} className="capitalize">{task.priority}</Badge>
              <span className="text-xs px-2 py-0.5 rounded-full bg-white/10 text-dvn-text-secondary">
                {columnLabels[task.columnId]}
              </span>
              <span className="text-xs text-dvn-text-muted font-mono">#{task.id}</span>
              {task.assignee && (
                <span className="text-xs px-2 py-0.5 rounded-full bg-white/10 text-dvn-text-secondary">
                  {task.assigneeDerived
                    ? `${task.assignee} · derived`
                    : task.assignee}
                </span>
              )}
              {task.projectName && (
                <span className="text-xs px-2 py-0.5 rounded-full bg-white/10 text-dvn-text-secondary inline-flex items-center gap-1.5">
                  <span className={`w-2 h-2 rounded-full ${band.dot}`} />
                  {task.projectName}
                </span>
              )}
            </div>

            {task.assigneeDerived && (
              <p className="text-xs text-dvn-text-muted">
                The assignee is the worker currently running this task; the task file
                records no assignee of its own.
              </p>
            )}

            {/* The age of the record, not of the reading. A board that polls every few
                seconds looks live whatever it shows; for a project whose task file is
                written by hand this is the only thing that says how old the claim is. */}
            {task.updatedAt && (
              <p className="text-xs text-dvn-text-muted">
                Task record last updated{' '}
                <span className="font-mono text-dvn-text-secondary">{task.updatedAt}</span>
                {' — this is the age of the record, not a live check.'}
              </p>
            )}

            {task.description && (
              <div>
                <p className="text-xs font-medium text-dvn-text-muted uppercase tracking-wider mb-1">Description</p>
                <p className="text-sm text-dvn-text-secondary leading-relaxed">{task.description}</p>
              </div>
            )}

            {task.progress > 0 && (
              <div>
                <div className="flex items-center justify-between text-xs mb-1.5">
                  <span className="text-dvn-text-muted font-medium uppercase tracking-wider">Progress</span>
                  <span className="font-mono text-dvn-text-primary">{task.progress}%</span>
                </div>
                <div className="h-2 rounded-full bg-white/10 overflow-hidden">
                  <div
                    className="h-full rounded-full bg-emerald-500 transition-all duration-300"
                    style={{ width: `${task.progress}%` }}
                  />
                </div>
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </>
  )
}
