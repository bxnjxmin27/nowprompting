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
  assets: { large_image: string; large_text: string };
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
/** How long "Just finished" stays up. */
const DONE_MS = 45_000;

/** Turns the working sessions into what Discord shows, or undefined for nothing. */
export class Presence {
  #current?: AgentSession;
  #doneAt?: number;

  update(sessions: AgentSession[], config: Config, now: number): DiscordActivity | undefined {
    if (config.paused) {
      this.#current = undefined;
      return undefined;
    }
    const session = pickSession(sessions, this.#current?.id);
    if (session) {
      this.#current = session;
      this.#doneAt = undefined;
      return build(session, session.activity, sessions.length - 1, config);
    }
    if (!this.#current) return undefined;
    // Settings may have changed since, so an ignored or switched-off session must not linger as "finished".
    this.#doneAt ??= now;
    if (now - this.#doneAt < DONE_MS && mergeSessions([this.#current], config).length)
      return build({ ...this.#current, subagents: 0 }, "done", 0, config);
    this.#current = undefined;
    this.#doneAt = undefined;
    return undefined;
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
  if (config.showElapsed && activity !== "done") result.timestamps = { start: session.startedAt };
  if (config.showButton) result.buttons = [{ label: "What is this?", url: HOMEPAGE }];
  return result;
}

/** Discord rejects texts over 128 characters. */
function clip(text: string): string {
  const chars = [...text.replace(/\s+/g, " ")];
  return chars.length > 128 ? `${chars.slice(0, 127).join("")}…` : chars.join("");
}
