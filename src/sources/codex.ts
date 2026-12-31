import { statSync } from "node:fs";
import { basename, join } from "node:path";
import { toolActivity } from "../agents.ts";
import { firstLine, JsonlTail } from "../jsonl.ts";
import { home } from "../paths.ts";
import type { Activity, AgentSession, Source } from "../types.ts";
import { list } from "./claude-code.ts";

/** A turn whose log has been silent this long is treated as dead (killed terminal, crash). */
const STALE = 10 * 60_000;
const RESCAN = 10_000;

interface Rollout {
  tail: JsonlTail;
  id: string;
  parent?: string;
  cwd?: string;
  host?: string;
  model?: string;
  running: boolean;
  startedAt: number;
  open: Map<string, string>;
}

/** Codex CLI, IDE extension and desktop app all append to ~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl. */
export class CodexSource implements Source {
  id = "codex";
  #root: string;
  #rollouts = new Map<string, Rollout>();
  #recent: string[] = [];
  #scannedAt = -Infinity;

  constructor(root = process.env.CODEX_HOME || join(home, ".codex")) {
    this.#root = root;
  }

  poll(now: number): AgentSession[] {
    if (now - this.#scannedAt >= RESCAN) {
      this.#recent = this.#scan(now);
      this.#scannedAt = now;
      for (const file of this.#rollouts.keys()) if (!this.#recent.includes(file)) this.#rollouts.delete(file);
    }
    const running: Rollout[] = [];
    for (const file of this.#recent) {
      try {
        if (now - statSync(file).mtimeMs > STALE) continue;
        const rollout = this.#follow(file);
        if (rollout?.running) running.push(rollout);
      } catch {
        this.#rollouts.delete(file);
      }
    }
    const ids = new Set(running.map((r) => r.id));
    return running
      .filter((r) => !r.parent || !ids.has(r.parent))
      .map((r) => {
        const tool = [...r.open.values()].at(-1);
        const activity: Activity = tool ? toolActivity(tool) : "thinking";
        return {
          id: `codex:${r.id}`,
          source: this.id,
          agent: "codex",
          activity,
          model: r.model,
          startedAt: r.startedAt || now,
          subagents: running.filter((child) => child.parent === r.id).length,
          cwd: r.cwd,
          host: r.host,
          project: r.cwd && basename(r.cwd),
        };
      });
  }

  /** Resumed sessions keep writing to their original day folder, so look back a month. */
  #scan(now: number): string[] {
    const files: string[] = [];
    const root = join(this.#root, "sessions");
    const days = list(root).flatMap((y) => list(join(root, y)).flatMap((m) => list(join(root, y, m)).map((d) => join(root, y, m, d))));
    for (const day of days.sort().slice(-31))
      for (const name of list(day)) {
        const file = join(day, name);
        if (name.endsWith(".jsonl") && now - (statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0) <= STALE) files.push(file);
      }
    return files;
  }

  #follow(file: string): Rollout | undefined {
    let rollout = this.#rollouts.get(file);
    if (!rollout) {
      const meta = firstLine(file)?.payload;
      if (!meta?.id) return undefined;
      rollout = {
        tail: new JsonlTail(file),
        id: String(meta.id),
        parent: meta.parent_thread_id ?? meta.source?.subagent?.thread_spawn?.parent_thread_id,
        cwd: typeof meta.cwd === "string" ? meta.cwd : undefined,
        host: /t3/i.test(String(meta.originator ?? "")) ? "t3code" : undefined,
        running: false,
        startedAt: 0,
        open: new Map(),
      };
      this.#rollouts.set(file, rollout);
    }
    for (const line of rollout.tail.read()) apply(rollout, line);
    return rollout;
  }
}

function apply(rollout: Rollout, line: Record<string, any>): void {
  const payload = line.payload ?? {};
  if (line.type === "turn_context") {
    if (typeof payload.model === "string") rollout.model = payload.model;
    if (typeof payload.cwd === "string") rollout.cwd = payload.cwd;
    return;
  }
  if (line.type === "event_msg") {
    if (payload.type === "task_started" || payload.type === "turn_started") {
      rollout.running = true;
      rollout.startedAt = Date.parse(line.timestamp) || 0;
      rollout.open.clear();
    } else if (["task_complete", "turn_complete", "turn_aborted"].includes(payload.type)) {
      rollout.running = false;
      rollout.open.clear();
    }
    return;
  }
  if (line.type !== "response_item") return;
  // Work is being logged but the start of the turn is further back than we read.
  if (!rollout.startedAt) {
    rollout.running = true;
    rollout.startedAt = Date.parse(line.timestamp) || 0;
  }
  if ((payload.type === "function_call" || payload.type === "custom_tool_call") && payload.call_id)
    rollout.open.set(payload.call_id, String(payload.name));
  else if (payload.type === "function_call_output" || payload.type === "custom_tool_call_output") rollout.open.delete(payload.call_id);
}
