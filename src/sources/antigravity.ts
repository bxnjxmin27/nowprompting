import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { home } from "../paths.ts";
import { list } from "./files.ts";
import { begin, finish, type Log, LogSource, resume } from "./logs.ts";
import { ReadOnlyDb } from "./sqlite.ts";

/**
 * Antigravity writes the steps of every conversation to brain/<conversation>/.system_generated/logs/transcript.jsonl.
 * The folder it works in is in a small database next to that.
 */
export class AntigravitySource extends LogSource {
  id = "antigravity";
  agent = "antigravity";
  #roots: { folder: string; db: ReadOnlyDb }[];

  constructor(folders = ["antigravity", "antigravity-cli"].map((name) => join(home, ".gemini", name))) {
    super();
    this.#roots = folders.map((folder) => ({ folder, db: new ReadOnlyDb(join(folder, "conversation_summaries.db")) }));
  }

  close(): void {
    for (const { db } of this.#roots) db.close();
  }

  protected files(): string[] {
    return this.#roots.flatMap(({ folder }) =>
      list(join(folder, "brain")).map((name) => join(folder, "brain", name, ".system_generated", "logs", "transcript.jsonl")),
    );
  }

  protected open(file: string) {
    return { id: file.split(/[\\/]/).at(-4)! };
  }

  protected apply(log: Log, line: Record<string, any>): void {
    const time = Date.parse(line.created_at) || 0;
    if (line.type === "USER_INPUT") begin(log, time);
    else if (line.type === "PLANNER_RESPONSE") {
      const calls: any[] = Array.isArray(line.tool_calls) ? line.tool_calls : [];
      if (!calls.length) return finish(log);
      resume(log, time);
      log.open.clear();
      calls.forEach((call, i) => log.open.set(String(i), String(call?.name)));
    } else if (line.source === "MODEL" && line.status !== "RUNNING") {
      // One row per finished tool call, in the order of the calls.
      const [first] = log.open.keys();
      if (first !== undefined) log.open.delete(first);
    }
  }

  /** New conversations are added to the database a moment after they start. */
  protected settle(log: Log): void {
    if (log.cwd) return;
    for (const { db } of this.#roots) {
      try {
        const row = db.open() && db.all("SELECT workspace_uris AS uris, parent_conversation_id AS parent FROM conversation_summaries WHERE conversation_id = ?", log.id)[0];
        if (!row) continue;
        log.parent = row.parent || undefined;
        const uri: unknown = JSON.parse(row.uris || "[]")[0];
        if (typeof uri === "string" && uri.startsWith("file:")) log.cwd = fileURLToPath(uri);
        return;
      } catch {
        // Without a folder the conversation is still shown, unless `ignore` is used.
      }
    }
  }
}
