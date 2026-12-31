import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { DEFAULTS, type Config } from "../src/config.ts";
import type { AgentSession } from "../src/types.ts";

/** `release` runs before the folder is deleted. Windows refuses to delete open files. */
export function tempDir(t: TestContext, release?: () => void): string {
  const dir = mkdtempSync(join(tmpdir(), "nowprompting-"));
  t.after(() => {
    release?.();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  return dir;
}

export const config = (changes: Partial<Config> = {}): Config => ({ ...structuredClone(DEFAULTS), clientId: "123", ...changes });

export const session = (changes: Partial<AgentSession> = {}): AgentSession => ({
  id: "t3code:1",
  source: "t3code",
  agent: "claude",
  activity: "thinking",
  model: "claude-opus-5-6",
  startedAt: 1000,
  subagents: 0,
  cwd: "/work/secret-client",
  project: "secret-client",
  ...changes,
});
