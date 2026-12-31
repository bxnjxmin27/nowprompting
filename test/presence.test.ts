import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { test } from "node:test";
import { AGENTS, modelName, toolActivity } from "../src/agents.ts";
import { DEFAULTS, parseConfig, parseValue } from "../src/config.ts";
import { home } from "../src/paths.ts";
import { Presence } from "../src/presence.ts";
import { mergeSessions, pickSession } from "../src/select.ts";
import type { AgentSession } from "../src/types.ts";
import { config, session } from "./helpers.ts";

test("model names are readable", () => {
  const names = {
    "claude-opus-5-6": "Opus 5.6",
    "claude-sonnet-5-6[1m]": "Sonnet 5.6",
    "claude-opus-4-5-20251101": "Opus 4.5",
    "us.anthropic.claude-haiku-5-5": "Haiku 5.5",
    "claude-fable-5": "Fable 5",
    "gpt-6.1-sol": "GPT-6.1 Sol",
    "gemini-helium": "Gemini Helium",
    "opencode-go/deepseek-v4.1-flash": "DeepSeek v4.1 Flash",
  };
  for (const [id, name] of Object.entries(names)) assert.equal(modelName(id), name);
});

test("tool names map to activities", () => {
  const cases = {
    Bash: "running", shell: "running", exec_command: "running", write_stdin: "running", mcp__clipaxtpc__status: "running", "": "running",
    Edit: "writing", Write: "writing", apply_patch: "writing", file_change: "writing", NotebookEdit: "writing",
    Read: "reading", Grep: "reading", glob: "reading", ToolSearch: "reading", file_search: "reading",
    WebSearch: "browsing", web_search: "browsing", webfetch: "browsing", mcp__browse__execute: "browsing",
    AskUserQuestion: "waiting", question: "waiting", ask_user_question: "waiting", AskQuestion: "waiting", TodoWrite: "thinking",
    StrReplace: "writing", replace_file_content: "writing", write_to_file: "writing", run_shell_command: "running", list_directory: "reading", view_file: "reading",
  };
  for (const [tool, activity] of Object.entries(cases)) assert.equal(toolActivity(tool), activity, tool);
});

test("nothing identifying is shared by default", () => {
  const activity = new Presence().update([session()], config(), 5000)!;
  assert.doesNotMatch(JSON.stringify(activity), /secret|work/);
  assert.equal(activity.details, "Claude Code · Opus 5.6");
  assert.equal(activity.state, "Thinking");
  assert.equal(activity.assets.large_text, "Claude Code in T3 Code");
  assert.deepEqual(activity.timestamps, { start: 1000 });
});

test("settings change what is shown", () => {
  const show = (changes: Parameters<typeof config>[0]) => new Presence().update([session({ subagents: 2 }), session({ id: "b", startedAt: 1 })], config(changes), 5000)!;
  assert.equal(show({}).state, "Thinking · +3 agents");
  assert.equal(show({ showSubagents: false }).state, "Thinking · +1 agent");
  assert.equal(show({ showProject: true }).state, "Thinking in secret-client · +3 agents");
  assert.equal(show({ showModel: false }).details, "Claude Code");
  assert.equal(show({ showHost: false }).assets.large_text, "Claude Code");
  assert.equal(show({ showElapsed: false }).timestamps, undefined);
  assert.equal(show({ showButton: false }).buttons, undefined);
  assert.equal(show({ paused: true }), undefined);
});

test("texts stay within Discord's limit", () => {
  const activity = new Presence().update([session({ project: "x".repeat(300) })], config({ showProject: true }), 5000)!;
  assert.equal(activity.state.length, 128);
});

test("finished is shown for a moment, then nothing", () => {
  const presence = new Presence();
  presence.update([session()], config(), 0);
  assert.equal(presence.update([], config(), 1000)!.state, "Just finished");
  assert.equal(presence.update([], config(), 45_000)!.state, "Just finished");
  assert.equal(presence.update([], config(), 46_000), undefined);
  assert.equal(presence.update([], config(), 47_000), undefined);
});

test("a session that becomes ignored vanishes at once", () => {
  const presence = new Presence();
  presence.update([session()], config(), 0);
  assert.equal(presence.update([], config({ ignore: ["/work"] }), 1000), undefined);
});

