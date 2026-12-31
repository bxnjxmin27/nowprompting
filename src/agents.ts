import type { Activity } from "./types.ts";

/** Known agents. `art` is the file prefix in assets/. */
export const AGENTS: Record<string, { name: string; art: string }> = {
  claude: { name: "Claude Code", art: "claude" },
  codex: { name: "Codex", art: "codex" },
  opencode: { name: "OpenCode", art: "opencode" },
  antigravity: { name: "Antigravity", art: "antigravity" },
  cursor: { name: "Cursor", art: "cursor" },
  vibe: { name: "Mistral Vibe", art: "vibe" },
  qwen: { name: "Qwen Code", art: "qwen" },
  grok: { name: "Grok", art: "grok" },
  gemini: { name: "Gemini CLI", art: "gemini" },
};

export function agentInfo(agent: string): { name: string; art: string } {
  return AGENTS[agent] ?? { name: titleCase(agent), art: "agent" };
}

const TOOL_ACTIVITY: [Activity, RegExp][] = [
  ["waiting", /^(ask_?user_?question|ask_?question|ask_user|exit_?plan_?mode|question|request_user_input)$/],
  ["thinking", /todo|update_plan|update_steps/],
  ["browsing", /web|browse|chrome|playwright|fetch/],
  ["writing", /edit|write(?!_stdin)|patch|file_change|create_file|replace|delete_file/],
  ["reading", /^(read|glob|grep|ls|list|lsp|view|cat|find|tool_?search|codebase_search|file_search|view_image)|(^|_)(read|search|list)(_|$)/],
  ["running", /bash|shell|exec|command|terminal|powershell|stdin|execute/],
];

/** Maps a tool name to an activity. Only the name is looked at, never the arguments. */
export function toolActivity(tool: string): Activity {
  const name = tool.toLowerCase();
  for (const [activity, pattern] of TOOL_ACTIVITY) if (pattern.test(name)) return activity;
  return "running";
}

const WORDS: Record<string, string> = {
  gpt: "GPT", glm: "GLM", deepseek: "DeepSeek", qwen: "Qwen", kimi: "Kimi", minimax: "MiniMax", ai: "AI", oss: "OSS",
};

function titleCase(text: string): string {
  return text
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((w) => WORDS[w.toLowerCase()] ?? (/^v?\d/.test(w) ? w : w[0]!.toUpperCase() + w.slice(1)))
    .join(" ");
}

/** "claude-opus-5-6" → "Opus 5.6", "opencode-go/deepseek-v4.1-flash" → "DeepSeek v4.1 Flash". */
export function modelName(id: string): string {
  let name = id.split("/").pop()!.replace(/\[.*?\]$/, "").replace(/[-@]\d{8}$/, "").replace(/-latest$/, "");
  name = name.replace(/^(?:[a-z]+\.)*(?:anthropic\.)?claude-/, "");
  name = name.replace(/(?<=^|-)(\d{1,2})-(\d{1,2})(?=-|$)/, "$1.$2");
  return titleCase(name).replace(/^GPT (?=\d)/, "GPT-").slice(0, 48);
}
