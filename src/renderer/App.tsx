import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { CreateSessionOptions } from '../main/types';
import { Globe } from 'lucide-react';
import { PanelInstance, PanelType, PANEL_LABELS, TOOL_TABS, ToolTabId } from './dashboard/layout';
import SessionList, { SessionListHandle } from './components/SessionList';
import TerminalPanelInstance from './components/TerminalPanelInstance';
import ShellPanelInstance from './components/ShellPanelInstance';
import JiraPanelInstance from './components/JiraPanelInstance';
import NotesPanelInstance from './components/NotesPanelInstance';
import ApiPickerPanelInstance from './components/ApiPickerPanelInstance';
import RestCrafterPanelInstance from './components/RestCrafterPanelInstance';
import RestResponsePanelInstance from './components/RestResponsePanelInstance';
import PullRequestListPanelInstance from './components/PullRequestListPanelInstance';
import PrViewerPanelInstance from './components/PrViewerPanelInstance';
import PrViewerPanelTitle from './components/PrViewerPanelTitle';
import { JiraPaneHandle } from './components/JiraPane';
import Workspace from './components/Workspace';
import PanelMenu from './components/PanelMenu';
import ToolTabBar from './components/ToolTabBar';
import SplashScreen from './components/SplashScreen';
import TodoLayer from './components/TodoLayer';
import PrSessionDialog from './components/PrSessionDialog';
import ConfirmDialog from './components/ConfirmDialog';
import { registerAgentHandoffListeners, useAgentHandoffStore } from './stores/agentHandoffStore';
import JiraSettingsDialog from './components/JiraSettingsDialog';
import NotesSettingsDialog from './components/NotesSettingsDialog';
import ManageWorkspacesDialog from './components/ManageWorkspacesDialog';
import WorkspaceDiscoveryDialog from './components/WorkspaceDiscoveryDialog';
import TitleBar from './components/TitleBar';
import TooltipLayer from './components/TooltipLayer';
import { useZoomKeyboard } from './components/ZoomControl';
import { initCrtEffects } from './components/crtEffects';
import { useJiraStore, initJiraStore } from './stores/jiraStore';
import { useLayoutStore } from './stores/layoutStore';
import { useWorkspaceStore } from './stores/workspaceStore';
import { STALE_MS, useGitHubStore } from './stores/githubStore';
import { registerSessionPrListeners, useSessionPrStore } from './stores/sessionPrStore';
import { useTabPolling } from './hooks/useTabPolling';
import {
  initSessionStore,
  registerSessionListeners,
  useSessionStore,
} from './stores/sessionStore';
import './styles/app.css';
import { DiscoveredWorkspace } from '../main/types';

declare global {
  interface Window {
    dad: import('../main/types').IpcApi;
  }
}

