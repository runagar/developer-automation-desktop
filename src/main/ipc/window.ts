import { IpcMain, BrowserWindow, screen } from 'electron';
import { SessionManager } from '../sessions';
import { StatePoller } from '../statePoller';
import { SessionPrTracker } from '../sessionPrTracker';
import { isTurnEnd } from '../sessionPrPolicy';
import { setTerminalColors, TerminalColors } from '../termColors';

let statePoller: StatePoller | null = null;
let isSimulatedMaximized = false;
let restoreBounds: Electron.Rectangle | null = null;

/** Expose maximize state so window-state persistence can save pre-maximize bounds. */
export function getMaximizeState(): { isSimulatedMaximized: boolean; restoreBounds: Electron.Rectangle | null } {
  return { isSimulatedMaximized, restoreBounds };
}

/** Set simulated maximize state (used when restoring a maximized window on launch). */
export function setMaximizeState(simMax: boolean, bounds: Electron.Rectangle | null): void {
  isSimulatedMaximized = simMax;
  restoreBounds = bounds;
}

export function getRegisteredStatePoller(): StatePoller | null {
  return statePoller;
}

export function stopRegisteredStatePoller(): void {
  if (statePoller) {
    statePoller.stop();
    statePoller = null;
  }
}

export function registerWindowHandlers(
  ipcMain: IpcMain,
  sessionManager: SessionManager,
  sessionPrTracker: SessionPrTracker,
  getWindow: () => BrowserWindow | null,
): void {
  // Window controls for custom frameless titlebar
  // WSLg: native maximize causes rendering offset. Instead, manually size to
  // fill the display work area (simulated maximize).
  ipcMain.handle('window:minimize', () => getWindow()?.minimize());
  ipcMain.handle('window:maximize', () => {
    const win = getWindow();
    if (!win) return;
    const isSimMax = win.isMaximized() || isSimulatedMaximized;
    if (isSimMax) {
      isSimulatedMaximized = false;
      if (restoreBounds) {
        win.setBounds(restoreBounds);
        restoreBounds = null;
      } else {
        win.unmaximize();
      }
      win.webContents.send('window:maximized', false);
    } else {
      restoreBounds = win.getBounds();
      isSimulatedMaximized = true;
      const display = screen.getDisplayMatching(win.getBounds());
      win.setBounds(display.workArea);
      win.webContents.send('window:maximized', true);
    }
  });
  ipcMain.handle('window:close', () => getWindow()?.close());

  // WSLg: intercept native maximize (Win+Up, etc.) and convert to simulated
  // maximize so the button and Win+Up share the same toggle state.
  const onNativeMaximize = () => {
    const win = getWindow();
    if (!win || win.isDestroyed()) return;
    setImmediate(() => {
      if (win.isDestroyed()) return;
      if (!isSimulatedMaximized) {
        restoreBounds = restoreBounds ?? win.getBounds();
      }
      win.unmaximize();
      isSimulatedMaximized = true;
      const display = screen.getDisplayMatching(win.getBounds());
      win.setBounds(display.workArea);
      win.webContents.send('window:maximized', true);
    });
  };
  // Register on current window and re-register when renderer:ready fires
  getWindow()?.on('maximize', onNativeMaximize);

  // The renderer's xterm palette, mirrored so the main process can answer
  // copilot's startup colour query for sessions that have no panel attached yet.
  ipcMain.on('terminal:setColors', (_e, colors: TerminalColors) => {
    setTerminalColors(colors);
  });

  // Notify session manager of window reference whenever renderer is ready,
  // then restore sessions so PTY events are never fired while window is null.
  ipcMain.on('renderer:ready', () => {
    const win = getWindow();
    if (!win) return;

    // Re-register native maximize interception on this window
    win.removeAllListeners('maximize');
    win.on('maximize', onNativeMaximize);

    // Inform renderer of restored maximized state so titlebar button is correct
    if (isSimulatedMaximized) {
      win.webContents.send('window:maximized', true);
    }

    sessionManager.setWindow(win);
    void (async () => {
      await sessionPrTracker.recordBranches();
      await sessionManager.restoreSessions();
      if (!statePoller) {
        statePoller = new StatePoller({
          pollMs: 3000,
          getSessionIds: () => sessionManager.getPollableSessions(),
          onStateChange: (id, state, previous) => {
            sessionManager.handleStateChange(id, state);
            if (isTurnEnd(previous, state)) void sessionPrTracker.requestLookup([id]);
          },
          onDied: (id) => sessionManager.handleDied(id),
          onReap: (tmux) => sessionManager.reapArchivedSessions(tmux),
          onTick: () => sessionPrTracker.recordBranches(),
        });
        statePoller.start();
      }
    })().catch((error) => {
      console.error('[renderer:ready] Failed to restore sessions', error);
    });
  });
}
