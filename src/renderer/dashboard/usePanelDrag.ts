import React, { useCallback, useEffect, useRef, useState } from 'react';
import { clampPlacement, GRID, Placement, ResizeHandle, toPct } from './layout';

// Dead zone threshold in pixels before drag activates
const DEAD_ZONE_PX = 4;
// Snap animation duration in ms
const SNAP_DURATION_MS = 150;
// Two dead-zone header clicks within this window maximize/restore
const DOUBLE_CLICK_MS = 300;

interface DragState {
  id: string;
  kind: 'move' | 'resize';
  handle?: ResizeHandle;
  startX: number;
  startY: number;
  pixelDx: number;
  pixelDy: number;
  cellW: number;
  cellH: number;
  original: Placement;
  snap: Placement;
  active: boolean;
  pointerId: number;
  captureElement: HTMLElement;
}

interface PixelRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface SnapState {
  id: string;
  kind: 'move' | 'resize' | 'maximize';
  snap: Placement;
  original: Placement;
  // Move: pixel offsets for FLIP animation
  fromTransformX: number;
  fromTransformY: number;
  targetTransformX: number;
  targetTransformY: number;
  // Resize/maximize: pixel rects for animation
  fromPx?: PixelRect;
  targetPx?: PixelRect;
  // Whether the transition CSS has been applied (needs a frame delay)
  animating: boolean;
}

export interface PanelDragOptions {
  /** The grid container; placements are fractions of its size. */
  rootRef: React.RefObject<HTMLElement>;
  locked: boolean;
  getPlacement: (id: string) => Placement | undefined;
  setPlacement: (id: string, placement: Placement) => void;
  bringToFront: (id: string) => void;
  /** Where a maximize/restore toggle on this panel lands, or null for none. */
  maximizeTarget: (id: string) => Placement | null;
  /** Applies the toggle to the store once its animation has played. */
  commitMaximize: (id: string) => void;
}

export interface PanelDrag {
  startDrag: (id: string, placement: Placement) => (e: React.PointerEvent) => void;
  startResize: (id: string, placement: Placement) => (e: React.PointerEvent, handle: ResizeHandle) => void;
  animateMaximize: (id: string) => void;
  /** Positioning override while a panel is being dragged or is snapping. */
  dragStyle: (id: string, placement: Placement) => React.CSSProperties | undefined;
  isDragging: (id: string) => boolean;
  isSnapping: (id: string) => boolean;
  /** Style for the `.panel-drag-shadow` preview, or null when nothing is dragged. */
  shadowStyle: React.CSSProperties | null;
}

/** Compute snapped target placement from pixel delta. */
function computeSnap(drag: DragState): Placement {
  const { kind, handle, original, pixelDx, pixelDy, cellW, cellH } = drag;
  const dxCells = Math.round(pixelDx / cellW);
  const dyCells = Math.round(pixelDy / cellH);

  if (kind === 'move') {
    return clampPlacement({
      ...original,
      x: original.x + dxCells,
      y: original.y + dyCells,
    });
  }

  // Resize
  let { x, y, w, h } = original;
  const hdl = handle!;
  if (hdl.includes('e')) w = original.w + dxCells;
  if (hdl.includes('s')) h = original.h + dyCells;
  if (hdl.includes('w')) { x = original.x + dxCells; w = original.w - dxCells; }
  if (hdl.includes('n')) { y = original.y + dyCells; h = original.h - dyCells; }
  return clampPlacement({ ...original, x, y, w, h });
}

function toPixels(p: Placement, containerW: number, containerH: number): PixelRect {
  return {
    left: (p.x / GRID) * containerW,
    top: (p.y / GRID) * containerH,
    width: (p.w / GRID) * containerW,
    height: (p.h / GRID) * containerH,
  };
}

/** The rect a resize drag currently covers, in pixels. */
function resizedPixels(drag: DragState, containerW: number, containerH: number): PixelRect {
  const orig = toPixels(drag.original, containerW, containerH);
  let { left, top, width, height } = orig;
  const hdl = drag.handle!;
  if (hdl.includes('e')) width = orig.width + drag.pixelDx;
  if (hdl.includes('s')) height = orig.height + drag.pixelDy;
  if (hdl.includes('w')) { left = orig.left + drag.pixelDx; width = orig.width - drag.pixelDx; }
  if (hdl.includes('n')) { top = orig.top + drag.pixelDy; height = orig.height - drag.pixelDy; }
  return { left, top, width: Math.max(width, 20), height: Math.max(height, 20) };
}

/**
 * Grid drag, resize and maximize for absolutely positioned panels: a pixel-
 * smooth drag with a dead zone and pointer capture, a dashed shadow snapped to
 * the grid, and a short ease-out snap animation on release. Header double-click
 * (two dead-zone clicks) animates a maximize/restore.
 */
