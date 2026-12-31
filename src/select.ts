import { sep } from "node:path";
import type { Config } from "./config.ts";
import { home } from "./paths.ts";
import type { AgentSession } from "./types.ts";

/** Drops ignored folders and agents that two sources both see. */
export function mergeSessions(sessions: AgentSession[], config: Pick<Config, "ignore" | "disabled">): AgentSession[] {
  const visible = sessions.filter((s) => !config.disabled.includes(s.source) && !isIgnored(s, config.ignore));
  const hosted = visible.filter((s) => s.source === "t3code");
  return visible.filter((s) => {
    if (s.source === "t3code") return true;
    if (s.host && !config.disabled.includes(s.host)) return false;
    return !hosted.some((h) => h.agent === s.agent && (s.folderSlug ? slug(h.cwd ?? "") === slug(s.folderSlug) : h.cwd === s.cwd));
  });
}

function isIgnored({ cwd, folderSlug }: AgentSession, ignore: string[]): boolean {
  if (!ignore.length) return false;
  if (!cwd && !folderSlug) return true; // cannot tell, so stay quiet
  return ignore.some((folder) => {
    const base = folder.replace(/^~(?=$|[\\/])/, home).replace(/[\\/]+$/, "");
    // A slug cannot be turned back into a path: "~/work" also hides "~/work-old" here, which is the safe side.
    if (!cwd) return `${slug(folderSlug!)}-`.startsWith(`${slug(base)}-`);
    return cwd === base || cwd.startsWith(base + sep) || cwd.startsWith(`${base}/`);
  });
}

const slug = (path: string): string => path.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

/** The session to show: the latest request, because that is what the user is doing right now. */
export function pickSession(sessions: AgentSession[]): AgentSession | undefined {
  return sessions.toSorted((a, b) => b.startedAt - a.startedAt)[0];
}
