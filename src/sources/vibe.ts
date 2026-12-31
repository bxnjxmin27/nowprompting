import { basename, dirname, join } from "node:path";
import { JsonlTail } from "../jsonl.ts";
import { home } from "../paths.ts";
import { list, processMatches, readJson } from "./files.ts";
import { finish, type Log, LogSource } from "./logs.ts";

/**
 * Mistral Vibe 3 marks open sessions in logs/session/active and journals each one in logs/session/unified/<session>/journal.
 * A journal is split into numbered files, the newest one is written to.
 */
export class VibeSource extends LogSource {
  id = "vibe";
  agent = "vibe";
  #root: string;

  constructor(root = process.env.VIBE_HOME || join(home, ".vibe")) {
    super();
    this.#root = join(root, "logs", "session");
  }

  protected files(): string[] {
    const active = join(this.#root, "active");
    return list(active).flatMap((name) => {
      const lock = name.endsWith(".lock.json") ? readJson(join(active, name)) : undefined;
      if (typeof lock?.session_id !== "string" || !processMatches(lock.process_id, undefined)) return [];
      return segments(join(this.#root, "unified", lock.session_id, "journal")).slice(-1);
    });
  }

  protected open(file: string) {
    const meta = readJson(join(file, "..", "..", "meta.json"));
    if (typeof meta?.session_id !== "string") return undefined;
    const log: Log = {
      id: meta.session_id,
      parent: meta.parent_session_id ?? undefined,
      cwd: meta.environment?.working_directory,
      model: meta.config?.model_name,
      running: false,
      startedAt: 0,
      open: new Map(),
    };
    // A new segment can start in the middle of a turn.
    const before = segments(dirname(file)).filter((f) => basename(f) < basename(file)).at(-1);
    if (before) for (const line of new JsonlTail(before).read()) this.apply(log, line);
    return log;
  }

  protected apply(log: Log, line: Record<string, any>): void {
    const payload = line.payload ?? {};
    if (line.type === "projection_delta") {
      const changes: any[] = Array.isArray(payload.delta) ? payload.delta : [];
      const turn = changes.findLast((d) => d?.op === "set_envelope")?.state?.latestTurn;
      if (!turn) return;
      if (turn.status !== "in_progress") return finish(log);
      log.running = true;
      log.startedAt = Number(turn.startedAt) || log.startedAt;
    } else if (line.type === "action_intent" && payload.kind === "tool") {
      // "file_system.bash" → "bash"
      log.open.set(String(payload.action_id), String(payload.request?.call?.name).split(".").pop()!);
    } else if (line.type === "action_result") log.open.delete(String(payload.action_id));
    else if (line.type === "callback_registered") log.waiting = true;
    else if (line.type === "callback_resolved") log.waiting = false;
  }
}

const segments = (journal: string): string[] => list(journal).filter((f) => f.endsWith(".jsonl")).sort().map((f) => join(journal, f));
