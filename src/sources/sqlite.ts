import { statSync } from "node:fs";
import { DatabaseSync, type StatementSync } from "node:sqlite";

/** A read-only view of another app's database. Reopened when the file is replaced. */
export class ReadOnlyDb {
  #file: string;
  #db?: DatabaseSync;
  #inode = 0;
  #statements = new Map<string, StatementSync>();

  constructor(file: string) {
    this.#file = file;
  }

  /** False while the database does not exist. */
  open(): boolean {
    const stat = statSync(this.#file, { throwIfNoEntry: false });
    if (!stat?.isFile()) {
      this.close();
      return false;
    }
    if (this.#db && this.#inode === stat.ino) return true;
    this.close();
    this.#db = new DatabaseSync(this.#file, { readOnly: true });
    this.#db.exec("PRAGMA busy_timeout = 250");
    this.#inode = stat.ino;
    return true;
  }

  all(sql: string, ...args: (string | number)[]): Record<string, any>[] {
    let statement = this.#statements.get(sql);
    if (!statement) this.#statements.set(sql, (statement = this.#db!.prepare(sql)));
    return statement.all(...args);
  }

  hasTable(name: string): boolean {
    return this.all("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", name).length > 0;
  }

  close(): void {
    this.#statements.clear();
    this.#db?.close();
    this.#db = undefined;
  }
}
