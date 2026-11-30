import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TodoTask } from '../../main/types';
import { archivedTasks, openTasks, parseSections, useTodoStore } from './todoStore';

function task(id: string, overrides: Partial<TodoTask> = {}): TodoTask {
  return {
    id,
    status: 'New',
    description: '',
    refs: [],
    createdAt: '2026-11-01T10:00:00.000Z',
    sortOrder: 0,
    resolution: null,
    resolvedAt: null,
    ...overrides,
  };
}

describe('openTasks', () => {
  it('lists only open tasks, in their stored order', () => {
    // Given
    const tasks = [
      task('b', { sortOrder: 2 }),
      task('done', { sortOrder: 0, resolution: 'done', resolvedAt: '2026-11-02T00:00:00.000Z' }),
      task('a', { sortOrder: 1 }),
    ];

    // When
    const ids = openTasks(tasks).map((t) => t.id);

    // Then
    expect(ids).toEqual(['a', 'b']);
  });
});

describe('archivedTasks', () => {
  it('lists archived tasks most recently resolved first, including within one day', () => {
    // Given
    const tasks = [
      task('morning', { resolution: 'done', resolvedAt: '2026-11-02T08:00:00.000Z' }),
      task('open'),
      task('evening', { resolution: 'abandoned', resolvedAt: '2026-11-02T18:00:00.000Z' }),
      task('earlier', { resolution: 'done', resolvedAt: '2026-10-30T12:00:00.000Z' }),
    ];

    // When
    const ids = archivedTasks(tasks).map((t) => t.id);

    // Then
    expect(ids).toEqual(['evening', 'morning', 'earlier']);
  });
});

describe('parseSections', () => {
  it('opens OPEN and collapses ARCHIVED by default', () => {
    expect(parseSections(null)).toEqual({ open: true, archived: false });
  });

  it('reads stored state field by field', () => {
    expect(parseSections('{"open":false,"archived":true}')).toEqual({ open: false, archived: true });
    expect(parseSections('{"archived":true,"open":"x"}')).toEqual({ open: true, archived: true });
  });

  it('falls back to the defaults for a corrupt value', () => {
    expect(parseSections('{nope')).toEqual({ open: true, archived: false });
  });
});

describe('useTodoStore', () => {
  let dad: Record<string, ReturnType<typeof vi.fn>>;

  beforeEach(() => {
    dad = {
      todosList: vi.fn().mockResolvedValue([]),
      todosCreate: vi.fn(),
      todosUpdate: vi.fn().mockResolvedValue(undefined),
      todosReorder: vi.fn().mockResolvedValue(undefined),
      todosResolve: vi.fn(),
      todosRemove: vi.fn().mockResolvedValue(undefined),
    };
    vi.stubGlobal('window', { dad });
    useTodoStore.setState({
      tasks: [task('a', { sortOrder: 1 }), task('b', { sortOrder: 2 }), task('c', { sortOrder: 3 })],
      loaded: true,
      editRequest: null,
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('moves a task to the top and persists the new order', () => {
    // When
    useTodoStore.getState().moveToTop('c');

    // Then
    expect(openTasks(useTodoStore.getState().tasks).map((t) => t.id)).toEqual(['c', 'a', 'b']);
    expect(dad.todosReorder).toHaveBeenCalledWith(['c', 'a', 'b']);
  });

  it('moves a task to the bottom', () => {
    // When
    useTodoStore.getState().moveToBottom('a');

    // Then
    expect(dad.todosReorder).toHaveBeenCalledWith(['b', 'c', 'a']);
  });

  it('puts a new task on top, expands OPEN and asks for its description to be edited', async () => {
    // Given
    dad.todosCreate.mockResolvedValue(task('new', { sortOrder: 0 }));
    useTodoStore.setState({ sections: { open: false, archived: false } });

    // When
    await useTodoStore.getState().createTask();

    // Then
    const state = useTodoStore.getState();
    expect(openTasks(state.tasks)[0].id).toBe('new');
    expect(state.sections.open).toBe(true);
    expect(state.editRequest).toBe('new');
  });

  it('archives a task at once and adopts the stored resolution time', async () => {
    // Given
    const stored = task('b', { resolution: 'done', resolvedAt: '2026-11-26T09:00:00.000Z' });
    dad.todosResolve.mockResolvedValue(stored);

    // When
    useTodoStore.getState().resolveTask('b', 'done');

    // Then
    expect(archivedTasks(useTodoStore.getState().tasks).map((t) => t.id)).toEqual(['b']);
    await vi.waitFor(() => expect(useTodoStore.getState().tasks.find((t) => t.id === 'b')).toEqual(stored));
  });

  it('reloads from the database when a write fails', async () => {
    // Given
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    dad.todosUpdate.mockRejectedValue(new Error('disk full'));
    dad.todosList.mockResolvedValue([task('a', { status: 'Stored' })]);

    // When
    useTodoStore.getState().updateTask('a', { status: 'Unsaved' });

    // Then
    await vi.waitFor(() => expect(useTodoStore.getState().tasks).toEqual([task('a', { status: 'Stored' })]));
  });
});