export function usePanelDrag(options: PanelDragOptions): PanelDrag {
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const [dragState, setDragState] = useState<DragState | null>(null);
  const [snapState, setSnapState] = useState<SnapState | null>(null);
  const dragRef = useRef<DragState | null>(null);
  dragRef.current = dragState;

  const lastHeaderClickRef = useRef<{ id: string; time: number } | null>(null);

  const containerSize = useCallback((): { width: number; height: number } => {
    const rect = optionsRef.current.rootRef.current?.getBoundingClientRect();
    return { width: rect?.width ?? 1, height: rect?.height ?? 1 };
  }, []);

  const animateMaximize = useCallback((id: string) => {
    const { getPlacement, maximizeTarget } = optionsRef.current;
    const placement = getPlacement(id);
    if (!placement) return;
    const target = maximizeTarget(id);
    if (!target) return;

    const { width, height } = containerSize();
    setSnapState({
      id,
      kind: 'maximize',
      snap: target,
      original: placement,
      fromTransformX: 0,
      fromTransformY: 0,
      targetTransformX: 0,
      targetTransformY: 0,
      fromPx: toPixels(placement, width, height),
      targetPx: toPixels(target, width, height),
      animating: false,
    });
  }, [containerSize]);

  const handlePointerMove = useCallback((e: PointerEvent) => {
    const drag = dragRef.current;
    if (!drag) return;

    const pixelDx = e.clientX - drag.startX;
    const pixelDy = e.clientY - drag.startY;

    if (!drag.active) {
      if (Math.hypot(pixelDx, pixelDy) < DEAD_ZONE_PX) return;
      optionsRef.current.bringToFront(drag.id);
      const activated: DragState = { ...drag, active: true, pixelDx, pixelDy, snap: computeSnap({ ...drag, pixelDx, pixelDy }) };
      dragRef.current = activated;
      setDragState(activated);
      return;
    }

    const updated: DragState = { ...drag, pixelDx, pixelDy, snap: computeSnap({ ...drag, pixelDx, pixelDy }) };
    dragRef.current = updated;
    setDragState(updated);
  }, []);

  const handlePointerUp = useCallback(() => {
    const drag = dragRef.current;
    if (!drag) return;

    try { drag.captureElement.releasePointerCapture(drag.pointerId); } catch { /* already released */ }

    if (!drag.active) {
      // Dead-zone click — manually focus the panel (preventDefault blocks default focus)
      const section = drag.captureElement.closest<HTMLElement>('[data-panel-id]');
      section?.focus();

      if (drag.kind === 'move') {
        const now = Date.now();
        const last = lastHeaderClickRef.current;
        if (last && last.id === drag.id && now - last.time < DOUBLE_CLICK_MS) {
          lastHeaderClickRef.current = null;
          animateMaximize(drag.id);
        } else {
          lastHeaderClickRef.current = { id: drag.id, time: now };
        }
      }

      setDragState(null);
      dragRef.current = null;
      return;
    }

    const { width, height } = containerSize();

    if (drag.kind === 'move') {
      setSnapState({
        id: drag.id,
        kind: 'move',
        snap: drag.snap,
        original: drag.original,
        fromTransformX: drag.pixelDx,
        fromTransformY: drag.pixelDy,
        targetTransformX: ((drag.snap.x - drag.original.x) / GRID) * width,
        targetTransformY: ((drag.snap.y - drag.original.y) / GRID) * height,
        animating: false,
      });
    } else {
      setSnapState({
        id: drag.id,
        kind: 'resize',
        snap: drag.snap,
        original: drag.original,
        fromTransformX: 0,
        fromTransformY: 0,
        targetTransformX: 0,
        targetTransformY: 0,
        fromPx: resizedPixels(drag, width, height),
        targetPx: toPixels(drag.snap, width, height),
        animating: false,
      });
    }

    setDragState(null);
    dragRef.current = null;
  }, [animateMaximize, containerSize]);

  // Trigger animation on next frame after snap state is set, then commit after duration
  useEffect(() => {
    if (!snapState || snapState.animating) return;
    const rafId = requestAnimationFrame(() => {
      setSnapState((s) => s ? { ...s, animating: true } : null);
    });
    return () => cancelAnimationFrame(rafId);
  }, [snapState?.id, snapState?.animating]);

  useEffect(() => {
    if (!snapState?.animating) return;
    const timer = setTimeout(() => {
      if (snapState.kind === 'maximize') {
        optionsRef.current.commitMaximize(snapState.id);
      } else {
        optionsRef.current.setPlacement(snapState.id, snapState.snap);
      }
      setSnapState(null);
    }, SNAP_DURATION_MS + 10);
    return () => clearTimeout(timer);
  }, [snapState?.animating, snapState?.id]);

  const handleLostCapture = useCallback(() => {
    const drag = dragRef.current;
    if (!drag) return;
    if (drag.active) {
      optionsRef.current.setPlacement(drag.id, drag.snap);
    }
    setDragState(null);
    dragRef.current = null;
    setSnapState(null);
  }, []);

  const begin = useCallback((
    e: React.PointerEvent, id: string, placement: Placement, kind: DragState['kind'], handle?: ResizeHandle,
  ) => {
    if (optionsRef.current.locked) return;
    e.preventDefault();
    const { width, height } = containerSize();
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);

    const initial: DragState = {
      id, kind, handle, startX: e.clientX, startY: e.clientY,
      pixelDx: 0, pixelDy: 0, cellW: width / GRID, cellH: height / GRID,
      original: placement, snap: placement,
      active: false, pointerId: e.pointerId, captureElement: el,
    };
    dragRef.current = initial;
    setDragState(initial);
  }, [containerSize]);

  const startDrag = useCallback((id: string, placement: Placement) => (e: React.PointerEvent) => {
    begin(e, id, placement, 'move');
  }, [begin]);

  const startResize = useCallback((id: string, placement: Placement) => (e: React.PointerEvent, handle: ResizeHandle) => {
    begin(e, id, placement, 'resize', handle);
  }, [begin]);

  // Attach pointer event handlers to the capture element when drag starts
  useEffect(() => {
    const drag = dragState;
    if (!drag) return;
    const el = drag.captureElement;
    el.addEventListener('pointermove', handlePointerMove);
    el.addEventListener('pointerup', handlePointerUp);
    el.addEventListener('lostpointercapture', handleLostCapture);
    return () => {
      el.removeEventListener('pointermove', handlePointerMove);
      el.removeEventListener('pointerup', handlePointerUp);
      el.removeEventListener('lostpointercapture', handleLostCapture);
    };
  }, [dragState?.id, dragState?.captureElement, handlePointerMove, handlePointerUp, handleLostCapture]);

  const dragStyle = (id: string, placement: Placement): React.CSSProperties | undefined => {
    // Snap animation
    if (snapState && snapState.id === id) {
      // Guard: if the store already reflects the snap position, no override needed.
      // This prevents a double-offset flicker if the store updates before snapState clears.
      if (placement.x === snapState.snap.x && placement.y === snapState.snap.y &&
          placement.w === snapState.snap.w && placement.h === snapState.snap.h) {
        return undefined;
      }

      if (snapState.kind === 'move') {
        if (snapState.animating) {
          return {
            transform: `translate(${snapState.targetTransformX}px, ${snapState.targetTransformY}px)`,
            transition: `transform ${SNAP_DURATION_MS}ms ease-out`,
            zIndex: 9999,
          };
        }
        // First frame: keep at current drag position (no transition, no jump)
        return {
          transform: `translate(${snapState.fromTransformX}px, ${snapState.fromTransformY}px)`,
          zIndex: 9999,
        };
      }

      // Resize snap
      if (snapState.animating && snapState.targetPx) {
        return {
          left: `${snapState.targetPx.left}px`,
          top: `${snapState.targetPx.top}px`,
          width: `${snapState.targetPx.width}px`,
          height: `${snapState.targetPx.height}px`,
          zIndex: 9999,
          position: 'absolute' as const,
          transition: `left ${SNAP_DURATION_MS}ms ease-out, top ${SNAP_DURATION_MS}ms ease-out, width ${SNAP_DURATION_MS}ms ease-out, height ${SNAP_DURATION_MS}ms ease-out`,
        };
      }
      if (snapState.fromPx) {
        // First frame: keep at current resize position (no transition)
        return {
          left: `${snapState.fromPx.left}px`,
          top: `${snapState.fromPx.top}px`,
          width: `${snapState.fromPx.width}px`,
          height: `${snapState.fromPx.height}px`,
          zIndex: 9999,
          position: 'absolute' as const,
        };
      }
    }

    // Active drag
    if (dragState?.active && dragState.id === id) {
      if (dragState.kind === 'move') {
        return {
          transform: `translate(${dragState.pixelDx}px, ${dragState.pixelDy}px)`,
          zIndex: 9999,
        };
      }
      // Resize: pixel-level position override
      const rect = optionsRef.current.rootRef.current?.getBoundingClientRect();
      if (!rect) return undefined;
      const px = resizedPixels(dragState, rect.width, rect.height);
      return {
        left: `${px.left}px`,
        top: `${px.top}px`,
        width: `${px.width}px`,
        height: `${px.height}px`,
        zIndex: 9999,
        position: 'absolute' as const,
      };
    }

    return undefined;
  };

  const shadowStyle: React.CSSProperties | null = dragState?.active
    ? {
      left: `${toPct(dragState.snap.x)}%`,
      top: `${toPct(dragState.snap.y)}%`,
      width: `${toPct(dragState.snap.w)}%`,
      height: `${toPct(dragState.snap.h)}%`,
      zIndex: 9998,
    }
    : null;

  return {
    startDrag,
    startResize,
    animateMaximize,
    dragStyle,
    isDragging: (id) => !!dragState?.active && dragState.id === id,
    isSnapping: (id) => snapState?.id === id,
    shadowStyle,
  };
}
