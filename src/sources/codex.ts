import { join } from "node:path";
import { firstLine } from "../jsonl.ts";
import { home } from "../paths.ts";
import { list } from "./files.ts";
import { begin, finish, type Log, LogSource, resume } from "./logs.ts";

/** Codex CLI, IDE extension and desktop app all append to ~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl. */
export class CodexSource extends LogSource {
  id = "codex";
  agent = "codex";
  #root: string;

  constructor(root = process.env.CODEX_HOME || join(home, ".codex")) {
    super();
    this.#root = join(root, "sessions");
  }

  /** Resumed sessions keep writing to their original day folder, so look back a month. */
  protected files(): string[] {
    const root = this.#root;
    const days = list(root).flatMap((y) => list(join(root, y)).flatMap((m) => list(join(root, y, m)).map((d) => join(root, y, m, d))));
    return days.sort().slice(-31).flatMap((day) => list(day).filter((name) => name.endsWith(".jsonl")).map((name) => join(day, name)));
  }

  protected open(file: string) {
    const meta = firstLine(file)?.payload;
    if (!meta?.id) return undefined;
    return {
      id: String(meta.id),
      parent: meta.parent_thread_id ?? meta.source?.subagent?.thread_spawn?.parent_thread_id,
      cwd: typeof meta.cwd === "string" ? meta.cwd : undefined,
      host: /t3/i.test(String(meta.originator ?? "")) ? "t3code" : undefined,
    };
  }

  protected apply(log: Log, line: Record<string, any>): void {
    const payload = line.payload ?? {};
    const time = Date.parse(line.timestamp) || 0;
    if (line.type === "turn_context") {
      if (typeof payload.model === "string") log.model = payload.model;
      if (typeof payload.cwd === "string") log.cwd = payload.cwd;
    } else if (line.type === "event_msg") {
      if (payload.type === "task_started" || payload.type === "turn_started") begin(log, time);
      else if (["task_complete", "turn_complete", "turn_aborted"].includes(payload.type)) finish(log);
    } else if (line.type === "response_item") {
      if (!log.startedAt) resume(log, time);
      if ((payload.type === "function_call" || payload.type === "custom_tool_call") && payload.call_id) log.open.set(payload.call_id, String(payload.name));
      else if (payload.type === "function_call_output" || payload.type === "custom_tool_call_output") log.open.delete(payload.call_id);
    }
  }
}
