import React, { useState, useRef, useEffect, forwardRef, useImperativeHandle, useCallback } from 'react';
import { Session, WorkspaceGroup, SessionAgent, CreateSessionOptions, PrCandidate, SessionPr } from '../../main/types';
import { PanelType } from '../dashboard/layout';
import { useSessionStore } from '../stores/sessionStore';
import { useSessionPrStore } from '../stores/sessionPrStore';
import { useLayoutStore } from '../stores/layoutStore';
import StateIndicator from './StateIndicator';
import ConfirmDialog from './ConfirmDialog';
import SessionContextMenu from './SessionContextMenu';
import SessionPrTags from './SessionPrTags';
import PrContextMenu from './PrContextMenu';
import PrSwitchConfirm from './PrSwitchConfirm';
import TrackPrDialog, { TrackPrLinkMode } from './TrackPrDialog';
import { useOpenPullRequest } from '../hooks/useOpenPullRequest';
import { suppressClicksFor } from '../utils/clickGuard';
import { Dropdown, DropdownItem, DropdownSection, useDismiss } from './dropdown';
import WorkspaceMenuItems from './WorkspaceMenuItems';
import { usePanelFocus } from '../dashboard/usePanelFocus';
import { useDragReorder } from '../hooks/useDragReorder';
import { DROP_END, moveBefore } from '../utils/reorder';
import { cn } from '../utils/cn';
import './SessionList.css';

const DOUBLE_CLICK_GUARD_MS = 500;

const AGENT_OPTIONS: { value: SessionAgent; label: string }[] = [
  { value: 'opencode', label: 'OpenCode' },
  { value: 'copilot', label: 'Copilot CLI' },
];

export interface SessionListHandle {
  focus: () => void;
}

interface Props {
  sessions: Session[];
  activeSessionId: string | null;
  workspaceGroups: WorkspaceGroup[];
  onSelect: (id: string) => void;
  onCreate: (options: CreateSessionOptions) => Promise<void>;
  onArchive: (id: string) => Promise<void>;
  onUnarchive: (id: string) => Promise<void>;
  onDestroy: (id: string) => Promise<void>;
  onRevive: (id: string) => Promise<void>;
  onDoubleClickSession: (id: string) => void;
  onContextMenuSpawn: (type: PanelType, sessionId: string) => void;
  onRename: (id: string, name: string) => void;
  openDropdownWithKeyboardRef: React.MutableRefObject<() => void>;
}