export default function App(): React.ReactElement {
  const sessions = useSessionStore((s) => s.sessions);
  const activeSessionId = useSessionStore((s) => s.activeSessionId);
  const setActiveSessionId = useSessionStore((s) => s.setActiveSessionId);
  const workspaceGroups = useWorkspaceStore((s) => s.groups);
  const activeTab = useLayoutStore((s) => s.activeTab);
  const handoffPicker = useAgentHandoffStore((state) => state.picker);
  const handoffOpen = useAgentHandoffStore((state) => state.pendingOpen);
  const handoffError = useAgentHandoffStore((state) => state.openError);
  const handoffSession = sessions.find((session) => session.id === handoffOpen?.sessionId);
  // A tab mounts the first time it is activated and is never unmounted after,
  // so its panels keep their PTYs and xterm buffers across tab switches. Only
  // ever added to — removing an entry would tear the tab's panels down.
  const [mountedTabs, setMountedTabs] = useState<Set<ToolTabId>>(() => new Set([activeTab]));
  useEffect(() => {
    setMountedTabs((prev) => (prev.has(activeTab) ? prev : new Set(prev).add(activeTab)));
  }, [activeTab]);

  // Keep the PULL! tab current while the user is on it. Driven from here
  // rather than from either PR panel, so it is unaffected by which panels that
  // tab happens to have open.
  const pollTick = useGitHubStore((s) => s.pollTick);
  const maybePollTick = useGitHubStore((s) => s.maybePollTick);
  useTabPolling('tab-pull-request', STALE_MS, (reason) => {
    if (reason === 'activate') maybePollTick();
    else pollTick();
  });

  const sessionPrPollTick = useSessionPrStore((s) => s.pollTick);
  const sessionPrMaybePollTick = useSessionPrStore((s) => s.maybePollTick);
  useTabPolling('agent-smith', STALE_MS, (reason) => {
    if (reason === 'activate') sessionPrMaybePollTick();
    else sessionPrPollTick();
  });

  // Requirement 6.5: re-acquire a token on startup. Fired async and never
  // awaited, so an unreachable security host cannot stall the first paint.
  useEffect(() => {
    void window.dad.authStartup().catch(() => { /* indicator shows the state */ });
  }, []);

  // Retry when the user opens the Rest Room, in case DAD started before the VPN
  // came up. Only a network failure is retryable: rejected credentials must not
  // be retried automatically, and a wrong-client 403 can never be fixed by one.
  useEffect(() => {
    if (activeTab !== 'rest-room') return;
    void window.dad.authStatus().then((status) => {
      if (status.state === 'unavailable' && status.reason === 'network') {
        return window.dad.authRetry();
      }
      return status;
    }).catch(() => { /* indicator shows the state */ });
  }, [activeTab]);
  const [workspacesDialogOpen, setWorkspacesDialogOpen] = useState(false);
  const [jiraDialogOpen, setJiraDialogOpen] = useState(false);
  const [notesDialogOpen, setNotesDialogOpen] = useState(false);
  const [splashDone, setSplashDone] = useState(false);
  const [discoveryEntries, setDiscoveryEntries] = useState<DiscoveredWorkspace[] | null>(null);
  // True only for the first-launch instance, so we know whether the main-process
  // cache still needs clearing.
  const [discoveryIsPending, setDiscoveryIsPending] = useState(false);

  // Global zoom keyboard shortcuts (always active)
  useZoomKeyboard();

  // Apply CRT effect classes to .app-shell after it's rendered
  useEffect(() => { initCrtEffects(); }, []);

  const openDropdownWithKeyboardRef = useRef<() => void>(() => {});
  const sessionListRef = useRef<SessionListHandle>(null);
  const jiraRefs = useRef<Map<string, JiraPaneHandle>>(new Map());

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'n' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        openDropdownWithKeyboardRef.current();
      }
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, []);

  useEffect(() => registerSessionPrListeners(), []);
  useEffect(() => registerAgentHandoffListeners(), []);

  useEffect(() => {
    let cancelled = false;
    let cleanup = () => {};

    void (async () => {
      await initSessionStore();
      if (cancelled) return;
      initJiraStore(useSessionStore.getState().sessions, (sessionId) => {
        // Jira lives in Agent Smith only — look it up there explicitly rather
        // than in whichever tab happens to be active.
        const instances = useLayoutStore.getState().tabs['agent-smith'].instances;
        const defaultJira = instances.find(
          (p: PanelInstance) => p.type === 'jira' && p.mode === 'default'
        );
        return defaultJira?.id;
      });
      cleanup = registerSessionListeners();
      void useWorkspaceStore.getState().loadGroups();
    })();

    return () => {
      cancelled = true;
      cleanup();
    };
  }, []);

  // First-launch workspace discovery — the scan ran in the main process during
  // startup; show it once the splash is out of the way.
  useEffect(() => {
    if (!splashDone) return;
    let cancelled = false;
    void (async () => {
      try {
        const entries = await window.dad.getPendingDiscovery();
        if (cancelled) return;
        if (entries.length > 0) {
          setDiscoveryEntries(entries);
          setDiscoveryIsPending(true);
        } else {
          void window.dad.clearPendingDiscovery();
        }
      } catch {
        // Discovery is best-effort — never block startup on it.
      }
    })();
    return () => { cancelled = true; };
  }, [splashDone]);

  const closeDiscovery = useCallback(() => {
    if (discoveryIsPending) {
      void window.dad.clearPendingDiscovery();
      setDiscoveryIsPending(false);
    }
    setDiscoveryEntries(null);
  }, [discoveryIsPending]);

  const handleOpenDiscovery = useCallback((entries: DiscoveredWorkspace[]) => {
    setDiscoveryEntries(entries);
  }, []);

  // When activeSessionId changes, switch default panels
  const prevActiveRef = useRef<string | null>(null);
  useEffect(() => {
    if (activeSessionId !== prevActiveRef.current) {
      if (activeSessionId) {
        useLayoutStore.getState().switchDefaultPanels(activeSessionId);
      } else {
        // No active session — clear all default panels' currentSessionId
        useLayoutStore.getState().switchDefaultPanels('');
      }
    }
    prevActiveRef.current = activeSessionId;
  }, [activeSessionId]);

  const handleCreateSession = useCallback(
    async (options: CreateSessionOptions) => {
      await useSessionStore.getState().createSession(options);
    },
    []
  );

  const handleDestroySession = useCallback(async (id: string) => {
    await window.dad.destroySession(id);
    useLayoutStore.getState().destroyLinkedPanels(id);
    useSessionStore.getState().removeSession(id);
    useJiraStore.getState().cleanupSession(id);
    useSessionPrStore.getState().cleanupSession(id);
    useAgentHandoffStore.getState().cleanupSession(id);
  }, []);

  const handleArchiveSession = useCallback(async (id: string) => {
    await window.dad.archiveSession(id);
    useLayoutStore.getState().destroyLinkedPanels(id);
  }, []);

  const handleUnarchiveSession = useCallback(async (id: string) => {
    await useSessionStore.getState().unarchiveSession(id);
  }, []);

  const handleReviveSession = useCallback(async (id: string) => {
    await useSessionStore.getState().reviveSession(id);
  }, []);

  const handleRenameSession = useCallback(async (id: string, name: string) => {
    await window.dad.renameSession(id, name);
    useSessionStore.getState().updateSession(id, { name });
  }, []);

  const handleRemoveWorkspace = useCallback((key: string) => {
    return useWorkspaceStore.getState().removeWorkspace(key);
  }, []);

  // The main process cascades the rename into `sessions.project` but emits no
  // event for it, so the session store is patched here — same shape as
  // handleRenameSession.
  const handleRenameWorkspace = useCallback(async (oldKey: string, newKey: string) => {
    const result = await useWorkspaceStore.getState().renameWorkspace(oldKey, newKey);
    if (result.renamed) {
      const store = useSessionStore.getState();
      store.sessions
        .filter((s) => s.project === oldKey)
        .forEach((s) => store.updateSession(s.id, { project: newKey }));
    }
    return result;
  }, []);

  const handleAddGroup = useCallback((name: string) => {
    return useWorkspaceStore.getState().addGroup(name);
  }, []);

  const handleRemoveGroup = useCallback((name: string) => {
    return useWorkspaceStore.getState().removeGroup(name);
  }, []);

  const handleMoveWorkspace = useCallback((key: string, toGroup: string, toIndex: number) => {
    return useWorkspaceStore.getState().moveWorkspace(key, toGroup, toIndex);
  }, []);

  const handleReorderGroup = useCallback((name: string, toIndex: number) => {
    return useWorkspaceStore.getState().reorderGroup(name, toIndex);
  }, []);

  // --- Spawn panels from context menu / double-click ---

  const handleSpawnPanel = useCallback((type: PanelType, sessionId: string): string | null => {
    const store = useLayoutStore.getState();
    return store.spawnPanel(type, sessionId);
  }, []);

  const focusPanelById = useCallback((panelId: string) => {
    useLayoutStore.getState().bringToFront(panelId);
    requestAnimationFrame(() => {
      // Scope to the active tab: hidden tabs stay in the DOM.
      const el = document.querySelector(
        `.workspace--active [data-panel-id="${panelId}"]`
      ) as HTMLElement | null;
      el?.focus();
    });
  }, []);

  /**
   * Closing a notes view only marks the note closed in the DB when it is the
   * last view of that note — other tabs may still be showing it.
   */
  const handleCloseInstance = useCallback((instance: PanelInstance) => {
    const store = useLayoutStore.getState();
    if (instance.type === 'notes' && instance.isGlobal) {
      const contentId = instance.contentId ?? instance.id;
      if (store.findInstancesByContentId(contentId).length <= 1) {
        void window.dad.notesClosePanel(contentId);
      }
    }
    store.destroyPanel(instance.id);
  }, []);

  const handleDoubleClickSession = useCallback((sessionId: string) => {
    const types: PanelType[] = ['terminal', 'shell', 'jira', 'notes'];
    for (const type of types) {
      handleSpawnPanel(type, sessionId);
    }
    // Activate the session (switches default panels) — focus stays on Sessions panel
    useSessionStore.getState().setActiveSessionId(sessionId);
  }, [handleSpawnPanel]);

  const handleContextMenuSpawn = useCallback((type: PanelType, sessionId: string) => {
    const store = useLayoutStore.getState();
    const spawned = handleSpawnPanel(type, sessionId);
    if (spawned) {
      // New panel created — focus it
      focusPanelById(spawned);
    } else {
      // Panel already existed — focus the existing one
      const existing = store.findLinkedPanel(type, sessionId);
      if (existing) {
        focusPanelById(existing.id);
      }
    }
    // Activate the session after spawning (per A4)
    useSessionStore.getState().setActiveSessionId(sessionId);
  }, [handleSpawnPanel, focusPanelById]);

  // --- Render body / title / focusEntry for each panel instance ---

  const renderBody = useCallback((instance: PanelInstance, isFocused: boolean): React.ReactNode => {
    switch (instance.type) {
      case 'sessions':
        return (
          <SessionList
            ref={sessionListRef}
            sessions={sessions}
            activeSessionId={activeSessionId}
            workspaceGroups={workspaceGroups}
            onSelect={setActiveSessionId}
            onCreate={handleCreateSession}
            onArchive={handleArchiveSession}
            onUnarchive={handleUnarchiveSession}
            onDestroy={handleDestroySession}
            onRevive={handleReviveSession}
            onDoubleClickSession={handleDoubleClickSession}
            onContextMenuSpawn={handleContextMenuSpawn}
            onRename={handleRenameSession}
            openDropdownWithKeyboardRef={openDropdownWithKeyboardRef}
          />
        );
      case 'terminal':
        return (
          <TerminalPanelInstance
            instance={instance}
            openDropdownWithKeyboardRef={openDropdownWithKeyboardRef}
          />
        );
      case 'shell':
        return (
          <ShellPanelInstance
            instance={instance}
            openDropdownWithKeyboardRef={openDropdownWithKeyboardRef}
          />
        );
      case 'jira':
        return (
          <JiraPanelInstance
            instance={instance}
            jiraRefs={jiraRefs}
          />
        );
      case 'notes':
        return <NotesPanelInstance instance={instance} isFocused={isFocused} />;
      case 'api-picker':
        return <ApiPickerPanelInstance instance={instance} />;
      case 'rest-crafter':
        return <RestCrafterPanelInstance instance={instance} />;
      case 'rest-response':
        return <RestResponsePanelInstance instance={instance} />;
      case 'pull-requests':
        return <PullRequestListPanelInstance instance={instance} />;
      case 'pr-viewer':
        return <PrViewerPanelInstance instance={instance} />;
      default:
        return null;
    }
  }, [
    sessions, activeSessionId, workspaceGroups, setActiveSessionId,
    handleCreateSession, handleArchiveSession, handleUnarchiveSession,
    handleDestroySession, handleReviveSession, handleRenameSession,
    handleDoubleClickSession,
    handleContextMenuSpawn,
  ]);

  const renderTitle = useCallback((instance: PanelInstance): React.ReactNode => {
    if (instance.type === 'sessions') return PANEL_LABELS[instance.type];

    // Global notes panels show globe icon instead of session name
    if (instance.isGlobal) {
      return (
        <>
          <Globe size={12} style={{ marginRight: 4, opacity: 0.7 }} />
          <span className="workspace-panel__title-main">{PANEL_LABELS[instance.type]}</span>
        </>
      );
    }

    // Carries the open pull request in the panel chrome, so the pane needs no
    // header of its own.
    if (instance.type === 'pr-viewer') return <PrViewerPanelTitle />;

    return (
      <>
        <span className="workspace-panel__title-main">{PANEL_LABELS[instance.type]}</span>
      </>
    );
  }, []);

  const focusEntry = useCallback((instance: PanelInstance): (() => void) | undefined => {
    if (instance.type === 'sessions') {
      return () => sessionListRef.current?.focus();
    }
    // Terminal, shell, jira — xterm/jira pane handles focus internally
    return undefined;
  }, []);

  return (
    <div className="app-shell">
      {!splashDone && <SplashScreen onComplete={() => setSplashDone(true)} />}
      <div className="crt-glow" aria-hidden="true" />
      <TitleBar />
      <ToolTabBar
        onOpenWorkspaces={() => setWorkspacesDialogOpen(true)}
        onOpenJira={() => setJiraDialogOpen(true)}
        onOpenNotes={() => setNotesDialogOpen(true)}
      />
      <div className="app-panel-bar">
        <PanelMenu />
      </div>
      <div className="app-body">
        {TOOL_TABS.filter((tab) => mountedTabs.has(tab.id)).map((tab) => (
          <Workspace
            key={tab.id}
            tabId={tab.id}
            isActiveTab={tab.id === activeTab}
            renderBody={renderBody}
            renderTitle={renderTitle}
            focusEntry={focusEntry}
            onCloseInstance={handleCloseInstance}
          />
        ))}
        <TodoLayer />
      </div>
      {jiraDialogOpen && <JiraSettingsDialog onClose={() => setJiraDialogOpen(false)} />}
      {handoffPicker && <PrSessionDialog key={handoffPicker.id} />}
      {handoffOpen && handoffSession && <ConfirmDialog
        message={`${handoffSession.archived ? 'Restore' : 'Revive'} "${handoffSession.name}"?`}
        detail="Open the original agent conversation. Any PR reference remains unsent."
        confirmLabel={handoffSession.archived ? 'RESTORE & OPEN' : 'REVIVE & OPEN'}
        onConfirm={() => void useAgentHandoffStore.getState().confirmOpen()}
        onCancel={() => useAgentHandoffStore.getState().cancelOpen()} />}
      {handoffError && <ConfirmDialog message="Could not open the agent session" detail={handoffError}
        confirmLabel="DISMISS" onConfirm={() => useAgentHandoffStore.getState().clearOpenError()}
        onCancel={() => useAgentHandoffStore.getState().clearOpenError()} />}
      {notesDialogOpen && <NotesSettingsDialog onClose={() => setNotesDialogOpen(false)} />}
      {workspacesDialogOpen && (
        <ManageWorkspacesDialog
          workspaceGroups={workspaceGroups}
          sessions={sessions}
          onRemove={handleRemoveWorkspace}
          onRename={handleRenameWorkspace}
          onAddGroup={handleAddGroup}
          onRemoveGroup={handleRemoveGroup}
          onMove={handleMoveWorkspace}
          onReorderGroup={handleReorderGroup}
          onOpenDiscovery={handleOpenDiscovery}
          suspended={discoveryEntries !== null}
          onClose={() => setWorkspacesDialogOpen(false)}
        />
      )}
      {/* Rendered last so it stacks above every other dialogue */}
      {discoveryEntries && (
        <WorkspaceDiscoveryDialog
          entries={discoveryEntries}
          existingKeys={workspaceGroups.flatMap((g) => g.workspaces.map((w) => w.key))}
          onSaved={closeDiscovery}
          onClose={closeDiscovery}
        />
      )}
      <TooltipLayer />
    </div>
  );
}
