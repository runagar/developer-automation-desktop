import { IpcMain, BrowserWindow } from 'electron';
import { SessionManager } from './sessions';
import { ShellTmuxManager } from './shellTmux';
import { WorkspaceManager } from './workspaces';
import { NotesManager } from './notes';
import { TodoManager } from './todos';
import { SessionPrTracker } from './sessionPrTracker';
import { DiscoveredWorkspace } from './types';

import { registerSessionHandlers } from './ipc/sessions';
import { registerPtyHandlers } from './ipc/pty';
import { registerWorkspaceHandlers } from './ipc/workspaces';
import { registerSettingsHandlers } from './ipc/settings';
import { registerJiraHandlers } from './ipc/jira';
import { registerNotesHandlers } from './ipc/notes';
import { registerTodoHandlers } from './ipc/todos';
import { registerWindowHandlers, getRegisteredStatePoller, stopRegisteredStatePoller } from './ipc/window';
import { registerCredentialHandlers } from './ipc/credentials';
import { registerAuthHandlers } from './ipc/auth';
import { registerRestHandlers } from './ipc/rest';
import { registerGitHubHandlers } from './ipc/github';
import { registerSessionPrHandlers } from './ipc/sessionPrs';

export { getRegisteredStatePoller, stopRegisteredStatePoller };

export function registerIpcHandlers(
  ipcMain: IpcMain,
  sessionManager: SessionManager,
  shellTmuxManager: ShellTmuxManager,
  workspaceManager: WorkspaceManager,
  notesManager: NotesManager,
  todoManager: TodoManager,
  sessionPrTracker: SessionPrTracker,
  getWindow: () => BrowserWindow | null,
  dataDir: string,
  pendingDiscovery: {
    peek: () => Promise<DiscoveredWorkspace[]>;
    clear: () => void;
  }
): void {
  registerSessionHandlers(ipcMain, sessionManager, shellTmuxManager, notesManager, sessionPrTracker);
  registerPtyHandlers(ipcMain, sessionManager, shellTmuxManager);
  registerWorkspaceHandlers(ipcMain, workspaceManager, sessionManager, dataDir, pendingDiscovery);
  registerSettingsHandlers(ipcMain, notesManager, dataDir);
  registerJiraHandlers(ipcMain, sessionManager, dataDir);
  registerNotesHandlers(ipcMain, notesManager, getWindow);
  registerTodoHandlers(ipcMain, todoManager);
  registerWindowHandlers(ipcMain, sessionManager, sessionPrTracker, getWindow);
  registerCredentialHandlers(ipcMain, dataDir);
  registerAuthHandlers(ipcMain, getWindow, dataDir);
  registerRestHandlers(ipcMain, dataDir);
  registerGitHubHandlers(ipcMain, dataDir);
  registerSessionPrHandlers(ipcMain, sessionPrTracker);
}
