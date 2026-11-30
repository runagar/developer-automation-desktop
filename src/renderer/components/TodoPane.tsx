import React, { useEffect, useMemo, useState } from 'react';
import { Plus } from 'lucide-react';
import { archivedTasks, openTasks, TodoSectionId, useTodoStore } from '../stores/todoStore';
import { useDragReorder } from '../hooks/useDragReorder';
import { DROP_END, moveBefore } from '../utils/reorder';
import { cn } from '../utils/cn';
import CollapsibleSection from './CollapsibleSection';
import TodoRow from './TodoRow';
import './TodoPane.css';

const OPEN_HEADINGS = ['Status', 'Description', 'External References', 'Created'];
const ARCHIVED_HEADINGS = ['Resolution', 'Description', 'External References', 'Created', 'Resolved'];
const HEADING_MODIFIER = ['status', 'description', 'refs', 'date', 'date'];

function firstLine(text: string): string {
  return text.split('\n').find((line) => line.trim().length > 0)?.trim() ?? '';
}

function Headings({ labels }: { labels: string[] }): React.ReactElement {
  return (
    <div className="todo-pane__headings">
      <span className="todo-pane__heading todo-pane__heading--move" />
      {labels.map((label, i) => (
        <span key={label} className={`todo-pane__heading todo-pane__heading--${HEADING_MODIFIER[i]}`}>
          <span className="todo-pane__heading-label">{label}</span>
        </span>
      ))}
      <span className="todo-pane__heading todo-pane__heading--actions" />
    </div>
  );
}

export default function TodoPane(): React.ReactElement {
  const tasks = useTodoStore((s) => s.tasks);
  const sections = useTodoStore((s) => s.sections);
  const load = useTodoStore((s) => s.load);
  const createTask = useTodoStore((s) => s.createTask);
  const reorderOpen = useTodoStore((s) => s.reorderOpen);
  const setSectionOpen = useTodoStore((s) => s.setSectionOpen);
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);

  useEffect(() => { void load(); }, [load]);

  const open = useMemo(() => openTasks(tasks), [tasks]);
  const archived = useMemo(() => archivedTasks(tasks), [tasks]);

  const reorder = useDragReorder({
    itemSelector: '.todo-pane__open .todo-row[data-task-id]',
    idAttribute: 'data-task-id',
    endZoneSelector: '.todo-pane__open',
    // Links open, and text being edited is selected — neither starts a drag.
    ignoreSelector: 'button, input, a, [contenteditable="true"]',
    onDrop: (id, target) => reorderOpen(moveBefore(open.map((t) => t.id), id, target)),
  });
  const canStartEdit = (): boolean => !reorder.isGesture();
  const dragged = reorder.dragId ? open.find((t) => t.id === reorder.dragId) : undefined;

  const toggle = (section: TodoSectionId): void => setSectionOpen(section, !sections[section]);
  const confirmingChange = (id: string) => (confirming: boolean): void => {
    setConfirmRemoveId((current) => (confirming ? id : current === id ? null : current));
  };

  return (
    <div className="todo-pane">
      <div className="todo-pane__scroll">
        <div className="todo-pane__content">
          <div className="todo-pane__toolbar">
            <button className="btn btn--micro todo-pane__new" onClick={() => void createTask()} title="New task">
              <Plus size={12} />
              NEW TASK
            </button>
          </div>

          <CollapsibleSection label="OPEN" count={open.length} open={sections.open} onToggle={() => toggle('open')}>
            {open.length === 0 ? (
              <div className="todo-pane__empty">No open tasks</div>
            ) : (
              <div className="todo-pane__table todo-pane__open">
                <Headings labels={OPEN_HEADINGS} />
                {open.map((task, i) => (
                  <TodoRow
                    key={task.id}
                    task={task}
                    isFirst={i === 0}
                    isLast={i === open.length - 1}
                    confirming={confirmRemoveId === task.id}
                    onConfirmingChange={confirmingChange(task.id)}
                    dragging={reorder.dragId === task.id}
                    dropTarget={reorder.dropTargetId === task.id}
                    onPointerDown={(e) => reorder.onPointerDown(task.id, e)}
                    canStartEdit={canStartEdit}
                  />
                ))}
                {reorder.dragId && (
                  <div className={cn('reorder-end', reorder.dropTargetId === DROP_END && 'reorder-end--active')} />
                )}
              </div>
            )}
          </CollapsibleSection>
        </div>
      </div>

      {/* Pinned to the bottom like ARCHIVED SESSIONS: expanding grows it
          upwards, up to half the panel, with its own scroll area. */}
      <div className="todo-pane__archived">
        <CollapsibleSection
          label="ARCHIVED"
          count={archived.length}
          open={sections.archived}
          onToggle={() => toggle('archived')}
        >
          <div className="todo-pane__archived-scroll">
            <div className="todo-pane__content">
              {archived.length === 0 ? (
                <div className="todo-pane__empty">No archived tasks</div>
              ) : (
                <div className="todo-pane__table">
                  <Headings labels={ARCHIVED_HEADINGS} />
                  {archived.map((task) => (
                    <TodoRow
                      key={task.id}
                      task={task}
                      isFirst={false}
                      isLast={false}
                      confirming={confirmRemoveId === task.id}
                      onConfirmingChange={confirmingChange(task.id)}
                      dragging={false}
                      dropTarget={false}
                      canStartEdit={canStartEdit}
                    />
                  ))}
                </div>
              )}
            </div>
          </div>
        </CollapsibleSection>
      </div>

      {dragged && reorder.dragPos && (
        <div className="drag-ghost" style={{ left: reorder.dragPos.x + 12, top: reorder.dragPos.y - 14 }}>
          <span className="todo-pane__ghost-status">{dragged.status}</span>
          <span className="todo-pane__ghost-text">{firstLine(dragged.description)}</span>
        </div>
      )}
    </div>
  );
}
