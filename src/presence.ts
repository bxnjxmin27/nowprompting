import { agentInfo, modelName } from "./agents.ts";
import { HOMEPAGE, type Config } from "./config.ts";
import { mergeSessions, pickSession } from "./select.ts";
import type { Activity, AgentSession } from "./types.ts";

/** The part of Discord's activity object we use. */
export interface DiscordActivity {
  type: 0;
  status_display_type: 2;
  details: string;
  state: string;
  timestamps?: { start: number };
  assets: { large_image: string; large_text: string; small_image?: string; small_text?: string };
  buttons?: { label: string; url: string }[];
}

const LABEL: Record<Activity | "done", string> = {
  thinking: "Thinking",
  writing: "Writing code",
  running: "Running commands",
  reading: "Reading the code",
  browsing: "Browsing the web",
  waiting: "Waiting for a human",
  done: "Just finished",
};
const HOSTS: Record<string, string> = { t3code: "T3 Code" };
/** How long "Just finished" stays up, and how long when another agent is still working. */
const DONE_MS = 45_000;
const DONE_BUSY_MS = 10_000;

/** Turns the working sessions into what Discord shows, or undefined for nothing. */
export class Presence {
  #current?: AgentSession;
  #doneAt?: number;

  /** Id of the session that is shown. */
  get shown(): string | undefined {
    return this.#current?.id;
  }

  update(sessions: AgentSession[], config: Config, now: number): DiscordActivity | undefined {
    if (config.paused) {
      this.#current = undefined;
      this.#doneAt = undefined;
      return undefined;
    }
    const newest = pickSession(sessions);
    const last = this.#current;
    // The shown session ended and nothing newer started: say so, even if older ones still work.
    // It is checked against the settings again, so a session that just became ignored does not linger.
    if (last && !sessions.some((s) => s.id === last.id) && !(newest && newest.startedAt > last.startedAt) && mergeSessions([last], config).length) {
      this.#doneAt ??= now;
      if (now - this.#doneAt < (newest ? DONE_BUSY_MS : DONE_MS)) return build({ ...last, subagents: 0 }, "done", sessions.length, config);
    }
    this.#current = newest;
    this.#doneAt = undefined;
    return newest && build(newest, newest.activity, sessions.length - 1, config);
  }
}

function build(session: AgentSession, activity: Activity | "done", others: number, config: Config): DiscordActivity {
  const agent = agentInfo(session.agent);
  const host = config.showHost ? HOSTS[session.source] : undefined;
  let details = agent.name;
  if (config.showModel && session.model) details += ` · ${modelName(session.model)}`;
  let state = LABEL[activity];
  if (config.showProject && session.project) state += ` in ${session.project}`;
  const extra = others + (config.showSubagents ? session.subagents : 0);
  if (extra > 0) state += ` · +${extra} ${extra === 1 ? "agent" : "agents"}`;
  const result: DiscordActivity = {
    type: 0,
    status_display_type: 2,
    details: clip(details),
    state: clip(state),
    assets: { large_image: `${config.artUrl}/${agent.art}-${activity}.gif`, large_text: clip(host ? `${agent.name} in ${host}` : agent.name) },
  };
  if (agent.art !== "agent") Object.assign(result.assets, { small_image: `${config.artUrl}/logo-${agent.art}.png`, small_text: agent.name });
  if (config.showElapsed && activity !== "done") result.timestamps = { start: session.startedAt };
  if (config.showButton) result.buttons = [{ label: "What is this?", url: HOMEPAGE }];
  return result;
}

/** Discord rejects texts over 128 characters. */
function clip(text: string): string {
  const chars = [...text.replace(/\s+/g, " ")];
  return chars.length > 128 ? `${chars.slice(0, 127).join("")}…` : chars.join("");
}