export default forwardRef<SessionListHandle, Props>(function SessionList({
  sessions, activeSessionId, workspaceGroups, onSelect, onCreate, onArchive, onUnarchive, onDestroy, onRevive,
  onDoubleClickSession, onContextMenuSpawn, onRename,
  openDropdownWithKeyboardRef,
}: Props, ref): React.ReactElement {
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [dropdownStyle, setDropdownStyle] = useState<React.CSSProperties>({});
  // null  = nothing highlighted (click-open default)
  // -1    = "New Session" button highlighted
  // 0..n-1 = project item at that index highlighted (flat index across all groups)
  const [highlightedIndex, setHighlightedIndex] = useState<number | null>(null);
  const highlightedIndexRef = useRef<number | null>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLElement>(null);
  const activeItemRef = useRef<HTMLLIElement>(null);
  const [pendingDestroyId, setPendingDestroyId] = useState<string | null>(null);
  const [agent, setAgent] = useState<SessionAgent>('opencode');
  const [agentOpen, setAgentOpen] = useState(false);
  const agentRef = useRef<HTMLDivElement>(null);
  useDismiss(agentRef, agentOpen, () => setAgentOpen(false));
  const [actionError, setActionError] = useState<string | null>(null);
  const [destroyAllPending, setDestroyAllPending] = useState(false);
  const [contextMenu, setContextMenu] = useState<{ sessionId: string; x: number; y: number } | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [prMenu, setPrMenu] = useState<{ pr: SessionPr; x: number; y: number } | null>(null);
  const [linking, setLinking] = useState<{ sessionId: string; link: TrackPrLinkMode } | null>(null);

  const runSessionAction = useCallback(async (action: () => Promise<void>) => {
    setActionError(null);
    try {
      await action();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error));
    }
  }, []);

  const handleCreate = useCallback((workingDir: string, project?: string) =>
    runSessionAction(() => onCreate({ workingDir, project, agent })),
  [agent, onCreate, runSessionAction]);

  const revealPrViewer = useCallback(() => {
    const layout = useLayoutStore.getState();
    layout.showPanel('pr-viewer', 'tab-pull-request');
    layout.setActiveTab('tab-pull-request');
    suppressClicksFor(DOUBLE_CLICK_GUARD_MS);
  }, []);

  const {
    open: openPr, pending: pendingPrSwitch, confirm: confirmPrSwitch, cancel: cancelPrSwitch,
  } = useOpenPullRequest(revealPrViewer);

  const openPrMenu = useCallback((pr: SessionPr, x: number, y: number) => setPrMenu({ pr, x, y }), []);

  const startLinking = useCallback((sessionId: string) => {
    const session = sessions.find((s) => s.id === sessionId);
    if (!session) return;
    rootRef.current?.focus();
    void runSessionAction(async () => {
      const branches = await window.dad.sessionPrsBranches(sessionId);
      const hasWorkspace = workspaceGroups.some((g) => g.workspaces.some((w) => w.key === session.project));
      const linkedIds = new Set(
        (useSessionPrStore.getState().bySession[sessionId] ?? [])
          .filter((pr) => pr.status === 'linked')
          .map((pr) => pr.prId)
      );
      setLinking({ sessionId, link: { workspaceKey: hasWorkspace ? session.project : null, linkedIds, branches } });
    });
  }, [sessions, workspaceGroups, runSessionAction]);

  const handleLinkPick = useCallback((candidate: PrCandidate) => {
    if (!linking) return;
    setLinking(null);
    if (linking.link.linkedIds.has(candidate.id)) return;
    void runSessionAction(() => useSessionPrStore.getState().link(linking.sessionId, candidate));
  }, [linking, runSessionAction]);

  const closeLinking = useCallback(() => setLinking(null), []);

  usePanelFocus(rootRef);

  // Default working directory root from settings
  const [defaultWorkDir, setDefaultWorkDir] = useState('/home');
  useEffect(() => {
    const loadRoot = () => { void window.dad.getDefaultWorkingRoot().then(setDefaultWorkDir); };
    loadRoot();
    window.addEventListener('dad-settings-changed', loadRoot);
    return () => window.removeEventListener('dad-settings-changed', loadRoot);
  }, []);

  useImperativeHandle(ref, () => ({
    focus: () => {
      if (activeItemRef.current) activeItemRef.current.focus();
      else rootRef.current?.focus();
    },
  }), []);
  const [archivedExpanded, setArchivedExpanded] = useState(() => {
    try { return localStorage.getItem('dad-archived-expanded') === 'true'; } catch { return false; }
  });

  const pendingDestroySession = sessions.find((s) => s.id === pendingDestroyId) ?? null;

  const activeSessions = sessions.filter((s) => !s.archived);
  const archivedSessions = sessions.filter((s) => s.archived);

  // --- Session drag-to-reorder ---
  const reorder = useDragReorder({
    itemSelector: '.session-item[data-session-id]',
    idAttribute: 'data-session-id',
    endZoneSelector: '.session-list__items',
    onDrop: (id, target) => {
      const ids = moveBefore(activeSessions.map((s) => s.id), id, target);
      useSessionStore.getState().reorderSessions([...ids, ...archivedSessions.map((s) => s.id)]);
    },
  });
  const dragSessionId = reorder.dragId;
  const dropTargetId = reorder.dropTargetId;
  const dragPos = reorder.dragPos;

  const draggedSession = dragSessionId ? activeSessions.find((s) => s.id === dragSessionId) : null;

  // Flat list of all workspaces for keyboard navigation
  const allWorkspaces = workspaceGroups.flatMap((g) => g.workspaces);

  // Keep ref in sync with state so the keyboard handler can read it without
  // needing to be re-registered on every highlight change.
  useEffect(() => { highlightedIndexRef.current = highlightedIndex; }, [highlightedIndex]);

  // Expose keyboard-open function to App.tsx via ref
  openDropdownWithKeyboardRef.current = () => {
    if (dropdownOpen) return;
    setDropdownOpen(true);
    setHighlightedIndex(-1);
    // Position will be computed by the useEffect above
  };

  // Reset highlight whenever the dropdown closes
  useEffect(() => {
    if (!dropdownOpen) setHighlightedIndex(null);
  }, [dropdownOpen]);

  // Compute fixed position for the dropdown (escapes panel overflow:hidden)
  useEffect(() => {
    if (!dropdownOpen || !dropdownRef.current) return;
    const rect = dropdownRef.current.getBoundingClientRect();
    setDropdownStyle({
      top: rect.bottom,
      left: rect.left,
      width: 'max-content',
      minWidth: rect.width,
      maxWidth: window.innerWidth - rect.left - 8,
    });
  }, [dropdownOpen]);

  // Close dropdown when clicking outside
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, []);

  // Keyboard navigation — only active while the dropdown is open.
  // Registered with capture=true so it fires before App.tsx's bubble-phase
  // Tab handler, allowing stopImmediatePropagation to suppress session cycling.
  useEffect(() => {
    if (!dropdownOpen) return;

    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setDropdownOpen(false);
        return;
      }

      if (e.key === 'Tab') {
        e.preventDefault();
        e.stopImmediatePropagation();
        const n = allWorkspaces.length;
        if (e.shiftKey) {
          setHighlightedIndex((curr) => {
            if (curr === null) return n > 0 ? n - 1 : -1;
            if (curr === -1)   return n > 0 ? n - 1 : -1;
            return curr === 0 ? -1 : curr - 1;
          });
        } else {
          setHighlightedIndex((curr) => {
            if (curr === null) return n > 0 ? 0 : -1;
            if (curr === -1)   return n > 0 ? 0 : -1;
            return curr === n - 1 ? -1 : curr + 1;
          });
        }
        return;
      }

      if (e.key === 'Enter') {
        e.preventDefault();
        const curr = highlightedIndexRef.current;
        if (curr === null) return;
        if (curr === -1) {
          void handleCreate(defaultWorkDir);
        } else {
          const p = allWorkspaces[curr];
          if (p) void handleCreate(p.workingDir, p.key);
        }
        setDropdownOpen(false);
      }
    };

    document.addEventListener('keydown', handler, true);
    return () => document.removeEventListener('keydown', handler, true);
  }, [dropdownOpen, allWorkspaces, handleCreate, defaultWorkDir]);

  return (
    <aside className="session-list" ref={rootRef} tabIndex={-1}>
      <div className="session-list__new">
        <div className="session-list__agent" ref={agentRef}>
          <button
            className="btn session-list__agent-btn"
            title="Agent for new sessions. Each DAD session stays bound to its original conversation."
            aria-haspopup="listbox"
            aria-expanded={agentOpen}
            onClick={() => setAgentOpen((v) => !v)}
          >
            <span className="session-list__agent-label">
              {AGENT_OPTIONS.map((option) => (
                <span
                  key={option.value}
                  className={cn(
                    'session-list__agent-option',
                    option.value !== agent && 'session-list__agent-option--sizer',
                  )}
                  aria-hidden={option.value !== agent}
                >
                  {option.label}
                </span>
              ))}
            </span>
            <span>▾</span>
          </button>
          {agentOpen && (
            <Dropdown className="session-list__agent-menu">
              <DropdownSection label="AGENT HARNESS">
                {AGENT_OPTIONS.map((option) => (
                  <DropdownItem
                    key={option.value}
                    check={option.value === agent ? '✓' : ''}
                    onClick={() => {
                      setAgent(option.value);
                      setAgentOpen(false);
                    }}
                  >
                    {option.label}
                  </DropdownItem>
                ))}
              </DropdownSection>
            </Dropdown>
          )}
        </div>
        <div className="session-list__new-group" ref={dropdownRef}>
          <button
            className={cn(
              'btn btn--primary session-list__new-btn',
              highlightedIndex === -1 && 'session-list__new-btn--highlighted',
            )}
            onClick={() => { void handleCreate(defaultWorkDir); }}
            title={`New ${AGENT_OPTIONS.find((option) => option.value === agent)?.label} session in ${defaultWorkDir}`}
          >
            + NEW SESSION
          </button>
          <button
            className="btn btn--icon session-list__arrow"
            onClick={() => setDropdownOpen((v) => !v)}
            title="Open in project…"
          >
            ▾
          </button>

          {dropdownOpen && (
            <Dropdown className="dropdown--workspaces" anchorToParent={false} style={dropdownStyle}>
              <WorkspaceMenuItems
                groups={workspaceGroups}
                highlightedIndex={highlightedIndex}
                onPick={(p) => {
                  void handleCreate(p.workingDir, p.key);
                  setDropdownOpen(false);
                }}
              />
            </Dropdown>
          )}
        </div>
      </div>
      {actionError && <div className="session-list__error" role="alert">{actionError}</div>}

      <ul className="session-list__items">
        {activeSessions.map((session) => (
          <li
            key={session.id}
            data-session-id={session.id}
            ref={session.id === activeSessionId ? activeItemRef : undefined}
            tabIndex={0}
            className={[
              'session-item',
              session.id === activeSessionId ? 'session-item--active' : '',
              session.dead ? 'session-item--dead' : '',
              dragSessionId === session.id ? 'reorder-item--dragging' : '',
              dropTargetId === session.id ? 'reorder-item--drop-target' : '',
            ].join(' ')}
            onClick={() => { if (!reorder.isGesture()) onSelect(session.id); }}
            // React's onFocus is the bubbling focusin event, so focus landing on a
            // child (archive/revive button, rename input) would otherwise select the
            // session. Only a focus on the row itself — i.e. Tab navigation — selects.
            onFocus={(e) => {
              if (e.target !== e.currentTarget) return;
              if (!reorder.isGesture()) onSelect(session.id);
            }}
            onPointerDown={(e) => reorder.onPointerDown(session.id, e)}
            onDoubleClick={() => {
              if (!session.archived && !session.dead) {
                onDoubleClickSession(session.id);
              }
            }}
            onContextMenu={(e) => {
              if (session.archived || session.dead) return;
              e.preventDefault();
              setContextMenu({ sessionId: session.id, x: e.clientX, y: e.clientY });
            }}
          >
            <div className="session-item__body">
              <div className="session-item__top">
                <StateIndicator state={session.dead ? 'dead' : session.state} />
                {renamingId === session.id ? (
                  <input
                    className="session-item__rename-input"
                    value={renameValue}
                    autoFocus
                    spellCheck={false}
                    onFocus={(e) => e.target.select()}
                    onChange={(e) => setRenameValue(e.target.value)}
                    onBlur={() => {
                      const trimmed = renameValue.trim();
                      if (trimmed && trimmed !== session.name) onRename(session.id, trimmed);
                      setRenamingId(null);
                      // Re-focus the session list item
                      requestAnimationFrame(() => activeItemRef.current?.focus());
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        const trimmed = renameValue.trim();
                        if (trimmed && trimmed !== session.name) onRename(session.id, trimmed);
                        setRenamingId(null);
                        requestAnimationFrame(() => activeItemRef.current?.focus());
                      }
                      if (e.key === 'Escape') {
                        setRenamingId(null);
                        requestAnimationFrame(() => activeItemRef.current?.focus());
                      }
                      e.stopPropagation();
                    }}
                    onClick={(e) => e.stopPropagation()}
                  />
                ) : (
                  <span className="session-item__name">{session.name}</span>
                )}
              </div>
              <div className="session-item__meta">
                <span className="session-item__agent">{session.agent === 'opencode' ? 'OpenCode' : 'Copilot'}</span>
                {session.project && <span className="session-item__project">[ {session.project} ]</span>}
              </div>
            </div>
            <SessionPrTags sessionId={session.id} showSuggestions onOpen={openPr} onContextMenu={openPrMenu} />
            <div className="session-item__actions">
              {session.dead && (
                <button
                  className="btn btn--micro"
                  tabIndex={-1}
                  title="Revive session"
                  onClick={(e) => { e.stopPropagation(); void runSessionAction(() => onRevive(session.id)); }}
                >↺</button>
              )}
              <button
                className="btn btn--micro btn--danger"
                tabIndex={-1}
                title="Archive session"
                onClick={(e) => { e.stopPropagation(); void runSessionAction(() => onArchive(session.id)); }}
              >✕</button>
            </div>
          </li>
        ))}
        {dragSessionId && (
          <li className={cn('reorder-end', dropTargetId === DROP_END && 'reorder-end--active')} />
        )}
      </ul>

      {archivedSessions.length > 0 && (
        <div className="session-list__archived">
          <div className="session-list__archived-headerbar">
            <button
              className="session-list__archived-header"
              onClick={() => {
                setArchivedExpanded((v) => {
                  const next = !v;
                  try { localStorage.setItem('dad-archived-expanded', String(next)); } catch { /* ok */ }
                  return next;
                });
              }}
            >
              <span className="session-list__archived-arrow">
                {archivedExpanded ? '▾' : '▸'}
              </span>
              <span>ARCHIVED SESSIONS</span>
              <span className="session-list__archived-count">({archivedSessions.length})</span>
            </button>
            {archivedExpanded && archivedSessions.length > 1 && (
              <button
                className="btn btn--micro btn--danger session-list__destroy-all-btn"
                onClick={() => setDestroyAllPending(true)}
              >
                ✕ DESTROY ALL
              </button>
            )}
          </div>
          {archivedExpanded && (
            <ul className="session-list__archived-items">
              {archivedSessions.map((session) => (
                <li
                  key={session.id}
                  className="session-item session-item--archived"
                >
                  <div className="session-item__body">
                    <div className="session-item__top">
                      <StateIndicator state={session.warm ? 'warm' : 'cold'} />
                      <span className="session-item__name">{session.name}</span>
                    </div>
                    <div className="session-item__meta">
                      <span className="session-item__agent">{session.agent === 'opencode' ? 'OpenCode' : 'Copilot'}</span>
                      {session.project && <span className="session-item__project">[ {session.project} ]</span>}
                    </div>
                  </div>
                  <SessionPrTags
                    sessionId={session.id}
                    showSuggestions={false}
                    onOpen={openPr}
                    onContextMenu={openPrMenu}
                  />
                  <div className="session-item__actions session-item__actions--archived">
                    <button
                      className="btn btn--micro"
                      tabIndex={-1}
                      title="Restore session"
                      onClick={(e) => { e.stopPropagation(); void runSessionAction(() => onUnarchive(session.id)); }}
                    >↺</button>
                    <button
                      className="btn btn--micro btn--danger"
                      tabIndex={-1}
                      title="Destroy session"
                      onClick={(e) => { e.stopPropagation(); setPendingDestroyId(session.id); }}
                    >✕</button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {pendingDestroySession && (
        <ConfirmDialog
          message={`Destroy "${pendingDestroySession.name}"?`}
          detail="This will permanently kill the session and any running agent. This cannot be undone."
          confirmLabel="DESTROY"
          onConfirm={() => {
            void runSessionAction(() => onDestroy(pendingDestroySession.id));
            setPendingDestroyId(null);
          }}
          onCancel={() => setPendingDestroyId(null)}
        />
      )}

      {destroyAllPending && (
        <ConfirmDialog
          message={`Destroy all ${archivedSessions.length} archived sessions?`}
          detail="This will permanently kill all archived sessions and any running agents. This cannot be undone."
          confirmLabel="DESTROY ALL"
          onConfirm={() => {
            void runSessionAction(async () => {
              for (const s of archivedSessions) await onDestroy(s.id);
            });
            setDestroyAllPending(false);
          }}
          onCancel={() => setDestroyAllPending(false)}
        />
      )}

      {contextMenu && (
        <SessionContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          onSpawnPanel={(type) => onContextMenuSpawn(type, contextMenu.sessionId)}
          onRename={() => {
            const session = sessions.find((s) => s.id === contextMenu.sessionId);
            if (session) {
              setRenameValue(session.name);
              setRenamingId(session.id);
            }
          }}
          onLinkPullRequest={() => startLinking(contextMenu.sessionId)}
          onClose={() => setContextMenu(null)}
        />
      )}

      {prMenu && (
        <PrContextMenu
          x={prMenu.x}
          y={prMenu.y}
          url={prMenu.pr.url}
          extraItems={prMenu.pr.status === 'linked'
            ? [{ label: 'Unlink', onClick: () => void useSessionPrStore.getState().dismiss(prMenu.pr.sessionId, prMenu.pr.prId) }]
            : []}
          onClose={() => setPrMenu(null)}
        />
      )}

      {pendingPrSwitch && (
        <PrSwitchConfirm number={pendingPrSwitch.number} onConfirm={confirmPrSwitch} onCancel={cancelPrSwitch} />
      )}

      {linking && <TrackPrDialog link={linking.link} onClose={closeLinking} onPick={handleLinkPick} />}

      {draggedSession && dragPos && (
        <div
          className="drag-ghost"
          style={{ left: dragPos.x + 12, top: dragPos.y - 14 }}
        >
          <StateIndicator state={draggedSession.dead ? 'dead' : draggedSession.state} />
          <span className="session-drag-ghost__name">{draggedSession.name}</span>
          {draggedSession.project && (
            <span className="session-drag-ghost__project">[ {draggedSession.project} ]</span>
          )}
        </div>
      )}
    </aside>
  );
});
