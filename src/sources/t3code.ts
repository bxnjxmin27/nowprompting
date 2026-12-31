import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { toolActivity } from "../agents.ts";
import { home } from "../paths.ts";
import type { Activity, AgentSession, Source } from "../types.ts";
import { processAlive } from "./files.ts";
import { ReadOnlyDb } from "./sqlite.ts";

const P = "orchestration_v2_projection_";
// Repeats the condition of T3 Code's partial index, so SQLite can use it instead of scanning every run.
const RUNS = `SELECT r.run_id, r.thread_id, r.provider, r.status,
    json_extract(r.payload_json, '$.modelSelection.model') AS model,
    COALESCE(json_extract(r.payload_json, '$.startedAt'), r.requested_at) AS started,
    json_extract(t.payload_json, '$.worktreePath') AS worktree, p.workspace_root AS root, p.title AS project
  FROM ${P}runs r
  LEFT JOIN ${P}threads t ON t.thread_id = r.thread_id
  LEFT JOIN projection_projects p ON p.project_id = t.project_id
  WHERE r.status IN ('queued', 'preparing', 'starting', 'running', 'waiting') AND r.status <> 'queued'`;
const LAST_ITEM = `SELECT type, status, json_extract(payload_json, '$.toolName') AS tool
  FROM ${P}turn_items WHERE run_id = ? AND type <> 'todo_list' ORDER BY ordinal DESC LIMIT 1`;
const PENDING = `SELECT 1 FROM ${P}runtime_requests WHERE thread_id = ? AND status = 'pending' LIMIT 1`;
const SUBAGENTS = `SELECT child_thread_id AS child FROM ${P}subagents
  WHERE thread_id = ? AND status IN ('pending', 'preparing', 'starting', 'running', 'waiting')`;

const scratch = /[\\/]\.t3[\\/]scratch[\\/]/;
const PROVIDERS: Record<string, string> = { claudeAgent: "claude", acpRegistry_mistral_vibe: "vibe", acpRegistry_qwen_code: "qwen" };

/** T3 Code runs many agents and stores its state in SQLite, which is opened read-only here. */
export class T3CodeSource implements Source {
  id = "t3code";
  #userdata: string;
  #db: ReadOnlyDb;

  constructor(root = process.env.T3CODE_HOME || join(home, ".t3")) {
    this.#userdata = join(root, "userdata");
    this.#db = new ReadOnlyDb(join(this.#userdata, "statev2.sqlite"));
  }

  poll(now: number): AgentSession[] {
    // Runs stay "running" in the database when T3 Code is closed or crashes.
    if (!this.#serverRunning() || !this.#db.open()) return [];
    const runs = this.#db.all(RUNS);
    const children = new Map(runs.map((r) => [r.thread_id, this.#db.all(SUBAGENTS, r.thread_id)]));
    const delegated = new Set([...children.values()].flat().map((c) => c.child));
    return runs
      .filter((r) => !delegated.has(r.thread_id))
      .map((r) => {
        const cwd: string | undefined = r.worktree || r.root || undefined;
        return {
          id: `t3code:${r.run_id}`,
          source: this.id,
          agent: PROVIDERS[r.provider] ?? String(r.provider).replace(/^acpRegistry_/, "").toLowerCase(),
          activity: this.#activity(r),
          model: r.model ?? undefined,
          startedAt: Date.parse(r.started) || now,
          subagents: children.get(r.thread_id)!.length,
          cwd,
          // Threads without a project live in a scratch folder named after the prompt. Never show that.
          project: scratch.test(cwd ?? "") ? undefined : r.project || (cwd && basename(cwd)) || undefined,
        };
      });
  }

  close(): void {
    this.#db.close();
  }

  #activity(run: Record<string, any>): Activity {
    if (run.status === "waiting" || this.#db.all(PENDING, run.thread_id).length) return "waiting";
    const item = this.#db.all(LAST_ITEM, run.run_id)[0];
    if (!item) return "thinking";
    if (/_request$/.test(item.type) && item.status !== "completed" && item.type !== "run_interrupt_request") return "waiting";
    if (item.status !== "running" && item.status !== "pending") return "thinking";
    if (item.type === "dynamic_tool") return toolActivity(String(item.tool ?? ""));
    if (["command_execution", "file_change", "web_search", "file_search"].includes(item.type)) return toolActivity(item.type);
    return "thinking";
  }

  #serverRunning(): boolean {
    try {
      return processAlive(JSON.parse(readFileSync(join(this.#userdata, "server-runtime.json"), "utf8")).pid);
    } catch {
      return false;
    }
  }
}
