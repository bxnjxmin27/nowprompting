import { basename, dirname, join } from "node:path";
import { home } from "../paths.ts";
import { list } from "./files.ts";
import { begin, finish, type Log, LogSource, resume } from "./logs.ts";

/** After an answer without a tool call and this much silence the turn is over, even if Cursor did not say so. */
const QUIET = 20_000;

/**
 * Cursor (editor and CLI) logs chats to ~/.cursor/projects/<folder>/agent-transcripts/<chat>/<chat>.jsonl, subagents to
 * a folder next to it. There are no times, no models and no tool results in it.
 */
export class CursorSource extends LogSource {
  id = "cursor";
  agent = "cursor";
  #root: string;

  constructor(root = process.env.CURSOR_DATA_DIR || join(home, ".cursor")) {
    super();
    this.#root = join(root, "projects");
  }

  protected files(): string[] {
    return list(this.#root).flatMap((project) => {
      const chats = join(this.#root, project, "agent-transcripts");
      return list(chats).flatMap((name) => {
        if (name.endsWith(".jsonl")) return [join(chats, name)];
        const agents = join(chats, name, "subagents");
        return [join(chats, name, `${name}.jsonl`), ...list(agents).filter((f) => f.endsWith(".jsonl")).map((f) => join(agents, f))];
      });
    });
  }

  protected open(file: string) {
    const [project, , ...rest] = file.slice(this.#root.length + 1).split(/[\\/]/);
    return { id: basename(file, ".jsonl"), parent: basename(dirname(file)) === "subagents" ? rest[0] : undefined, folderSlug: project };
  }

  protected apply(log: Log, line: Record<string, any>, at: number): void {
    if (line.type === "turn_ended") finish(log);
    else if (line.role === "user") begin(log, at);
    else if (line.role === "assistant") {
      resume(log, at);
      log.answered = true;
      log.open.clear();
      const content: any[] = Array.isArray(line.message?.content) ? line.message.content : [];
      content.forEach((c, i) => c?.type === "tool_use" && log.open.set(String(i), String(c.name)));
      log.waiting = [...log.open.values()].some((name) => name === "AskQuestion");
    }
  }

  protected settle(log: Log, silentMs: number): void {
    if (!log.open.size && log.answered && silentMs > QUIET) finish(log);
  }
}
