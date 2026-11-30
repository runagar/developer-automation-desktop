import Database from 'better-sqlite3';
import { nanoid } from 'nanoid';
import { TODO_STATUS_MAX, TodoPatch, TodoResolution, TodoTask } from './types';

const RESOLUTIONS: readonly TodoResolution[] = ['done', 'abandoned'];

function parseRefs(raw: unknown): string[] {
  if (typeof raw !== 'string') return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    // A corrupt refs cell must not hide the task itself.
    return [];
  }
}

export class TodoManager {
  private db: Database.Database;

  constructor(db: Database.Database) {
    this.db = db;
  }

  initialize(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS todo_tasks (
        id TEXT PRIMARY KEY,
        status TEXT NOT NULL DEFAULT 'New',
        description TEXT NOT NULL DEFAULT '',
        refs TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL,
        sort_order INTEGER NOT NULL DEFAULT 0,
        resolution TEXT,
        resolved_at TEXT
      )
    `);
  }

  list(): TodoTask[] {
    const rows = this.db.prepare('SELECT * FROM todo_tasks ORDER BY sort_order ASC, created_at DESC').all() as any[];
    return rows.map(this.rowToTask);
  }

  create(): TodoTask {
    const id = `todo-${nanoid(8)}`;
    const now = new Date().toISOString();
    const top = (this.db.prepare(
      'SELECT MIN(sort_order) AS m FROM todo_tasks WHERE resolution IS NULL'
    ).get() as any)?.m;
    const sortOrder = typeof top === 'number' ? top - 1 : 0;
    this.db.prepare(
      'INSERT INTO todo_tasks (id, status, description, refs, created_at, sort_order) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(id, 'New', '', '[]', now, sortOrder);
    return this.get(id)!;
  }

  update(id: string, patch: TodoPatch): void {
    if (typeof patch.status === 'string') {
      this.db.prepare('UPDATE todo_tasks SET status = ? WHERE id = ?')
        .run(patch.status.slice(0, TODO_STATUS_MAX), id);
    }
    if (typeof patch.description === 'string') {
      this.db.prepare('UPDATE todo_tasks SET description = ? WHERE id = ?').run(patch.description, id);
    }
    if (Array.isArray(patch.refs)) {
      const refs = patch.refs.filter((v): v is string => typeof v === 'string');
      this.db.prepare('UPDATE todo_tasks SET refs = ? WHERE id = ?').run(JSON.stringify(refs), id);
    }
  }

  reorder(orderedIds: string[]): void {
    const update = this.db.prepare(
      'UPDATE todo_tasks SET sort_order = ? WHERE id = ? AND resolution IS NULL'
    );
    const tx = this.db.transaction(() => {
      orderedIds.forEach((id, i) => update.run(i + 1, id));
    });
    tx();
  }

  resolve(id: string, resolution: TodoResolution): TodoTask | null {
    if (!RESOLUTIONS.includes(resolution)) return null;
    const result = this.db.prepare(
      'UPDATE todo_tasks SET resolution = ?, resolved_at = ? WHERE id = ? AND resolution IS NULL'
    ).run(resolution, new Date().toISOString(), id);
    return result.changes > 0 ? this.get(id) : null;
  }

  remove(id: string): void {
    this.db.prepare('DELETE FROM todo_tasks WHERE id = ?').run(id);
  }

  private get(id: string): TodoTask | null {
    const row = this.db.prepare('SELECT * FROM todo_tasks WHERE id = ?').get(id) as any;
    return row ? this.rowToTask(row) : null;
  }

  private rowToTask = (row: any): TodoTask => ({
    id: row.id,
    status: row.status ?? '',
    description: row.description ?? '',
    refs: parseRefs(row.refs),
    createdAt: row.created_at,
    sortOrder: row.sort_order,
    resolution: RESOLUTIONS.includes(row.resolution) ? row.resolution : null,
    resolvedAt: row.resolved_at ?? null,
  });
}
