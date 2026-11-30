import React, { useEffect, useRef, useState } from 'react';
import WorkspacePanel, { PanelHandle } from './WorkspacePanel';
import { useLayoutStore, useTabInstances, useTabLocked } from '../stores/layoutStore';
import {
  PanelInstance, PANEL_LABELS, panelOrder, computeMaximize, ToolTabId,
} from '../dashboard/layout';
import { usePanelDrag } from '../dashboard/usePanelDrag';
import { cn } from '../utils/cn';
import './Workspace.css';

interface Props {
  /** The tool tab this workspace renders. */
  tabId: ToolTabId;
  /** Inactive workspaces stay mounted but hidden, so their panels never tear down. */
  isActiveTab: boolean;
  renderBody: (instance: PanelInstance, isFocused: boolean) => React.ReactNode;
  renderTitle?: (instance: PanelInstance) => React.ReactNode;
  focusEntry: (instance: PanelInstance) => (() => void) | undefined;
  onCloseInstance: (instance: PanelInstance) => void;
}

export default function Workspace({
  tabId, isActiveTab, renderBody, renderTitle, focusEntry, onCloseInstance,
}: Props): React.ReactElement {
  const instances = useTabInstances(tabId);
  const locked = useTabLocked(tabId);
  const setPlacement = useLayoutStore((s) => s.setPlacement);
  const bringToFront = useLayoutStore((s) => s.bringToFront);
  const maximizePanel = useLayoutStore((s) => s.maximizePanel);
  const rootRef = useRef<HTMLDivElement>(null);
  const [focusedInstanceId, setFocusedInstanceId] = useState<string | null>(null);

  const panelRefs = useRef<Map<string, PanelHandle>>(new Map());

  const drag = usePanelDrag({
    rootRef,
    locked,
    getPlacement: (id) => useLayoutStore.getState().tabs[tabId].instances.find((i) => i.id === id)?.placement,
    setPlacement,
    bringToFront,
    maximizeTarget: (id) => computeMaximize(useLayoutStore.getState().tabs[tabId].instances, id)?.placement ?? null,
    commitMaximize: maximizePanel,
  });

  // --- Focus tracking (highlight + Ctrl+Tab start point) ---

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;

    const onFocusIn = (e: FocusEvent): void => {
      const el = (e.target as HTMLElement | null)?.closest('[data-panel-id]');
      const id = el?.getAttribute('data-panel-id') ?? null;
      setFocusedInstanceId(id);
    };
    const onFocusOut = (): void => {
      requestAnimationFrame(() => {
        const active = document.activeElement as HTMLElement | null;
        // Scope to this workspace: focus landing in another (hidden) tab's panel
        // must still clear this one's highlight.
        if (!active || !root.contains(active)) { setFocusedInstanceId(null); return; }
        const el = active.closest('[data-panel-id]');
        const id = el?.getAttribute('data-panel-id') ?? null;
        if (!id) setFocusedInstanceId(null);
      });
    };

    root.addEventListener('focusin', onFocusIn);
    root.addEventListener('focusout', onFocusOut);
    return () => {
      root.removeEventListener('focusin', onFocusIn);
      root.removeEventListener('focusout', onFocusOut);
    };
  }, []);

  // --- Cross-panel Ctrl+Tab cycling (window capture, before xterm) ---

  const focusedRef = useRef<string | null>(null);
  focusedRef.current = focusedInstanceId;
  const instancesRef = useRef(instances);
  instancesRef.current = instances;
  // Every mounted workspace registers this window-level handler, so the hidden
  // ones must bail out. Read through a ref to avoid re-registering per render.
  const isActiveTabRef = useRef(isActiveTab);
  isActiveTabRef.current = isActiveTab;

  useEffect(() => {
    const FOCUSABLE = [
      'a[href]',
      'button:not([disabled]):not([tabindex="-1"])',
      'input:not([disabled])',
      'textarea:not([disabled])',
      'select:not([disabled])',
      '[tabindex="0"]',
    ].join(', ');

    const handler = (e: KeyboardEvent): void => {
      if (e.key !== 'Tab') return;
      if (!isActiveTabRef.current) return;

      const active = document.activeElement as HTMLElement | null;
      if (active?.closest('[data-focus-trap]')) return;

      if (e.ctrlKey) {
        const order = panelOrder(instancesRef.current);
        if (order.length === 0) return;
        e.preventDefault();
        e.stopPropagation();

        const current = focusedRef.current;
        const idx = current ? order.findIndex((inst) => inst.id === current) : -1;
        const next = e.shiftKey
          ? order[(idx - 1 + order.length) % order.length]
          : order[(idx + 1) % order.length];

        bringToFront(next.id);
        panelRefs.current.get(next.id)?.focus();
        return;
      }

      // Plain Tab: wrap within the focused panel so focus never escapes.
      // Skip if focus is inside a dropdown (its own Tab handler manages cycling).
      if (active?.closest('.dropdown')) return;

      const panel = active?.closest('[data-panel-id]') as HTMLElement | null;
      if (!panel) {
        e.preventDefault();
        return;
      }

      const focusables = Array.from(
        panel.querySelectorAll<HTMLElement>(FOCUSABLE)
      ).filter((n) => n.offsetParent !== null);

      if (focusables.length === 0) return;

      const first = focusables[0];
      const last = focusables[focusables.length - 1];

      if (e.shiftKey && active === first) {
        e.preventDefault();
        first.focus(); // keep at boundary
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', handler, true);
    return () => window.removeEventListener('keydown', handler, true);
  }, [bringToFront]);

  const visibleInstances = panelOrder(instances);

  return (
    <div
      className={cn('workspace', isActiveTab ? 'workspace--active' : 'workspace--hidden')}
      ref={rootRef}
    >
      {drag.shadowStyle && <div className="panel-drag-shadow" style={drag.shadowStyle} />}

      {instances.map((inst) => (
        <WorkspacePanel
          key={inst.id}
          id={inst.id}
          title={renderTitle ? renderTitle(inst) : PANEL_LABELS[inst.type]}
          placement={inst.placement}
          mode={inst.mode}
          locked={locked}
          isFocused={focusedInstanceId === inst.id}
          isDragging={drag.isDragging(inst.id)}
          isSnapping={drag.isSnapping(inst.id)}
          dragStyle={drag.dragStyle(inst.id, inst.placement)}
          focusEntry={focusEntry(inst)}
          ref={(h) => {
            if (h) panelRefs.current.set(inst.id, h);
            else panelRefs.current.delete(inst.id);
          }}
          onDragStart={drag.startDrag(inst.id, inst.placement)}
          onResizeStart={drag.startResize(inst.id, inst.placement)}
          onActivate={() => bringToFront(inst.id)}
          onClose={() => onCloseInstance(inst)}
          onMaximize={() => drag.animateMaximize(inst.id)}
        >
          {renderBody(inst, focusedInstanceId === inst.id)}
        </WorkspacePanel>
      ))}

      {isActiveTab && visibleInstances.length === 0 && (
        <div className="workspace__all-hidden">
          ALL PANELS HIDDEN — REOPEN FROM THE PANEL MENU OR DOUBLE-CLICK A SESSION
        </div>
      )}
    </div>
  );
}
