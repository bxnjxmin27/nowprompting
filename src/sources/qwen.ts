import { basename, join } from "node:path";
import { home } from "../paths.ts";
import { list, processMatches, readJson } from "./files.ts";
import { begin, finish, type Log, LogSource, resume } from "./logs.ts";

/**
 * Qwen Code logs every chat to ~/.qwen/projects/<folder>/chats. The interactive program also keeps a small file per running
 * process in ~/.qwen/sessions, which tells us when it was killed in the middle of a turn.
 */
export class QwenSource extends LogSource {
  id = "qwen";
  agent = "qwen";
  #root: string;

  constructor(root = process.env.QWEN_HOME || join(home, ".qwen")) {
    super();
    this.#root = root;
  }

  protected files(): string[] {
    const alive = new Map<string, boolean>();
    for (const name of list(join(this.#root, "sessions"))) {
      const info = name.endsWith(".json") ? readJson(join(this.#root, "sessions", name)) : undefined;
      if (info) alive.set(info.sessionId, alive.get(info.sessionId) || processMatches(info.pid, info.procStart));
    }
    const projects = join(this.#root, "projects");
    return list(projects).flatMap((project) => {
      const chats = join(projects, project, "chats");
      return list(chats).filter((name) => name.endsWith(".jsonl") && alive.get(basename(name, ".jsonl")) !== false).map((name) => join(chats, name));
    });
  }

  protected open(file: string) {
    return { id: basename(file, ".jsonl") };
  }

  protected apply(log: Log, line: Record<string, any>): void {
    const time = Date.parse(line.timestamp) || 0;
    if (typeof line.cwd === "string") log.cwd = line.cwd;
    const parts: any[] = Array.isArray(line.message?.parts) ? line.message.parts : [];
    if (line.type === "user") {
      if (line.subtype === "mid_turn_user_message") resume(log, time);
      else begin(log, time);
    } else if (line.type === "assistant") {
      if (typeof line.model === "string") log.model = line.model;
      const calls = parts.flatMap((p) => (p?.functionCall ? [p.functionCall] : []));
      if (!calls.length) return finish(log);
      resume(log, time);
      for (const call of calls) log.open.set(String(call.id), String(call.name));
    } else if (line.type === "tool_result") {
      resume(log, time);
      for (const part of parts) if (part?.functionResponse) log.open.delete(String(part.functionResponse.id));
    } else if (line.type === "system" && line.subtype === "turn_result") finish(log);
  }
}
