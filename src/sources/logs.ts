import { statSync } from "node:fs";
import { basename } from "node:path";
import { toolActivity } from "../agents.ts";
import { JsonlTail } from "../jsonl.ts";
import type { AgentSession, Source } from "../types.ts";

/** A turn whose log has been silent this long is treated as dead (killed terminal, crash). */
export const STALE = 10 * 60_000;
const RESCAN = 2000;

/** What we remember about one session log while following it. */
export interface Log {
  id: string;
  parent?: string;
  cwd?: string;
  folderSlug?: string;
  host?: string;
  model?: string;
  running: boolean;
  /** The agent asked something and waits for the answer. */
  waiting?: boolean;
  /** The agent has replied something in this turn. */
  answered?: boolean;
  /** Start of the current request in epoch ms, 0 when not known. */
  startedAt: number;
  /** Tool calls without a result yet: call id → tool name. */
  open: Map<string, string>;
}

/** Base for agents that append what they do to one JSONL file per session. */
export abstract class LogSource implements Source {
  abstract id: string;
  abstract agent: string;
  #logs = new Map<string, { log: Log; tail: JsonlTail }>();
  #files: string[] = [];
  #scannedAt = -Infinity;

  /** Log files that may belong to a working agent. Silent ones are filtered out afterwards. */
  protected abstract files(now: number): string[];
  /** Called once per file, before its first line is applied. Undefined: not ready yet, or not a session. */
  protected abstract open(file: string): Partial<Log> & { id: string } | undefined;
  /** Updates `log` with one line of the file. `at` is when the file was last written. */
  protected abstract apply(log: Log, line: Record<string, any>, at: number): void;
  /** Called for a running log after its new lines, to add what the lines do not say. */
  protected settle(_log: Log, _silentMs: number): void {}

  poll(now: number): AgentSession[] {
    if (now - this.#scannedAt >= RESCAN) {
      this.#files = this.files(now).filter((f) => now - modified(f) <= STALE);
      this.#scannedAt = now;
      for (const file of this.#logs.keys()) if (!this.#files.includes(file)) this.#logs.delete(file);
    }
    const running = this.#files.flatMap((file) => {
      try {
        const log = this.#follow(file, now);
        return log?.running ? [log] : [];
      } catch {
        this.#logs.delete(file);
        return [];
      }
    });
    const ids = new Set(running.map((l) => l.id));
    return running
      .filter((l) => !l.parent || !ids.has(l.parent))
      .map((l) => {
        const tool = [...l.open.values()].at(-1);
        return {
          id: `${this.id}:${l.id}`,
          source: this.id,
          agent: this.agent,
          activity: l.waiting ? "waiting" : tool ? toolActivity(tool) : "thinking",
          model: l.model,
          startedAt: l.startedAt || now,
          subagents: running.filter((child) => child.parent === l.id).length,
          cwd: l.cwd,
          ...(l.folderSlug && { folderSlug: l.folderSlug }),
          host: l.host,
          project: l.cwd && basename(l.cwd),
        };
      });
  }

  #follow(file: string, now: number): Log | undefined {
    const at = modified(file);
    if (now - at > STALE) return undefined;
    let entry = this.#logs.get(file);
    if (!entry) {
      const start = this.open(file);
      if (!start) return undefined;
      entry = { tail: new JsonlTail(file), log: { running: false, startedAt: 0, open: new Map(), ...start } };
      this.#logs.set(file, entry);
    }
    for (const line of entry.tail.read()) this.apply(entry.log, line, at);
    if (entry.log.running) this.settle(entry.log, now - at);
    return entry.log;
  }
}

function modified(file: string): number {
  return statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0;
}

/** A new request: whatever was still open belongs to an aborted turn. */
export function begin(log: Log, startedAt: number): void {
  log.running = true;
  log.waiting = false;
  log.answered = false;
  log.startedAt = startedAt;
  log.open.clear();
}

export function finish(log: Log): void {
  log.running = false;
  log.waiting = false;
  log.open.clear();
}

/** Work is being logged but the start of the turn is further back than we read. */
export function resume(log: Log, at: number): void {
  if (!log.running) begin(log, at);
}
