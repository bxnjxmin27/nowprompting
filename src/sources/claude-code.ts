import { statSync } from "node:fs";
import { basename, join } from "node:path";
import { toolActivity } from "../agents.ts";
import { JsonlTail } from "../jsonl.ts";
import { home } from "../paths.ts";
import type { Activity, AgentSession, Source } from "../types.ts";
import { list, processMatches, readJson } from "./files.ts";

interface Transcript {
  tail: JsonlTail;
  model?: string;
  /** Tool calls without a result yet: call id → tool name. */
  open: Map<string, string>;
}

/**
 * Claude Code keeps one small file per running process in ~/.claude/sessions, including whether it is busy.
 * The model and the current tool come from the session transcript.
 */
export class ClaudeCodeSource implements Source {
  id = "claude-code";
  #root: string;
  #transcripts = new Map<string, Transcript>();

  constructor(root = process.env.CLAUDE_CONFIG_DIR || join(home, ".claude")) {
    this.#root = root;
  }

  poll(): AgentSession[] {
    const sessions: AgentSession[] = [];
    const seen = new Set<string>();
    for (const file of list(join(this.#root, "sessions"))) {
      if (!file.endsWith(".json")) continue;
      const info = readJson(join(this.#root, "sessions", file));
      if (!info || typeof info.sessionId !== "string" || !processMatches(info.pid, info.procStart)) continue;
      const status = String(info.status ?? "");
      const waiting = /wait|input|permission/.test(status);
      if (status !== "busy" && !waiting) continue;
      const cwd = typeof info.cwd === "string" ? info.cwd : undefined;
      seen.add(info.sessionId);
      const log = this.#follow(info.sessionId, cwd);
      const tools = [...(log?.open.values() ?? [])];
      const activity: Activity = waiting ? "waiting" : tools.length ? toolActivity(tools.at(-1)!) : "thinking";
      sessions.push({
        id: `claude-code:${info.sessionId}`,
        source: this.id,
        agent: "claude",
        activity,
        model: log?.model,
        startedAt: Number(info.statusUpdatedAt ?? info.startedAt) || Date.now(),
        subagents: tools.filter((t) => t === "Agent" || t === "Task").length,
        cwd,
        host: info.entrypoint === "t3-code" ? "t3code" : undefined,
        project: cwd && basename(cwd),
      });
    }
    for (const id of this.#transcripts.keys()) if (!seen.has(id)) this.#transcripts.delete(id);
    return sessions;
  }

  #follow(sessionId: string, cwd?: string): Transcript | undefined {
    let log = this.#transcripts.get(sessionId);
    if (!log) {
      const file = this.#find(sessionId, cwd);
      if (!file) return undefined;
      log = { tail: new JsonlTail(file), open: new Map() };
      this.#transcripts.set(sessionId, log);
    }
    let lines: Record<string, any>[];
    try {
      lines = log.tail.read();
    } catch {
      this.#transcripts.delete(sessionId);
      return undefined;
    }
    for (const line of lines) {
      if (line.isSidechain) continue;
      const content = line.message?.content;
      if (line.type === "assistant") {
        const model = line.message?.model;
        if (typeof model === "string" && !model.startsWith("<")) log.model = model;
        if (Array.isArray(content)) for (const c of content) if (c?.type === "tool_use") log.open.set(c.id, String(c.name));
      } else if (line.type === "user") {
        const results = Array.isArray(content) ? content.filter((c) => c?.type === "tool_result") : [];
        for (const c of results) log.open.delete(c.tool_use_id);
        // A new prompt: whatever was still open belongs to an aborted turn.
        if (!results.length && !line.isMeta) log.open.clear();
      }
    }
    return log;
  }

  #find(sessionId: string, cwd?: string): string | undefined {
    const projects = join(this.#root, "projects");
    const guess = cwd ? [cwd.replace(/[^a-zA-Z0-9]/g, "-")] : [];
    for (const folder of [...guess, ...list(projects)]) {
      const file = join(projects, folder, `${sessionId}.jsonl`);
      if (statSync(file, { throwIfNoEntry: false })?.isFile()) return file;
    }
    return undefined;
  }
}
