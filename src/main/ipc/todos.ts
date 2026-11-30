import { IpcMain } from 'electron';
import { TodoManager } from '../todos';
import { TodoPatch, TodoResolution } from '../types';

export function registerTodoHandlers(ipcMain: IpcMain, todoManager: TodoManager): void {
  ipcMain.handle('todos:list', () => todoManager.list());
  ipcMain.handle('todos:create', () => todoManager.create());
  ipcMain.handle('todos:update', (_event, id: string, patch: TodoPatch) => todoManager.update(id, patch));
  ipcMain.handle('todos:reorder', (_event, orderedIds: string[]) => todoManager.reorder(orderedIds));
  ipcMain.handle('todos:resolve', (_event, id: string, resolution: TodoResolution) => todoManager.resolve(id, resolution));
  ipcMain.handle('todos:remove', (_event, id: string) => todoManager.remove(id));
}
