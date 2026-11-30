import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TodoManager } from './todos';
import { TODO_STATUS_MAX } from './types';

let db: Database.Database;
let manager: TodoManager;

beforeEach(() => {
  db = new Database(':memory:');
  manager = new TodoManager(db);
  manager.initialize();
});

afterEach(() => {
  db.close();
});

function openIds(): string[] {
  return manager.list().filter((t) => t.resolution === null).map((t) => t.id);
}

describe('TodoManager.create', () => {
  it('creates an open task with the defaults', () => {
    // When
    const task = manager.create();

    // Then
    expect(task).toMatchObject({ status: 'New', description: '', refs: [], resolution: null, resolvedAt: null });
    expect(Number.isNaN(Date.parse(task.createdAt))).toBe(false);
  });

  it('places every new task above the existing open tasks', () => {
    // Given
    const first = manager.create();
    const second = manager.create();

    // When
    const third = manager.create();

    // Then
    expect(openIds()).toEqual([third.id, second.id, first.id]);
  });
});

describe('TodoManager.update', () => {
  it('updates only the fields in the patch', () => {
    // Given
    const task = manager.create();

    // When
    manager.update(task.id, { description: '# Hello', refs: ['a', '[b|https://x.y]'] });

    // Then
    expect(manager.list()[0]).toMatchObject({ status: 'New', description: '# Hello', refs: ['a', '[b|https://x.y]'] });
  });

  it('caps the status length', () => {
    // Given
    const task = manager.create();

    // When
    manager.update(task.id, { status: 'x'.repeat(TODO_STATUS_MAX + 10) });

    // Then
    expect(manager.list()[0].status).toHaveLength(TODO_STATUS_MAX);
  });

  it('reads corrupt refs as an empty list', () => {
    // Given
    const task = manager.create();
    db.prepare('UPDATE todo_tasks SET refs = ? WHERE id = ?').run('{not json', task.id);

    // When
    const [read] = manager.list();

    // Then
    expect(read.refs).toEqual([]);
  });
});

describe('TodoManager.reorder', () => {
  it('rewrites the order of open tasks', () => {
    // Given
    const a = manager.create();
    const b = manager.create();
    const c = manager.create();

    // When
    manager.reorder([a.id, c.id, b.id]);

    // Then
    expect(openIds()).toEqual([a.id, c.id, b.id]);
  });

  it('leaves archived tasks untouched', () => {
    // Given
    const a = manager.create();
    const b = manager.create();
    manager.resolve(a.id, 'done');
    const archivedOrder = manager.list().find((t) => t.id === a.id)!.sortOrder;

    // When
    manager.reorder([a.id, b.id]);

    // Then
    expect(manager.list().find((t) => t.id === a.id)!.sortOrder).toBe(archivedOrder);
  });
});

describe('TodoManager.resolve', () => {
  it('archives an open task with its resolution and time', () => {
    // Given
    const task = manager.create();

    // When
    const resolved = manager.resolve(task.id, 'abandoned');

    // Then
    expect(resolved).toMatchObject({ id: task.id, resolution: 'abandoned' });
    expect(Number.isNaN(Date.parse(resolved!.resolvedAt!))).toBe(false);
  });

  it('refuses a task that is already archived', () => {
    // Given
    const task = manager.create();
    manager.resolve(task.id, 'done');

    // When
    const again = manager.resolve(task.id, 'abandoned');

    // Then
    expect(again).toBeNull();
    expect(manager.list()[0].resolution).toBe('done');
  });
});

describe('TodoManager.remove', () => {
  it('deletes the task permanently', () => {
    // Given
    const keep = manager.create();
    const drop = manager.create();

    // When
    manager.remove(drop.id);

    // Then
    expect(manager.list().map((t) => t.id)).toEqual([keep.id]);
  });
});
