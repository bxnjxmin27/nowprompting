import { sep } from "node:path";
import type { Config } from "./config.ts";
import { home } from "./paths.ts";
import type { AgentSession } from "./types.ts";

/** Drops ignored folders and agents that two sources both see. */
export function mergeSessions(sessions: AgentSession[], config: Pick<Config, "ignore" | "disabled">): AgentSession[] {
  const visible = sessions.filter((s) => !config.disabled.includes(s.source) && !isIgnored(s.cwd, config.ignore));
  const hosted = new Set(visible.filter((s) => s.source === "t3code").map((s) => `${s.agent}\0${s.cwd}`));
  return visible.filter((s) => {
    if (s.source === "t3code") return true;
    if (s.host && !config.disabled.includes(s.host)) return false;
    return !hosted.has(`${s.agent}\0${s.cwd}`);
  });
}

function isIgnored(cwd: string | undefined, ignore: string[]): boolean {
  if (!ignore.length) return false;
  if (!cwd) return true; // cannot tell, so stay quiet
  return ignore.some((folder) => {
    const base = folder.replace(/^~(?=$|[\\/])/, home).replace(/[\\/]+$/, "");
    return cwd === base || cwd.startsWith(base + sep) || cwd.startsWith(`${base}/`);
  });
}

/** The session to show. Sticks to the current one while it works, otherwise the newest. */
export function pickSession(sessions: AgentSession[], currentId?: string): AgentSession | undefined {
  return sessions.find((s) => s.id === currentId) ?? sessions.toSorted((a, b) => b.startedAt - a.startedAt)[0];
}
