import { contextBridge, ipcRenderer, webFrame } from 'electron';
import { IpcApi, Session, SessionState, SessionStartupPhase, WorkspaceEntry, JiraIssue, AuthStatusInfo, CreateSessionOptions, SessionPr } from '../main/types';
import { getXtermThemeById } from '../renderer/xterm-theme';

const api: IpcApi = {
  getSessions: () => ipcRenderer.invoke('sessions:get'),
  createSession: (opts: CreateSessionOptions) => ipcRenderer.invoke('sessions:create', opts),
  destroySession: (id) => ipcRenderer.invoke('sessions:destroy', id),
  archiveSession: (id) => ipcRenderer.invoke('sessions:archive', id),
  unarchiveSession: (id, cols, rows) => ipcRenderer.invoke('sessions:unarchive', id, cols, rows),
  renameSession: (id, name) => ipcRenderer.invoke('sessions:rename', id, name),
  reorderSessions: (orderedIds) => ipcRenderer.invoke('sessions:reorder', orderedIds),
  reviveSession: (id, cols, rows) => ipcRenderer.invoke('sessions:revive', id, cols, rows),
  resumeSession: (id) => ipcRenderer.invoke('sessions:resume', id),

  ptyWrite: (sessionId, data) => ipcRenderer.send('pty:write', sessionId, data),
  ptyResize: (sessionId, cols, rows) => ipcRenderer.invoke('pty:resize', sessionId, cols, rows),

  getWorkspaces: () => ipcRenderer.invoke('workspaces:get'),
  getWorkspaceGroups: () => ipcRenderer.invoke('workspaces:getGroups'),
  addWorkspace: (opts) => ipcRenderer.invoke('workspaces:add', opts),
  removeWorkspace: (key) => ipcRenderer.invoke('workspaces:remove', key),
  renameWorkspace: (oldKey, newKey) => ipcRenderer.invoke('workspaces:rename', oldKey, newKey),
  addGroup: (name) => ipcRenderer.invoke('workspaces:addGroup', name),
  removeGroup: (name) => ipcRenderer.invoke('workspaces:removeGroup', name),
  moveWorkspace: (key, toGroup, toIndex) => ipcRenderer.invoke('workspaces:move', key, toGroup, toIndex),
  reorderGroup: (name, toIndex) => ipcRenderer.invoke('workspaces:reorderGroup', name, toIndex),

  // Workspace discovery
  getPendingDiscovery: () => ipcRenderer.invoke('workspaces:pendingDiscovery'),
  clearPendingDiscovery: () => ipcRenderer.invoke('workspaces:clearPendingDiscovery'),
  discoverWorkspaces: () => ipcRenderer.invoke('workspaces:discover'),
  saveDiscoveredWorkspaces: (entries, group) => ipcRenderer.invoke('workspaces:saveDiscovered', entries, group),

  // Settings
  getDefaultWorkingRoot: () => ipcRenderer.invoke('settings:getDefaultRoot'),
  setDefaultWorkingRoot: (root) => ipcRenderer.invoke('settings:setDefaultRoot', root),
  getJiraVaultPath: () => ipcRenderer.invoke('settings:getJiraVaultPath'),
  setJiraVaultPath: (vaultPath) => ipcRenderer.invoke('settings:setJiraVaultPath', vaultPath),
  getNotesRootPath: () => ipcRenderer.invoke('settings:getNotesRoot'),
  setNotesRootPath: (rootPath) => ipcRenderer.invoke('settings:setNotesRoot', rootPath),
  migrateJiraVault: (newPath) => ipcRenderer.invoke('jira:migrateVault', newPath),
  migrateNotesRoot: (newPath) => ipcRenderer.invoke('notes:migrateRoot', newPath),
  isPathNonEmpty: (dirPath) => ipcRenderer.invoke('settings:isPathNonEmpty', dirPath),
  isFirstLaunch: () => ipcRenderer.invoke('settings:isFirstLaunch'),
  markFirstLaunchComplete: () => ipcRenderer.invoke('settings:markFirstLaunchComplete'),

  // Jira
  fetchJiraIssue: (key) => ipcRenderer.invoke('jira:fetchIssue', key),
  fetchAndPopulateVault: (key, force) => ipcRenderer.invoke('jira:fetchAndPopulateVault', key, force),
  writeToVault: (issue) => ipcRenderer.invoke('jira:writeToVault', issue),
  readJiraIssue: (key) => ipcRenderer.invoke('jira:readIssue', key),
  getOrFetchJiraIssue: (key) => ipcRenderer.invoke('jira:getOrFetch', key),
  saveJiraIssue: (sessionId, issue) => ipcRenderer.invoke('jira:saveIssue', sessionId, issue),
  clearJiraIssue: (sessionId) => ipcRenderer.invoke('jira:clearIssue', sessionId),

  // PTY attach/detach (panel-instance-aware)
  ptyAttach: (sessionId, panelInstanceId, cols, rows) =>
    ipcRenderer.invoke('pty:attach', sessionId, panelInstanceId, cols, rows),
  ptyDetach: (panelInstanceId) => ipcRenderer.invoke('pty:detach', panelInstanceId),
  ptyPreparePrPaste: (request) => ipcRenderer.invoke('pty:preparePrPaste', request),
  ptyPastePrReference: (request, token) => ipcRenderer.invoke('pty:pastePrReference', request, token),
  ptyWritePanel: (panelInstanceId, data) => ipcRenderer.send('pty:writePanel', panelInstanceId, data),
  ptyResizePanel: (panelInstanceId, cols, rows) =>
    ipcRenderer.invoke('pty:resizePanel', panelInstanceId, cols, rows),

  // Shell tmux (panel-instance-aware)
  shellAttach: (sessionId, panelInstanceId, workingDir, cols, rows) =>
    ipcRenderer.invoke('shell:attach', sessionId, panelInstanceId, workingDir, cols, rows),
  shellDetach: (panelInstanceId) => ipcRenderer.invoke('shell:detach', panelInstanceId),
  shellWritePanel: (panelInstanceId, data) => ipcRenderer.send('shell:writePanel', panelInstanceId, data),
  shellResizePanel: (panelInstanceId, cols, rows) =>
    ipcRenderer.invoke('shell:resizePanel', panelInstanceId, cols, rows),
  shellDestroyTmux: (sessionId) => ipcRenderer.invoke('shell:destroyTmux', sessionId),

  // Window controls
  windowMinimize: () => ipcRenderer.invoke('window:minimize'),
  windowMaximize: () => ipcRenderer.invoke('window:maximize'),
  windowClose: () => ipcRenderer.invoke('window:close'),
  setTerminalColors: (colors) => ipcRenderer.send('terminal:setColors', colors),
  onWindowMaximized: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, maximized: boolean) =>
      callback(maximized);
    ipcRenderer.on('window:maximized', listener);
    return () => ipcRenderer.removeListener('window:maximized', listener);
  },

  // Clipboard (synchronous IPC — clipboard module is only available in main process)
  clipboardWrite: (text) => ipcRenderer.sendSync('clipboard:write', text),
  clipboardRead: () => ipcRenderer.sendSync('clipboard:read'),
  clipboardReadHtml: () => ipcRenderer.invoke('clipboard:readHtml'),

  // Zoom (uses webFrame — no IPC round-trip needed)
  setZoom: (factor) => webFrame.setZoomFactor(factor),
  getZoom: () => webFrame.getZoomFactor(),

  onPtyData: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, panelInstanceId: string, sessionId: string, data: string) =>
      callback(panelInstanceId, sessionId, data);
    ipcRenderer.on('pty:data', listener);
    return () => ipcRenderer.removeListener('pty:data', listener);
  },

  onShellData: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, panelInstanceId: string, data: string) =>
      callback(panelInstanceId, data);
    ipcRenderer.on('shell:data', listener);
    return () => ipcRenderer.removeListener('shell:data', listener);
  },

  onShellExit: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, panelInstanceId: string) =>
      callback(panelInstanceId);
    ipcRenderer.on('shell:exit', listener);
    return () => ipcRenderer.removeListener('shell:exit', listener);
  },

  onSessionStateChange: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, sessionId: string, state: SessionState) =>
      callback(sessionId, state);
    ipcRenderer.on('session:stateChange', listener);
    return () => ipcRenderer.removeListener('session:stateChange', listener);
  },

  onSessionDied: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, sessionId: string) =>
      callback(sessionId);
    ipcRenderer.on('session:died', listener);
    return () => ipcRenderer.removeListener('session:died', listener);
  },

  onSessionStartupPhase: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, sessionId: string, phase: SessionStartupPhase | null) =>
      callback(sessionId, phase);
    ipcRenderer.on('session:startupPhase', listener);
    return () => ipcRenderer.removeListener('session:startupPhase', listener);
  },

  onSessionArchived: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, sessionId: string) =>
      callback(sessionId);
    ipcRenderer.on('session:archived', listener);
    return () => ipcRenderer.removeListener('session:archived', listener);
  },

  onSessionsWarmthChanged: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, warmIds: string[]) =>
      callback(warmIds);
    ipcRenderer.on('sessions:warmthChanged', listener);
    return () => ipcRenderer.removeListener('sessions:warmthChanged', listener);
  },

  // Notes
  notesCreatePanel: (scope, panelId) => ipcRenderer.invoke('notes:createPanel', scope, panelId),
  notesClosePanel: (panelId) => ipcRenderer.invoke('notes:closePanel', panelId),
  notesDestroyPanel: (panelId) => ipcRenderer.invoke('notes:destroyPanel', panelId),
  notesRestorePanel: (panelId) => ipcRenderer.invoke('notes:restorePanel', panelId),
  notesGetClosedPanels: () => ipcRenderer.invoke('notes:getClosedPanels'),
  notesGetAllGlobalPanels: () => ipcRenderer.invoke('notes:getAllGlobalPanels'),
  notesRenamePanel: (panelId: string, name: string) => ipcRenderer.invoke('notes:renamePanel', panelId, name),
  notesCreateTab: (scope) => ipcRenderer.invoke('notes:createTab', scope),
  notesCloseTab: (tabId) => ipcRenderer.invoke('notes:closeTab', tabId),
  notesRestoreTab: (tabId) => ipcRenderer.invoke('notes:restoreTab', tabId),
  notesDeleteTab: (tabId) => ipcRenderer.invoke('notes:deleteTab', tabId),
  notesGetClosedTabs: (scope) => ipcRenderer.invoke('notes:getClosedTabs', scope),
  notesRenameTab: (tabId, name) => ipcRenderer.invoke('notes:renameTab', tabId, name),
  notesSaveContent: (tabId, content) => ipcRenderer.invoke('notes:saveContent', tabId, content),
  notesLoadContent: (tabId) => ipcRenderer.invoke('notes:loadContent', tabId),
  notesGetTabs: (scope) => ipcRenderer.invoke('notes:getTabs', scope),
  notesExportTab: (tabId) => ipcRenderer.invoke('notes:exportTab', tabId),
  notesCopyRef: (tabId) => ipcRenderer.invoke('notes:copyRef', tabId),
  todosList: () => ipcRenderer.invoke('todos:list'),
  todosCreate: () => ipcRenderer.invoke('todos:create'),
  todosUpdate: (id, patch) => ipcRenderer.invoke('todos:update', id, patch),
  todosReorder: (orderedIds) => ipcRenderer.invoke('todos:reorder', orderedIds),
  todosResolve: (id, resolution) => ipcRenderer.invoke('todos:resolve', id, resolution),
  todosRemove: (id) => ipcRenderer.invoke('todos:remove', id),

  // Credentials
  getCredentialStatus: () => ipcRenderer.invoke('credentials:status'),
  saveCredentials: (updates) => ipcRenderer.invoke('credentials:save', updates),
  clearCredential: (key) => ipcRenderer.invoke('credentials:clear', key),

  // Nykredit authentication (R2)
  authStatus: () => ipcRenderer.invoke('auth:status'),
  authLogin: (username, password) => ipcRenderer.invoke('auth:login', username, password),
  authRetry: () => ipcRenderer.invoke('auth:retry'),
  authStartup: () => ipcRenderer.invoke('auth:startup'),
  authLogout: () => ipcRenderer.invoke('auth:logout'),
  onAuthStateChanged: (cb) => {
    const handler = (_event: Electron.IpcRendererEvent, status: AuthStatusInfo) => cb(status);
    ipcRenderer.on('auth:state-changed', handler);
    return () => { ipcRenderer.removeListener('auth:state-changed', handler); };
  },

  // API-docs (R2)
  apidocsServices: () => ipcRenderer.invoke('apidocs:services'),
  apidocsVersions: (service) => ipcRenderer.invoke('apidocs:versions', service),
  apidocsOperations: (service, type, version) =>
    ipcRenderer.invoke('apidocs:operations', service, type, version),
  apidocsSelection: (service, type, version, method, path, acceptVersion) =>
    ipcRenderer.invoke('apidocs:selection', service, type, version, method, path, acceptVersion),
  apidocsDefinitions: (service, type, version) =>
    ipcRenderer.invoke('apidocs:definitions', service, type, version),
  apidocsRefresh: () => ipcRenderer.invoke('apidocs:refresh'),

  // REST Crafter (R3)
  restEnvironments: () => ipcRenderer.invoke('rest:environments'),
  restToken: (environmentKey) => ipcRenderer.invoke('rest:token', environmentKey),
  restSend: (request) => ipcRenderer.invoke('rest:send', request),

  // Pull Requests (GIT1)
  githubListPullRequests: (otherIds) => ipcRenderer.invoke('github:listPullRequests', otherIds),
  githubListRepoPullRequests: (repo, which) => ipcRenderer.invoke('github:listRepoPullRequests', repo, which),
  githubGetPullRequest: (ref) => ipcRenderer.invoke('github:getPullRequest', ref),
  githubGetDiff: (ref, diffRef, changedFiles) =>
    ipcRenderer.invoke('github:getDiff', ref, diffRef, changedFiles),
  githubSubmitReview: (pullRequestId, reviewId, event, body) =>
    ipcRenderer.invoke('github:submitReview', pullRequestId, reviewId, event, body),
  githubDiscardReview: (reviewId) => ipcRenderer.invoke('github:discardReview', reviewId),
  githubAddReviewComment: (pullRequestId, reviewId, anchor, body) =>
    ipcRenderer.invoke('github:addReviewComment', pullRequestId, reviewId, anchor, body),
  githubReplyThread: (threadId, reviewId, body) =>
    ipcRenderer.invoke('github:replyThread', threadId, reviewId, body),
  githubAddComment: (subjectId, body) => ipcRenderer.invoke('github:addComment', subjectId, body),
  githubDeleteComment: (id, kind) => ipcRenderer.invoke('github:deleteComment', id, kind),
  githubEditComment: (id, kind, body) => ipcRenderer.invoke('github:editComment', id, kind, body),
  githubUpdatePullRequest: (pullRequestId, patch) => ipcRenderer.invoke('github:updatePullRequest', pullRequestId, patch),
  githubSetThreadResolved: (threadId, resolved) =>
    ipcRenderer.invoke('github:setThreadResolved', threadId, resolved),
  githubSetCommentResolved: (commentId, resolved) =>
    ipcRenderer.invoke('github:setCommentResolved', commentId, resolved),
  githubSetFileViewed: (pullRequestId, path, viewed) =>
    ipcRenderer.invoke('github:setFileViewed', pullRequestId, path, viewed),
  githubMerge: (pullRequestId, options) => ipcRenderer.invoke('github:merge', pullRequestId, options),
  githubUpdateBranch: (pullRequestId, expectedHeadOid, method) =>
    ipcRenderer.invoke('github:updateBranch', pullRequestId, expectedHeadOid, method),
  githubSetAutoMerge: (pullRequestId, enabled, options) =>
    ipcRenderer.invoke('github:setAutoMerge', pullRequestId, enabled, options),
  githubSetDraft: (pullRequestId, draft) => ipcRenderer.invoke('github:setDraft', pullRequestId, draft),
  githubClose: (pullRequestId) => ipcRenderer.invoke('github:close', pullRequestId),
  githubSetReviewers: (pullRequestId, userLogins, teamLogins) =>
    ipcRenderer.invoke('github:setReviewers', pullRequestId, userLogins, teamLogins),
  githubGetOwners: (ref) => ipcRenderer.invoke('github:getOwners', ref),

  // Session pull requests (GIT7)
  sessionPrsList: () => ipcRenderer.invoke('sessionPrs:list'),
  sessionPrsLookup: (sessionIds) => ipcRenderer.invoke('sessionPrs:lookup', sessionIds),
  sessionPrsLink: (sessionId, candidate) => ipcRenderer.invoke('sessionPrs:link', sessionId, candidate),
  sessionPrsConfirm: (sessionId, prId) => ipcRenderer.invoke('sessionPrs:confirm', sessionId, prId),
  sessionPrsDismiss: (sessionId, prId) => ipcRenderer.invoke('sessionPrs:dismiss', sessionId, prId),
  sessionPrsBranches: (sessionId) => ipcRenderer.invoke('sessionPrs:branches', sessionId),
  onSessionPrsChanged: (cb) => {
    const handler = (_event: Electron.IpcRendererEvent, prs: SessionPr[]) => cb(prs);
    ipcRenderer.on('sessionPrs:changed', handler);
    return () => { ipcRenderer.removeListener('sessionPrs:changed', handler); };
  },

  // Auto-updater
  onUpdaterStatus: (cb) => {
    const handler = (_event: Electron.IpcRendererEvent, status: { state: 'downloading' | 'ready' | 'installing' | 'manual'; version: string; command?: string }) => cb(status);
    ipcRenderer.on('updater:status', handler);
    return () => { ipcRenderer.removeListener('updater:status', handler); };
  },
  updaterInstall: () => ipcRenderer.send('updater:install'),
};

contextBridge.exposeInMainWorld('dad', api);

// Publish the terminal palette *before* renderer:ready. That event triggers
// restoreSessions(), which creates tmux sessions whose copilot immediately asks
// what colour the terminal is — if the answer has not arrived yet, every
// restored session resolves against the default theme instead of the user's.
// Both are `send`, so Electron delivers them in this order.
try {
  const theme = getXtermThemeById(localStorage.getItem('dad-theme'));
  if (theme.background && theme.foreground) {
    ipcRenderer.send('terminal:setColors', { bg: theme.background, fg: theme.foreground });
  }
} catch {
  // Main defaults to the phosphor-green palette; a wrong accent colour is not
  // worth failing startup over.
}

// Notify main that renderer is ready
ipcRenderer.send('renderer:ready');
