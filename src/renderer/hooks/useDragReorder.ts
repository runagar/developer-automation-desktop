import React, { useCallback, useEffect, useRef, useState } from 'react';
import { DROP_END } from '../utils/reorder';

const DRAG_DEAD_ZONE_PX = 5;

interface DragReorderOptions {
  /** Matches a reorderable item. Each item carries its id in `idAttribute`. */
  itemSelector: string;
  idAttribute: string;
  /** With no item under the pointer, being over one of these means "drop last". */
  endZoneSelector: string;
  /** A press on one of these never starts a drag. */
  ignoreSelector?: string;
  /** `target` is the item to drop before, or `DROP_END`. */
  onDrop: (id: string, target: string) => void;
}

export interface DragReorder {
  dragId: string | null;
  dropTargetId: string | null;
  dragPos: { x: number; y: number } | null;
  onPointerDown: (id: string, e: React.PointerEvent) => void;
  /**
   * True from a press until one frame after it ends. A click or focus in that
   * window belongs to the press (or the drag it became) — callers use this to
   * keep a drop from also selecting or editing the item under the pointer.
   */
  isGesture: () => boolean;
}

/**
 * Pointer drag-to-reorder for a vertical list: a floating ghost follows the
 * pointer and a drop line marks the item the dragged one will land before.
 */
export function useDragReorder({
  itemSelector, idAttribute, endZoneSelector, ignoreSelector = 'button, input', onDrop,
}: DragReorderOptions): DragReorder {
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropTargetId, setDropTargetId] = useState<string | null>(null);
  const [dragPos, setDragPos] = useState<{ x: number; y: number } | null>(null);
  const startRef = useRef<{ id: string; y: number; x: number; active: boolean } | null>(null);
  const dropTargetRef = useRef<string | null>(null);
  const justDraggedRef = useRef(false);
  const onDropRef = useRef(onDrop);
  onDropRef.current = onDrop;

  const onPointerDown = useCallback((id: string, e: React.PointerEvent) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest(ignoreSelector)) return;
    e.stopPropagation(); // Prevent panel drag from activating
    startRef.current = { id, y: e.clientY, x: e.clientX, active: false };
  }, [ignoreSelector]);

  useEffect(() => {
    const setDropTarget = (target: string | null): void => {
      dropTargetRef.current = target;
      setDropTargetId(target);
    };

    const handleMove = (e: PointerEvent): void => {
      const drag = startRef.current;
      if (!drag) return;
      if (!drag.active) {
        if (Math.abs(e.clientY - drag.y) < DRAG_DEAD_ZONE_PX) return;
        drag.active = true;
        setDragId(drag.id);
        document.body.style.userSelect = 'none';
      }
      setDragPos({ x: e.clientX, y: e.clientY });
      const el = document.elementFromPoint(e.clientX, e.clientY);
      const item = el?.closest<HTMLElement>(itemSelector);
      const targetId = item?.getAttribute(idAttribute) ?? null;
      if (targetId && targetId !== drag.id) {
        setDropTarget(targetId);
      } else if (!targetId && el?.closest(endZoneSelector)) {
        setDropTarget(DROP_END);
      } else {
        setDropTarget(null);
      }
    };

    const handleUp = (): void => {
      const drag = startRef.current;
      if (!drag) return;
      if (drag.active) {
        justDraggedRef.current = true;
        requestAnimationFrame(() => { justDraggedRef.current = false; });
        if (dropTargetRef.current) onDropRef.current(drag.id, dropTargetRef.current);
      }
      startRef.current = null;
      setDragId(null);
      setDropTarget(null);
      setDragPos(null);
      document.body.style.userSelect = '';
    };

    document.addEventListener('pointermove', handleMove);
    document.addEventListener('pointerup', handleUp);
    return () => {
      document.removeEventListener('pointermove', handleMove);
      document.removeEventListener('pointerup', handleUp);
    };
  }, [itemSelector, idAttribute, endZoneSelector]);

  const isGesture = useCallback(() => justDraggedRef.current || startRef.current !== null, []);

  return { dragId, dropTargetId, dragPos, onPointerDown, isGesture };
}
