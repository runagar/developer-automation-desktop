import Database from 'better-sqlite3';
import { SessionPr } from './types';
import { toPrState } from './githubPrLists';
import {
  MAX_RECORDED_BRANCHES, PrSnapshot, Reconciliation, StoredSessionPr, StoredSessionPrStatus,
} from './sessionPrPolicy';

interface SessionPrRow {
  session_id: string;
  pr_id: string;
  owner: string;
  repo: string;
  number: number;
  url: string;
  title: string;
  state: string;
  is_draft: number;
  pr_created_at: string;
  status: StoredSessionPrStatus;
  branch: string | null;
  added_at: string;
}

export class SessionPrManager {
  private db: Database.Database;

  constructor(db: Database.Database) {
    this.db = db;
  }

  initialize(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS session_prs (
        session_id TEXT NOT NULL,
        pr_id TEXT NOT NULL,
        owner TEXT NOT NULL,
        repo TEXT NOT NULL,
        number INTEGER NOT NULL,
        url TEXT NOT NULL,
        title TEXT NOT NULL DEFAULT '',
        state TEXT NOT NULL,
        is_draft INTEGER NOT NULL DEFAULT 0,
        pr_created_at TEXT NOT NULL,
        status TEXT NOT NULL,
        branch TEXT,
        added_at TEXT NOT NULL,
        PRIMARY KEY (session_id, pr_id)
      )
    `);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS session_branches (
        session_id TEXT NOT NULL,
        branch TEXT NOT NULL,
        last_seen_at TEXT NOT NULL,
        PRIMARY KEY (session_id, branch)
      )
    `);
  }

  recordBranch(sessionId: string, branch: string, seenAt: string): void {
    const upsert = this.db.prepare(`
      INSERT INTO session_branches (session_id, branch, last_seen_at) VALUES (?, ?, ?)
      ON CONFLICT (session_id, branch) DO UPDATE SET last_seen_at = excluded.last_seen_at
    `);
    const prune = this.db.prepare(`
      DELETE FROM session_branches WHERE session_id = ? AND branch NOT IN (
        SELECT branch FROM session_branches WHERE session_id = ? ORDER BY last_seen_at DESC LIMIT ?
      )
    `);
    this.db.transaction(() => {
      upsert.run(sessionId, branch, seenAt);
      prune.run(sessionId, sessionId, MAX_RECORDED_BRANCHES);
    })();
  }

  branches(sessionId: string): string[] {
    const rows = this.db.prepare(
      'SELECT branch FROM session_branches WHERE session_id = ? ORDER BY last_seen_at DESC'
    ).all(sessionId) as Array<{ branch: string }>;
    return rows.map((row) => row.branch);
  }

  list(): SessionPr[] {
    const rows = this.db.prepare(
      "SELECT * FROM session_prs WHERE status != 'dismissed' ORDER BY added_at ASC"
    ).all() as SessionPrRow[];
    return rows.map(toSessionPr);
  }

  stored(): StoredSessionPr[] {
    const rows = this.db.prepare('SELECT * FROM session_prs').all() as SessionPrRow[];
    return rows.map((row) => ({
      sessionId: row.session_id,
      prId: row.pr_id,
      status: row.status,
      owner: row.owner,
      repo: row.repo,
      number: row.number,
      url: row.url,
      title: row.title,
      state: toPrState(row.state),
      isDraft: row.is_draft === 1,
    }));
  }

  apply(reconciliation: Reconciliation, liveSessionIds: ReadonlySet<string>, now: string): boolean {
    const update = this.db.prepare(`
      UPDATE session_prs SET owner = ?, repo = ?, number = ?, url = ?, title = ?, state = ?, is_draft = ?
      WHERE pr_id = ?
    `);
    const insert = this.db.prepare(`
      INSERT OR IGNORE INTO session_prs
        (session_id, pr_id, owner, repo, number, url, title, state, is_draft, pr_created_at, status, branch, added_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'suggested', ?, ?)
    `);
    const withdraw = this.db.prepare(
      "DELETE FROM session_prs WHERE session_id = ? AND pr_id = ? AND status = 'suggested'"
    );

    return this.db.transaction(() => {
      let changed = reconciliation.refresh.length > 0;
      for (const pr of reconciliation.refresh) {
        update.run(pr.owner, pr.repo, pr.number, pr.url, pr.title, pr.state, pr.isDraft ? 1 : 0, pr.prId);
      }
      for (const { sessionId, branch, pr } of reconciliation.suggest) {
        if (!liveSessionIds.has(sessionId)) continue;
        const result = insert.run(
          sessionId, pr.prId, pr.owner, pr.repo, pr.number, pr.url, pr.title, pr.state,
          pr.isDraft ? 1 : 0, pr.createdAt, branch, now,
        );
        changed = changed || result.changes > 0;
      }
      for (const { sessionId, prId } of reconciliation.withdraw) {
        changed = withdraw.run(sessionId, prId).changes > 0 || changed;
      }
      return changed;
    })();
  }

  link(sessionId: string, pr: PrSnapshot, now: string): void {
    this.db.prepare(`
      INSERT INTO session_prs
        (session_id, pr_id, owner, repo, number, url, title, state, is_draft, pr_created_at, status, branch, added_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'linked', NULL, ?)
      ON CONFLICT (session_id, pr_id) DO UPDATE SET
        status = 'linked', owner = excluded.owner, repo = excluded.repo, number = excluded.number,
        url = excluded.url, title = excluded.title, state = excluded.state, is_draft = excluded.is_draft
    `).run(
      sessionId, pr.prId, pr.owner, pr.repo, pr.number, pr.url, pr.title, pr.state,
      pr.isDraft ? 1 : 0, pr.createdAt, now,
    );
  }

  confirm(sessionId: string, prId: string): boolean {
    return this.db.prepare(
      "UPDATE session_prs SET status = 'linked' WHERE session_id = ? AND pr_id = ? AND status = 'suggested'"
    ).run(sessionId, prId).changes > 0;
  }

  dismiss(sessionId: string, prId: string): boolean {
    return this.db.prepare(
      "UPDATE session_prs SET status = 'dismissed' WHERE session_id = ? AND pr_id = ? AND status != 'dismissed'"
    ).run(sessionId, prId).changes > 0;
  }

  destroySession(sessionId: string): void {
    this.db.transaction(() => {
      this.db.prepare('DELETE FROM session_prs WHERE session_id = ?').run(sessionId);
      this.db.prepare('DELETE FROM session_branches WHERE session_id = ?').run(sessionId);
    })();
  }
}

function toSessionPr(row: SessionPrRow): SessionPr {
  return {
    sessionId: row.session_id,
    prId: row.pr_id,
    owner: row.owner,
    repo: row.repo,
    number: row.number,
    url: row.url,
    title: row.title,
    state: toPrState(row.state),
    isDraft: row.is_draft === 1,
    prCreatedAt: row.pr_created_at,
    status: row.status === 'linked' ? 'linked' : 'suggested',
    branch: row.branch,
  };
}
