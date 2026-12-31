import type { Source } from "../types.ts";
import { AntigravitySource } from "./antigravity.ts";
import { ClaudeCodeSource } from "./claude-code.ts";
import { CodexSource } from "./codex.ts";
import { CursorSource } from "./cursor.ts";
import { OpenCodeSource } from "./opencode.ts";
import { QwenSource } from "./qwen.ts";
import { T3CodeSource } from "./t3code.ts";
import { VibeSource } from "./vibe.ts";

/** To support another agent, write a Source and add it here. */
export const createSources = (): Source[] => [
  new T3CodeSource(),
  new ClaudeCodeSource(),
  new CodexSource(),
  new OpenCodeSource(),
  new AntigravitySource(),
  new CursorSource(),
  new QwenSource(),
  new VibeSource(),
];