test("the latest request is shown, then the one still working", () => {
  const presence = new Presence();
  const long = session({ id: "long", startedAt: 1000 });
  const chat = session({ id: "chat", startedAt: 2000, agent: "antigravity", model: "gemini-helium" });
  const show = (sessions: Parameters<typeof mergeSessions>[0], now: number) => {
    const { details, state } = presence.update(sessions, config(), now)!;
    return `${details} | ${state}`;
  };
  assert.equal(show([long], 1000), "Claude Code · Opus 5.6 | Thinking");
  assert.equal(show([long, chat], 2000), "Antigravity · Gemini Helium | Thinking · +1 agent");
  assert.equal(show([long], 8000), "Antigravity · Gemini Helium | Just finished · +1 agent");
  assert.equal(show([long], 17_000), "Antigravity · Gemini Helium | Just finished · +1 agent");
  assert.equal(show([long], 18_000), "Claude Code · Opus 5.6 | Thinking");
  const next = session({ id: "next", startedAt: 19_000 });
  assert.equal(show([next], 19_000), "Claude Code · Opus 5.6 | Thinking", "a new request replaces the finished one at once");
  assert.equal(pickSession([]), undefined);
});

test("an agent inside T3 Code is counted once", () => {
  const t3 = session();
  const hosted = session({ id: "c", source: "claude-code", host: "t3code", cwd: "/elsewhere" });
  const sameFolder = session({ id: "o", source: "claude-code" });
  const separate = session({ id: "x", source: "claude-code", cwd: "/other" });
  assert.deepEqual(mergeSessions([t3, hosted, sameFolder, separate], config()).map((s) => s.id), ["t3code:1", "x"]);
  assert.deepEqual(mergeSessions([t3, hosted], config({ disabled: ["t3code"] })).map((s) => s.id), ["c"]);
});

test("ignored folders", () => {
  const visible = (cwd: string | undefined, ignore: string[]) => mergeSessions([session({ cwd })], config({ ignore })).length === 1;
  assert.equal(visible("/work/client", ["/work"]), false);
  assert.equal(visible("/work", ["/work/"]), false);
  assert.equal(visible("/workshop", ["/work"]), true);
  assert.equal(visible(`${home}/client/x`, ["~/client"]), false);
  assert.equal(visible(undefined, ["/work"]), false, "unknown folder stays hidden");
  assert.equal(visible(undefined, []), true);
});

test("agents that only record a folder slug", () => {
  const cursor = session({ id: "c", source: "cursor", agent: "cursor", cwd: undefined, folderSlug: "home-me-my-app" });
  const ids = (others: AgentSession[], ignore: string[] = []) => mergeSessions([cursor, ...others], config({ ignore })).map((s) => s.id);
  assert.deepEqual(ids([session({ agent: "cursor", cwd: "/home/me/my.app" })]), ["t3code:1"], "T3 Code shows it already");
  assert.deepEqual(ids([session({ agent: "cursor", cwd: "/home/me/other" })]), ["c", "t3code:1"]);
  assert.deepEqual(ids([], ["/home/me/other"]), ["c"]);
  assert.deepEqual(ids([], ["/home/me"]), []);
  assert.deepEqual(ids([], ["/home/me/my.app/"]), []);
});

test("every agent has all its images", () => {
  const shown = new Set(readdirSync(new URL("../assets/", import.meta.url)));
  for (const agent of [...Object.keys(AGENTS), "something-new"]) {
    const presence = new Presence();
    const images = (["thinking", "writing", "running", "reading", "browsing", "waiting"] as const).map((activity) => presence.update([session({ agent, activity })], config(), 1000)!.assets);
    images.push(presence.update([], config(), 1000)!.assets);
    for (const { large_image, small_image } of images) for (const url of [large_image, small_image]) if (url) assert.ok(shown.has(url.split("/").pop()!), url);
    assert.equal(images[0]!.small_image !== undefined, agent !== "something-new");
  }
});

test("broken settings are refused instead of falling back", () => {
  assert.deepEqual(parseConfig({}), DEFAULTS);
  assert.throws(() => parseConfig({ ignroe: ["/work"] }), /Unknown setting/);
  assert.throws(() => parseConfig({ ignore: "/work" }), /list/);
  assert.throws(() => parseConfig({ paused: "true" }), /boolean/);
  assert.equal(parseValue("paused", "on"), true);
  assert.deepEqual(parseValue("ignore", "/a, /b"), ["/a", "/b"]);
  assert.throws(() => parseValue("paused", "maybe"));
  assert.throws(() => parseValue("toString", "x"), /Unknown setting/);
});
