import React, { useRef } from 'react';
import { LayersArrowDown, LayersArrowUp, SquareCheck, SquareX, Trash } from 'lucide-react';
import { TodoTask } from '../../main/types';
import { useTodoStore } from '../stores/todoStore';
import { useDismiss } from './dropdown';
import { focusOwningPanel } from '../dashboard/usePanelFocus';
import { absoluteDate } from '../utils/absoluteTime';
import { cn } from '../utils/cn';
import TodoStatus from './TodoStatus';
import TodoDescription from './TodoDescription';
import TodoReferences from './TodoReferences';
import './TodoRow.css';

interface Props {
  task: TodoTask;
  isFirst: boolean;
  isLast: boolean;
  /** Showing the remove confirmation instead of the action buttons. */
  confirming: boolean;
  onConfirmingChange: (confirming: boolean) => void;
  dragging: boolean;
  dropTarget: boolean;
  /** Starts a drag; absent for archived tasks, which cannot be reordered. */
  onPointerDown?: (e: React.PointerEvent) => void;
  /** False while a click belongs to a drag. */
  canStartEdit: () => boolean;
}

// These buttons unmount as they are clicked (hover-only, or replaced by the
// confirmation). Chromium would focus them anyway, and focus would then drop
// out of the panel. So the press hands focus to the panel instead, which also
// confirms any field still being edited.
const keepFocus = (e: React.MouseEvent): void => {
  e.preventDefault();
  focusOwningPanel(e.currentTarget);
};

export default function TodoRow({
  task, isFirst, isLast, confirming, onConfirmingChange, dragging, dropTarget, onPointerDown, canStartEdit,
}: Props): React.ReactElement {
  const archived = task.resolution !== null;
  const autoEdit = useTodoStore((s) => s.editRequest === task.id);
  const clearEditRequest = useTodoStore((s) => s.clearEditRequest);
  const updateTask = useTodoStore((s) => s.updateTask);
  const moveToTop = useTodoStore((s) => s.moveToTop);
  const moveToBottom = useTodoStore((s) => s.moveToBottom);
  const resolveTask = useTodoStore((s) => s.resolveTask);
  const removeTask = useTodoStore((s) => s.removeTask);
  const actionsRef = useRef<HTMLDivElement>(null);

  useDismiss(actionsRef, confirming, () => onConfirmingChange(false));

  return (
    <div
      className={cn(
        'todo-row',
        confirming && 'todo-row--confirming',
        dragging && 'reorder-item--dragging',
        dropTarget && 'reorder-item--drop-target',
      )}
      data-task-id={task.id}
      onPointerDown={onPointerDown}
    >
      <div className="todo-row__move">
        {!archived && !confirming && (
          <>
            <span className="todo-row__move-slot">
              {!isFirst && (
                <button
                  className="todo-row__icon"
                  tabIndex={-1}
                  title="Move to top"
                  onMouseDown={keepFocus}
                  onClick={() => moveToTop(task.id)}
                >
                  <LayersArrowUp size={16} />
                </button>
              )}
            </span>
            <span className="todo-row__move-slot">
              {!isLast && (
                <button
                  className="todo-row__icon"
                  tabIndex={-1}
                  title="Move to bottom"
                  onMouseDown={keepFocus}
                  onClick={() => moveToBottom(task.id)}
                >
                  <LayersArrowDown size={16} />
                </button>
              )}
            </span>
          </>
        )}
      </div>

      <div className="todo-row__status">
        {task.resolution === null ? (
          <TodoStatus
            value={task.status}
            canStartEdit={canStartEdit}
            onCommit={(status) => updateTask(task.id, { status })}
          />
        ) : (
          <span className={cn('state-chip', task.resolution === 'done' ? 'state-chip--ok' : 'state-chip--neutral')}>
            {task.resolution === 'done' ? 'Done' : 'Abandoned'}
          </span>
        )}
      </div>

      <div className="todo-row__description">
        <TodoDescription
          description={task.description}
          autoEdit={autoEdit}
          onAutoEditDone={clearEditRequest}
          canStartEdit={canStartEdit}
          onSave={(description) => updateTask(task.id, { description })}
        />
      </div>

      <div className="todo-row__refs">
        <TodoReferences
          refs={task.refs}
          canStartEdit={canStartEdit}
          onCommit={(refs) => updateTask(task.id, { refs })}
        />
      </div>

      <div className="todo-row__date">{absoluteDate(task.createdAt)}</div>
      {archived && <div className="todo-row__date">{absoluteDate(task.resolvedAt)}</div>}

      <div className="todo-row__actions" ref={actionsRef}>
        {confirming ? (
          <>
            <button
              className="btn btn--micro btn--primary"
              tabIndex={-1}
              title="Confirm remove"
              onMouseDown={keepFocus}
              onClick={() => removeTask(task.id)}
            >✓</button>
            <button
              className="btn btn--micro"
              tabIndex={-1}
              title="Cancel"
              onMouseDown={keepFocus}
              onClick={() => onConfirmingChange(false)}
            >✕</button>
          </>
        ) : (
          <>
            {!archived && (
              <>
                <button
                  className="todo-row__icon todo-row__icon--resolve"
                  tabIndex={-1}
                  title="Resolve (Done)"
                  onMouseDown={keepFocus}
                  onClick={() => resolveTask(task.id, 'done')}
                >
                  <SquareCheck size={16} />
                </button>
                <button
                  className="todo-row__icon"
                  tabIndex={-1}
                  title="Archive (Abandoned)"
                  onMouseDown={keepFocus}
                  onClick={() => resolveTask(task.id, 'abandoned')}
                >
                  <SquareX size={16} />
                </button>
              </>
            )}
            <button
              className="todo-row__icon todo-row__icon--remove"
              tabIndex={-1}
              title="Remove permanently"
              onMouseDown={keepFocus}
              onClick={() => onConfirmingChange(true)}
            >
              <Trash size={16} />
            </button>
          </>
        )}
      </div>
    </div>
  );
}
