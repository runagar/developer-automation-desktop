import { IpcMain } from 'electron';
import { SessionPrTracker } from '../sessionPrTracker';
import { parseLinkCandidate } from '../sessionPrPolicy';

function isId(value: unknown): value is string {
  return typeof value === 'string' && value !== '';
}

function toSessionIds(value: unknown): string[] | undefined {
  return Array.isArray(value) ? value.filter(isId) : undefined;
}

export function registerSessionPrHandlers(ipcMain: IpcMain, tracker: SessionPrTracker): void {
  ipcMain.handle('sessionPrs:list', () => tracker.list());

  ipcMain.handle('sessionPrs:lookup', (_event, sessionIds?: unknown) =>
    tracker.requestLookup(toSessionIds(sessionIds))
  );

  ipcMain.handle('sessionPrs:link', (_event, sessionId: unknown, candidate: unknown) => {
    const parsed = parseLinkCandidate(candidate);
    if (!isId(sessionId) || !parsed) throw new Error('Invalid pull request');
    tracker.link(sessionId, parsed);
  });

  ipcMain.handle('sessionPrs:confirm', (_event, sessionId: unknown, prId: unknown) => {
    if (isId(sessionId) && isId(prId)) tracker.confirm(sessionId, prId);
  });

  ipcMain.handle('sessionPrs:dismiss', (_event, sessionId: unknown, prId: unknown) => {
    if (isId(sessionId) && isId(prId)) tracker.dismiss(sessionId, prId);
  });

  ipcMain.handle('sessionPrs:branches', (_event, sessionId: unknown) =>
    isId(sessionId) ? tracker.branches(sessionId) : []
  );
}
