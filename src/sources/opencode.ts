import { basename, join } from "node:path";
import { toolActivity } from "../agents.ts";
import { home } from "../paths.ts";
import type { AgentSession, Source } from "../types.ts";
import { ReadOnlyDb } from "./sqlite.ts";

/** Sessions are not marked idle when OpenCode is killed, so ignore ones that stopped changing. */
const STALE = 10 * 60_000;

const BUSY = `SELECT id, parent_id, directory, model, time_busy FROM session_v2
  WHERE time_busy IS NOT NULL AND time_busy > COALESCE(time_idle, 0) AND MAX(time_updated, time_busy) > ?`;
const LAST_MESSAGE = `SELECT id, json_extract(data, '$.model.id') AS model FROM session_message
  WHERE session_id = ? AND type = 'assistant' ORDER BY seq DESC LIMIT 1`;
const LAST_PART = `SELECT type, json_extract(data, '$.name') AS tool, json_extract(data, '$.state.status') AS status
  FROM session_part WHERE session_id = ? AND message_id = ? ORDER BY ordinal DESC LIMIT 1`;

/** OpenCode 2 keeps all sessions in one SQLite database, opened read-only here. */
export class OpenCodeSource implements Source {
  id = "opencode";
  #db: ReadOnlyDb;

  constructor(root = join(process.env.XDG_DATA_HOME || join(home, ".local", "share"), "opencode")) {
    this.#db = new ReadOnlyDb(join(root, "opencode.db"));
  }

  poll(now: number): AgentSession[] {
    if (!this.#db.open() || !this.#db.hasTable("session_v2")) return [];
    const busy = this.#db.all(BUSY, now - STALE);
    const ids = new Set(busy.map((s) => s.id));
    return busy
      .filter((s) => !s.parent_id || !ids.has(s.parent_id))
      .map((s) => {
        const message = this.#db.all(LAST_MESSAGE, s.id)[0];
        const part = message && this.#db.all(LAST_PART, s.id, message.id)[0];
        const inTool = part?.type === "tool" && part.status !== "completed" && part.status !== "error";
        return {
          id: `opencode:${s.id}`,
          source: this.id,
          agent: "opencode",
          activity: inTool ? toolActivity(String(part.tool ?? "")) : "thinking",
          model: message?.model ?? sessionModel(s.model),
          startedAt: Number(s.time_busy),
          subagents: busy.filter((child) => child.parent_id === s.id).length,
          cwd: s.directory || undefined,
          project: s.directory ? basename(s.directory) : undefined,
        };
      });
  }

  close(): void {
    this.#db.close();
  }
}

function sessionModel(json: unknown): string | undefined {
  try {
    return JSON.parse(String(json)).id;
  } catch {
    return undefined;
  }
}
