/** What an agent is doing right now. Deliberately coarse: this is all Discord ever learns. */
export type Activity = "thinking" | "writing" | "running" | "reading" | "browsing" | "waiting";

export interface AgentSession {
  /** Unique across all sources, stable while the agent works on one request. */
  id: string;
  /** Where we found it: the id of the source, for example "t3code" or "claude-code". */
  source: string;
  /** Which agent it is, a key of AGENTS in agents.ts. */
  agent: string;
  activity: Activity;
  model?: string;
  /** Epoch ms. */
  startedAt: number;
  /** Running subagents of this session. */
  subagents: number;
  /** Working directory. Used for de-duplication and `ignore`, never sent anywhere. */
  cwd?: string;
  /** For agents that only record the folder with every special character replaced: "home-me-my-app". */
  folderSlug?: string;
  /** Id of the source of the app that started this agent. That source reports it too, with more detail. */
  host?: string;
  /** Folder or project name. Only shown when `showProject` is on. */
  project?: string;
}

export interface Source {
  id: string;
  /** Sessions that are working (or waiting for the user) right now. Must not write anything. */
  poll(now: number): AgentSession[];
  close?(): void;
}
