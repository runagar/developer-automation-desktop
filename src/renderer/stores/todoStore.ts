import { create } from 'zustand';
import { TodoPatch, TodoResolution, TodoTask } from '../../main/types';
import { DROP_END, moveBefore } from '../utils/reorder';

const SECTIONS_KEY = 'dad-todo-sections';

export type TodoSectionId = 'open' | 'archived';

/** Which sections are expanded. */
export type TodoSections = Record<TodoSectionId, boolean>;

const DEFAULT_SECTIONS: TodoSections = { open: true, archived: false };

/** Open tasks in their persisted order. */
export function openTasks(tasks: TodoTask[]): TodoTask[] {
  return tasks
    .filter((t) => t.resolution === null)
    .sort((a, b) => a.sortOrder - b.sortOrder || b.createdAt.localeCompare(a.createdAt));
}

/** Archived tasks, most recently resolved first. */
export function archivedTasks(tasks: TodoTask[]): TodoTask[] {
  return tasks
    .filter((t) => t.resolution !== null)
    .sort((a, b) => (b.resolvedAt ?? '').localeCompare(a.resolvedAt ?? ''));
}

export function parseSections(raw: string | null): TodoSections {
  if (!raw) return { ...DEFAULT_SECTIONS };
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return { ...DEFAULT_SECTIONS };
    const p = parsed as Record<string, unknown>;
    return {
      open: typeof p.open === 'boolean' ? p.open : DEFAULT_SECTIONS.open,
      archived: typeof p.archived === 'boolean' ? p.archived : DEFAULT_SECTIONS.archived,
    };
  } catch {
    return { ...DEFAULT_SECTIONS };
  }
}

function loadSections(): TodoSections {
  try {
    return parseSections(localStorage.getItem(SECTIONS_KEY));
  } catch {
    return { ...DEFAULT_SECTIONS };
  }
}

function saveSections(sections: TodoSections): void {
  try {
    localStorage.setItem(SECTIONS_KEY, JSON.stringify(sections));
  } catch {
    // Storage unavailable — the sections simply reopen in their default state.
  }
}

interface TodoStore {
  tasks: TodoTask[];
  loaded: boolean;
  sections: TodoSections;
  /** A task whose description should open in edit mode as soon as it renders. */
  editRequest: string | null;

  /** Loads once; `force` re-reads the database, e.g. after a failed write. */
  load: (force?: boolean) => Promise<void>;
  createTask: () => Promise<void>;
  updateTask: (id: string, patch: TodoPatch) => void;
  reorderOpen: (orderedIds: string[]) => void;
  moveToTop: (id: string) => void;
  moveToBottom: (id: string) => void;
  resolveTask: (id: string, resolution: TodoResolution) => void;
  removeTask: (id: string) => void;
  setSectionOpen: (section: TodoSectionId, open: boolean) => void;
  clearEditRequest: () => void;
}

export const useTodoStore = create<TodoStore>((set, get) => {
  // Every write is optimistic. A write the database refused would otherwise
  // leave the list showing something that is not stored, so re-read it.
  const resync = (error: unknown): void => {
    console.error('[todos] Write failed, reloading', error);
    void get().load(true);
  };

  const patchTask = (id: string, patch: Partial<TodoTask>): void => {
    set((s) => ({ tasks: s.tasks.map((t) => (t.id === id ? { ...t, ...patch } : t)) }));
  };

  return {
    tasks: [],
    loaded: false,
    sections: loadSections(),
    editRequest: null,

    load: async (force = false) => {
      if (get().loaded && !force) return;
      try {
        const tasks = await window.dad.todosList();
        set({ tasks, loaded: true });
      } catch (error) {
        console.error('[todos] Could not load the TODO list', error);
      }
    },

    createTask: async () => {
      try {
        const task = await window.dad.todosCreate();
        const sections = { ...get().sections, open: true };
        saveSections(sections);
        set((s) => ({ tasks: [task, ...s.tasks], sections, editRequest: task.id }));
      } catch (error) {
        resync(error);
      }
    },

    updateTask: (id, patch) => {
      patchTask(id, patch);
      window.dad.todosUpdate(id, patch).catch(resync);
    },

    reorderOpen: (orderedIds) => {
      const order = new Map(orderedIds.map((id, i) => [id, i + 1]));
      set((s) => ({
        tasks: s.tasks.map((t) => (order.has(t.id) ? { ...t, sortOrder: order.get(t.id)! } : t)),
      }));
      window.dad.todosReorder(orderedIds).catch(resync);
    },

    moveToTop: (id) => {
      const ids = openTasks(get().tasks).map((t) => t.id);
      if (ids.length > 0) get().reorderOpen(moveBefore(ids, id, ids[0]));
    },

    moveToBottom: (id) => {
      get().reorderOpen(moveBefore(openTasks(get().tasks).map((t) => t.id), id, DROP_END));
    },

    resolveTask: (id, resolution) => {
      patchTask(id, { resolution, resolvedAt: new Date().toISOString() });
      window.dad.todosResolve(id, resolution)
        .then((resolved) => {
          if (resolved) patchTask(id, resolved);
          else void get().load(true);
        })
        .catch(resync);
    },

    removeTask: (id) => {
      set((s) => ({ tasks: s.tasks.filter((t) => t.id !== id) }));
      window.dad.todosRemove(id).catch(resync);
    },

    setSectionOpen: (section, open) => {
      const sections = { ...get().sections, [section]: open };
      saveSections(sections);
      set({ sections });
    },

    clearEditRequest: () => set({ editRequest: null }),
  };
});
