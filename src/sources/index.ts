import type { Source } from "../types.ts";
import { ClaudeCodeSource } from "./claude-code.ts";
import { CodexSource } from "./codex.ts";
import { OpenCodeSource } from "./opencode.ts";
import { T3CodeSource } from "./t3code.ts";

/** To support another agent, write a Source and add it here. */
export const createSources = (): Source[] => [new T3CodeSource(), new ClaudeCodeSource(), new CodexSource(), new OpenCodeSource()];
