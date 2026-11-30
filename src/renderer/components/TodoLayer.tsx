import React, { useEffect, useRef, useState } from 'react';
import WorkspacePanel, { PanelHandle } from './WorkspacePanel';
import TodoPane from './TodoPane';
import { useActiveLocked, useLayoutStore } from '../stores/layoutStore';
import { TODO_PANEL_ID, toggleFullGrid } from '../dashboard/layout';
import { usePanelDrag } from '../dashboard/usePanelDrag';
import './TodoLayer.css';

function isEditable(target: EventTarget): boolean {
  return target instanceof HTMLElement
    && (target.isContentEditable || target.closest('input, textarea, select') !== null);
}

/**
 * The TODO list: one app-wide panel floating above whichever tab is active.
 * It is not part of any tab's layout, so it has its own geometry and its own
 * layer, but the same chrome and grid drag/resize/maximize as every panel.
 * The TODO button toggles it; Escape or pressing anywhere else closes it.
 */
export default function TodoLayer(): React.ReactElement | null {
  const todo = useLayoutStore((s) => s.todoPanel);
  const closeTodoPanel = useLayoutStore((s) => s.closeTodoPanel);
  const setTodoPlacement = useLayoutStore((s) => s.setTodoPlacement);
  const maximizeTodoPanel = useLayoutStore((s) => s.maximizeTodoPanel);
  const locked = useActiveLocked();
  const rootRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<PanelHandle>(null);
  const [focused, setFocused] = useState(false);

  const drag = usePanelDrag({
    rootRef,
    locked,
    getPlacement: () => useLayoutStore.getState().todoPanel.placement,
    setPlacement: (_id, placement) => setTodoPlacement(placement),
    bringToFront: () => { /* always on top already */ },
    maximizeTarget: () => {
      const { placement, preMaximizePlacement } = useLayoutStore.getState().todoPanel;
      return toggleFullGrid(placement, preMaximizePlacement).placement;
    },
    commitMaximize: () => maximizeTodoPanel(),
  });

  useEffect(() => {
    // A focused element that unmounts fires no blur, so the highlight is reset here.
    if (!todo.open) {
      setFocused(false);
      return;
    }
    const frame = requestAnimationFrame(() => panelRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [todo.open]);

  // Pressing anywhere outside the panel closes it.
  // - Capture phase, and `pointerdown`: a panel header starting a drag cancels
  //   the compatibility `mousedown`, and the session list stops propagation.
  // - The TODO button is left to its own click, which toggles. Closing here as
  //   well would have that click reopen the panel straight away.
  // - The layer itself never takes the pointer, so "inside" is the panel.
  // - A field still being edited is blurred first, so it confirms through its
  //   usual path rather than being unmounted mid-edit.
  useEffect(() => {
    if (!todo.open) return undefined;
    const onPointerDown = (e: PointerEvent): void => {
      const target = e.target as Element | null;
      const layer = rootRef.current;
      if (!target || !layer || layer.contains(target)) return;
      if (target.closest('[data-todo-toggle]')) return;
      const active = document.activeElement;
      if (active instanceof HTMLElement && layer.contains(active)) active.blur();
      closeTodoPanel();
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => document.removeEventListener('pointerdown', onPointerDown, true);
  }, [todo.open, closeTodoPanel]);

  if (!todo.open) return null;

  const handleKeyDown = (e: React.KeyboardEvent): void => {
    // Fields consume their own Escape to leave edit mode; only an unused one closes.
    if (e.key !== 'Escape' || e.defaultPrevented || isEditable(e.target)) return;
    e.preventDefault();
    closeTodoPanel();
  };

  return (
    <div
      ref={rootRef}
      className="todo-layer"
      onKeyDown={handleKeyDown}
      onFocus={() => setFocused(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocused(false);
      }}
    >
      {drag.shadowStyle && <div className="panel-drag-shadow" style={drag.shadowStyle} />}
      <WorkspacePanel
        ref={panelRef}
        id={TODO_PANEL_ID}
        title="TODO list"
        placement={todo.placement}
        mode="singleton"
        locked={locked}
        closable={false}
        isFocused={focused}
        isDragging={drag.isDragging(TODO_PANEL_ID)}
        isSnapping={drag.isSnapping(TODO_PANEL_ID)}
        dragStyle={drag.dragStyle(TODO_PANEL_ID, todo.placement)}
        onDragStart={drag.startDrag(TODO_PANEL_ID, todo.placement)}
        onResizeStart={drag.startResize(TODO_PANEL_ID, todo.placement)}
        onActivate={() => { /* always on top already */ }}
        onClose={() => { /* closed from the TODO button only */ }}
        onMaximize={() => drag.animateMaximize(TODO_PANEL_ID)}
      >
        <TodoPane />
      </WorkspacePanel>
    </div>
  );
}
