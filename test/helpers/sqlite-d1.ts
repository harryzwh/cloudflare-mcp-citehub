import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

/** Minimal D1-compatible adapter backed by Node's built-in SQLite for repository tests. */
class SqliteStatement {
  private params: SQLInputValue[] = [];

  constructor(
    private readonly db: DatabaseSync,
    private readonly query: string,
  ) {}

  bind(...params: unknown[]): this {
    this.params = params.map((param) => {
      if (param === undefined) return null;
      if (typeof param === "boolean") return param ? 1 : 0;
      return param as SQLInputValue;
    });
    return this;
  }

  async first<T = Record<string, unknown>>(): Promise<T | null> {
    const row = this.db.prepare(this.query).get(...this.params) as T | undefined;
    return row ?? null;
  }

  async all<T = Record<string, unknown>>(): Promise<{ results: T[]; success: true; meta: Record<string, unknown> }> {
    const rows = this.db.prepare(this.query).all(...this.params) as T[];
    return { results: rows, success: true, meta: {} };
  }

  async run(): Promise<{ success: true; meta: { changes: number; last_row_id: number } }> {
    const result = this.db.prepare(this.query).run(...this.params);
    return {
      success: true,
      meta: { changes: Number(result.changes), last_row_id: Number(result.lastInsertRowid) },
    };
  }

  /** Internal helper used by batch; not part of D1's public interface. */
  runSync(): void {
    this.db.prepare(this.query).run(...this.params);
  }
}

export class SqliteD1 {
  readonly sqlite: DatabaseSync;

  constructor(path = ":memory:") {
    this.sqlite = new DatabaseSync(path);
    this.sqlite.exec("PRAGMA foreign_keys = ON;");
  }

  prepare(query: string): SqliteStatement {
    return new SqliteStatement(this.sqlite, query);
  }

  async batch<T = unknown>(statements: SqliteStatement[]): Promise<Array<{ results: T[]; success: true; meta: Record<string, unknown> }>> {
    this.sqlite.exec("BEGIN");
    try {
      const results = statements.map((statement) => {
        statement.runSync();
        return { results: [] as T[], success: true as const, meta: {} };
      });
      this.sqlite.exec("COMMIT");
      return results;
    } catch (error) {
      this.sqlite.exec("ROLLBACK");
      throw error;
    }
  }

  async exec(query: string): Promise<{ count: number; duration: number }> {
    this.sqlite.exec(query);
    return { count: 1, duration: 0 };
  }

  applyMigrations(files?: string[]): void {
    const dir = new URL("../../migrations/", import.meta.url);
    const selected =
      files ??
      readdirSync(dir)
        .filter((name) => name.endsWith(".sql"))
        .sort();
    for (const file of selected) {
      this.sqlite.exec(readFileSync(new URL(file, dir), "utf8"));
    }
  }

  close(): void {
    this.sqlite.close();
  }
}

export function asD1(db: SqliteD1): D1Database {
  return db as unknown as D1Database;
}
