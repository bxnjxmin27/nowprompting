import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { JsonlTail } from "../src/jsonl.ts";
import { AntigravitySource } from "../src/sources/antigravity.ts";
import { ClaudeCodeSource } from "../src/sources/claude-code.ts";
import { CodexSource } from "../src/sources/codex.ts";
import { CursorSource } from "../src/sources/cursor.ts";
import { OpenCodeSource } from "../src/sources/opencode.ts";
import { QwenSource } from "../src/sources/qwen.ts";
import { T3CodeSource } from "../src/sources/t3code.ts";
import { VibeSource } from "../src/sources/vibe.ts";
import { tempDir } from "./helpers.ts";

const line = (value: unknown) => `${JSON.stringify(value)}\n`;
const DEAD_PID = 2 ** 30;

test("jsonl: incomplete lines wait, garbage is skipped, big files start at the end", (t) => {
  const file = join(tempDir(t), "log.jsonl");
  writeFileSync(file, `{"n":1}\nnot json\n{"n":`);
  const tail = new JsonlTail(file);
  assert.deepEqual(tail.read(), [{ n: 1 }]);
  appendFileSync(file, `"ü"}\n`);
  assert.deepEqual(tail.read(), [{ n: "ü" }]);
  assert.deepEqual(tail.read(), []);
  writeFileSync(file, `{"n":3}\n`);
  assert.deepEqual(tail.read(), [{ n: 3 }], "starts over when the file was replaced");
  writeFileSync(file, line({ pad: "x".repeat(600_000) }) + line({ n: 4 }));
  assert.deepEqual(new JsonlTail(file).read(), [{ n: 4 }]);
});

test("claude code", (t) => {
  const root = tempDir(t);
  const cwd = "/home/me/my.app";
  mkdirSync(join(root, "sessions"));
  mkdirSync(join(root, "projects", "-home-me-my-app"), { recursive: true });
  const log = join(root, "projects", "-home-me-my-app", "s1.jsonl");
  const info = (changes: object) =>
    writeFileSync(join(root, "sessions", "1.json"), JSON.stringify({ pid: process.pid, sessionId: "s1", cwd, status: "busy", statusUpdatedAt: 5000, ...changes }));
  const tool = (id: string, name: string) => line({ type: "assistant", message: { model: "claude-opus-5-6", content: [{ type: "tool_use", id, name, input: { command: "SECRET" } }] } });
  const result = (id: string) => line({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id }] } });
  const source = new ClaudeCodeSource(root);

  info({ status: "idle" });
  assert.deepEqual(source.poll(), []);
  info({ pid: DEAD_PID });
  assert.deepEqual(source.poll(), [], "left over from a crash");
  if (process.platform === "linux") {
    info({ procStart: "1" });
    assert.deepEqual(source.poll(), [], "pid was reused");
  }

  writeFileSync(log, line({ type: "user", message: { content: "SECRET" } }) + tool("a", "Edit"));
  info({});
  const [first] = source.poll();
  assert.deepEqual(first, {
    id: "claude-code:s1", source: "claude-code", agent: "claude", activity: "writing", model: "claude-opus-5-6",
    startedAt: 5000, subagents: 0, cwd, host: undefined, project: "my.app",
  });
  appendFileSync(log, result("a"));
  assert.equal(source.poll()[0]!.activity, "thinking");
  appendFileSync(log, tool("b", "Agent") + tool("c", "Agent"));
  assert.equal(source.poll()[0]!.subagents, 2);
  appendFileSync(log, line({ type: "user", message: { content: "new prompt after an abort" } }));
  assert.equal(source.poll()[0]!.subagents, 0);
  info({ status: "waiting" });
  assert.equal(source.poll()[0]!.activity, "waiting");
  info({ entrypoint: "t3-code" });
  assert.equal(source.poll()[0]!.host, "t3code");
  assert.deepEqual(new ClaudeCodeSource(join(root, "missing")).poll(), []);
});

test("codex", (t) => {
  const root = tempDir(t);
  const day = join(root, "sessions", "2026", "12", "31");
  mkdirSync(day, { recursive: true });
  const now = Date.now();
  const stamp = new Date(now - 3000).toISOString();
  const item = (type: string, payload: object) => line({ timestamp: stamp, type, payload });
  const file = join(day, "rollout-main.jsonl");
  writeFileSync(
    file,
    item("session_meta", { id: "main", cwd: "/work/app", originator: "codex_cli_rs", base_instructions: { text: "x".repeat(50_000) } }) +
      item("event_msg", { type: "task_started", turn_id: "1" }) +
      item("turn_context", { cwd: "/work/app", model: "gpt-6.1-sol" }) +
      item("response_item", { type: "function_call", name: "exec_command", call_id: "c1", arguments: "SECRET" }),
  );
  const source = new CodexSource(root);
  const [first] = source.poll(now);
  assert.deepEqual(first, {
    id: "codex:main", source: "codex", agent: "codex", activity: "running", model: "gpt-6.1-sol",
    startedAt: Date.parse(stamp), subagents: 0, cwd: "/work/app", host: undefined, project: "app",
  });
  appendFileSync(file, item("response_item", { type: "function_call_output", call_id: "c1", output: "SECRET" }));
  assert.equal(source.poll(now)[0]!.activity, "thinking");

  writeFileSync(join(day, "rollout-child.jsonl"), item("session_meta", { id: "child", parent_thread_id: "main", cwd: "/work/app" }) + item("event_msg", { type: "task_started" }));
  const withChild = source.poll(now + 3000);
  assert.equal(withChild.length, 1);
  assert.equal(withChild[0]!.subagents, 1);

  appendFileSync(file, item("event_msg", { type: "task_complete" }));
  assert.deepEqual(source.poll(now + 11_000).map((s) => s.id), ["codex:child"]);
  utimesSync(join(day, "rollout-child.jsonl"), 1, 1);
  assert.deepEqual(source.poll(now + 11_000), [], "silent for too long");
  assert.deepEqual(new CodexSource(join(root, "missing")).poll(now), []);
});

const schema = (name: string) => readFileSync(new URL(`./fixtures/${name}.sql`, import.meta.url), "utf8");

test("t3 code", (t) => {
  const open: { close(): void }[] = [];
  const root = tempDir(t, () => open.forEach((o) => o.close()));
  mkdirSync(join(root, "userdata"));
  const runtime = (pid: number) => writeFileSync(join(root, "userdata", "server-runtime.json"), JSON.stringify({ pid }));
  runtime(process.pid);
  const source = new T3CodeSource(root);
  open.push(source);
  assert.deepEqual(source.poll(0), [], "no database yet");
  const db = new DatabaseSync(join(root, "userdata", "statev2.sqlite"));
  open.push(db);
  db.exec(schema("t3code"));
  const P = "orchestration_v2_projection_";
  const started = "2026-12-31T12:00:00.000Z";
  db.prepare("INSERT INTO projection_projects VALUES ('p', 'My App', '/work/app')").run();
  const thread = (id: string, project: string | null, worktree: string | null) =>
    db.prepare(`INSERT INTO ${P}threads VALUES (?, ?, ?)`).run(id, project, JSON.stringify({ worktreePath: worktree, title: "SECRET" }));
  const run = (id: string, threadId: string, provider: string, status: string) =>
    db.prepare(`INSERT INTO ${P}runs VALUES (?, ?, ?, ?, ?, ?)`).run(id, threadId, provider, status, started, JSON.stringify({ modelSelection: { model: "claude-opus-5-6" }, startedAt: started }));
  let ordinal = 0;
  const item = (runId: string, type: string, status: string, toolName?: string) =>
    db.prepare(`INSERT INTO ${P}turn_items VALUES (?, ?, ?, ?, ?)`).run(runId, ++ordinal, type, status, JSON.stringify({ toolName, input: "SECRET" }));
  thread("t1", "p", null);
  run("done", "t1", "claudeAgent", "completed");
  run("queued", "t1", "claudeAgent", "queued");
  assert.deepEqual(source.poll(0), []);

  run("r1", "t1", "claudeAgent", "running");
  const [first] = source.poll(0);
  assert.deepEqual(first, {
    id: "t3code:r1", source: "t3code", agent: "claude", activity: "thinking", model: "claude-opus-5-6",
    startedAt: Date.parse(started), subagents: 0, cwd: "/work/app", project: "My App",
  });
  const activity = () => source.poll(0)[0]!.activity;
  item("r1", "file_change", "running");
  item("r1", "todo_list", "running");
  assert.equal(activity(), "writing");
  item("r1", "command_execution", "completed");
  assert.equal(activity(), "thinking");
  item("r1", "dynamic_tool", "running", "WebFetch");
  assert.equal(activity(), "browsing");
  item("r1", "user_input_request", "pending");
  assert.equal(activity(), "waiting");
  item("r1", "reasoning", "running");
  assert.equal(activity(), "thinking");
  db.exec(`INSERT INTO ${P}runtime_requests VALUES ('t1', 'pending')`);
  assert.equal(activity(), "waiting");

  thread("child", "p", null);
  run("r2", "child", "codex", "running");
  db.exec(`INSERT INTO ${P}subagents VALUES ('t1', 'child', 'running')`);
  assert.deepEqual(source.poll(0).map((s) => [s.id, s.subagents]), [["t3code:r1", 1]], "delegated threads count as subagents");

  thread("scratch", null, "/home/me/.t3/scratch/2026-12-31-my-secret-prompt");
  run("r3", "scratch", "acpRegistry_mistral_vibe", "running");
  const scratch = source.poll(0).find((s) => s.id === "t3code:r3")!;
  assert.equal(scratch.project, undefined, "scratch folders contain the prompt");
  assert.equal(scratch.agent, "vibe");

  runtime(DEAD_PID);
  assert.deepEqual(source.poll(0), [], "T3 Code is closed");
});

test("opencode", (t) => {
  const open: { close(): void }[] = [];
  const root = tempDir(t, () => open.forEach((o) => o.close()));
  const source = new OpenCodeSource(root);
  open.push(source);
  assert.deepEqual(source.poll(0), []);
  const db = new DatabaseSync(join(root, "opencode.db"));
  open.push(db);
  assert.deepEqual(source.poll(0), [], "OpenCode 1 database");
  db.exec(schema("opencode"));
  const now = Date.now();
  const add = (id: string, parent: string | null, busy: number | null, idle: number | null, updated: number) =>
    db.prepare("INSERT INTO session_v2 VALUES (?, ?, '/work/app', ?, ?, ?, ?)").run(id, parent, JSON.stringify({ id: "gpt-6.1-sol", providerID: "openai" }), updated, busy, idle);
  add("idle", null, now - 100, now - 50, now);
  add("crashed", null, now - 3_600_000, null, now - 3_600_000);
  assert.deepEqual(source.poll(now), []);
  add("main", null, now - 500, now - 900, now - 100);
  add("child", "main", now - 200, null, now - 100);
  const [first, ...rest] = source.poll(now);
  assert.equal(rest.length, 0);
  assert.deepEqual(first, {
    id: "opencode:main", source: "opencode", agent: "opencode", activity: "thinking", model: "gpt-6.1-sol",
    startedAt: now - 500, subagents: 1, cwd: "/work/app", project: "app",
  });
  db.exec(`INSERT INTO session_message VALUES ('m1', 'main', 'assistant', 1, '{"model":{"id":"deepseek-v4.1-flash"}}');
    INSERT INTO session_part VALUES ('m1', 'main', 1, 'tool', '{"name":"edit","state":{"status":"running"}}')`);
  assert.equal(source.poll(now)[0]!.activity, "writing");
  assert.equal(source.poll(now)[0]!.model, "deepseek-v4.1-flash");
  db.exec(`UPDATE session_part SET data = '{"name":"edit","state":{"status":"completed"}}'`);
  assert.equal(source.poll(now)[0]!.activity, "thinking");
});

test("antigravity", (t) => {
  const open: { close(): void }[] = [];
  const root = tempDir(t, () => open.forEach((o) => o.close()));
  const cwd = process.platform === "win32" ? "C:\\work\\my app" : "/work/my app";
  const log = (id: string) => join(root, "brain", id, ".system_generated", "logs", "transcript.jsonl");
  const now = Date.now();
  const stamp = new Date(now - 4000).toISOString();
  const step = (source: string, type: string, status: string, ...tools: string[]) =>
    line({ created_at: stamp, source, type, status, content: "SECRET", ...(tools.length && { tool_calls: tools.map((name) => ({ name, args: "SECRET" })) }) });
  const source = new AntigravitySource([root, join(root, "missing")]);
  open.push(source);
  assert.deepEqual(source.poll(now - 5000), []);
  for (const id of ["main", "child"]) mkdirSync(join(log(id), ".."), { recursive: true });
  writeFileSync(log("main"), step("USER_EXPLICIT", "USER_INPUT", "DONE") + step("MODEL", "PLANNER_RESPONSE", "DONE", "view_file", "run_command"));
  const [first] = source.poll(now);
  assert.deepEqual(first, {
    id: "antigravity:main", source: "antigravity", agent: "antigravity", activity: "running", model: undefined,
    startedAt: Date.parse(stamp), subagents: 0, cwd: undefined, host: undefined, project: undefined,
  });

  const db = new DatabaseSync(join(root, "conversation_summaries.db"));
  open.push(db);
  db.exec("CREATE TABLE conversation_summaries (conversation_id TEXT, workspace_uris TEXT, parent_conversation_id TEXT)");
  const add = db.prepare("INSERT INTO conversation_summaries VALUES (?, ?, ?)");
  add.run("main", JSON.stringify([pathToFileURL(cwd).href]), "");
  add.run("child", "", "main");
  writeFileSync(log("child"), step("SYSTEM", "SYSTEM_MESSAGE", "DONE") + step("MODEL", "PLANNER_RESPONSE", "DONE", "search_web"));
  appendFileSync(log("main"), step("MODEL", "GENERIC", "DONE") + step("MODEL", "GENERIC", "RUNNING"));
  const later = source.poll(now + 3000);
  assert.deepEqual(later.map((s) => [s.id, s.activity, s.cwd, s.project, s.subagents]), [["antigravity:main", "running", cwd, "my app", 1]]);
  appendFileSync(log("main"), step("MODEL", "GENERIC", "ERROR"));
  assert.equal(source.poll(now + 3000)[0]!.activity, "thinking");
  appendFileSync(log("main"), step("MODEL", "PLANNER_RESPONSE", "DONE") + step("SYSTEM", "CHECKPOINT", "DONE"));
  assert.deepEqual(source.poll(now + 3000).map((s) => s.id), ["antigravity:child"]);
});

test("cursor", (t) => {
  const root = tempDir(t);
  const chats = join(root, "projects", "work-my-app", "agent-transcripts");
  mkdirSync(join(chats, "c1", "subagents"), { recursive: true });
  const file = join(chats, "c1", "c1.jsonl");
  const says = (role: string, ...tools: string[]) => line({ role, message: { content: [{ type: "text", text: "SECRET" }, ...tools.map((name) => ({ type: "tool_use", name, input: "SECRET" }))] } });
  const at = Math.floor(Date.now() / 1000) * 1000;
  const write = (target: string, text: string) => {
    appendFileSync(target, text);
    utimesSync(target, at / 1000, at / 1000);
  };
  const source = new CursorSource(root);
  write(file, says("user") + says("assistant", "StrReplace"));
  const [first] = source.poll(at + 1000);
  assert.deepEqual(first, {
    id: "cursor:c1", source: "cursor", agent: "cursor", activity: "writing", model: undefined,
    startedAt: at, subagents: 0, cwd: undefined, folderSlug: "work-my-app", host: undefined, project: undefined,
  });
  const activity = (tool: string) => (write(file, says("assistant", tool)), source.poll(at + 1000)[0]!.activity);
  assert.deepEqual(["Shell", "Grep", "WebSearch", "AskQuestion", "TodoWrite"].map(activity), ["running", "reading", "browsing", "waiting", "thinking"]);
  write(join(chats, "c1", "subagents", "s1.jsonl"), says("user") + says("assistant", "Read"));
  assert.deepEqual(source.poll(at + 4000).map((s) => [s.id, s.subagents]), [["cursor:c1", 1]]);
  write(join(chats, "c1", "subagents", "s1.jsonl"), line({ type: "turn_ended", status: "success" }));
  write(file, says("assistant"));
  assert.deepEqual(source.poll(at + 4000).map((s) => [s.id, s.subagents]), [["cursor:c1", 0]]);
  assert.deepEqual(source.poll(at + 30_000), [], "answered and silent");
  write(file, says("user"));
  assert.equal(source.poll(at + 30_000).length, 1, "the model may think for longer");
  write(file, line({ type: "turn_ended", status: "aborted" }));
  assert.deepEqual(source.poll(at + 30_000), []);
});

test("qwen code", (t) => {
  const root = tempDir(t);
  const chats = join(root, "projects", "-work-my-app", "chats");
  mkdirSync(chats, { recursive: true });
  mkdirSync(join(root, "sessions"));
  const file = join(chats, "q1.jsonl");
  const now = Date.now();
  const stamp = new Date(now - 4000).toISOString();
  const row = (type: string, rest: object) => line({ timestamp: stamp, type, cwd: "/work/my.app", ...rest });
  const call = (id: string, name: string) => row("assistant", { model: "qwen4-35b-a3b", message: { parts: [{ text: "SECRET", thought: true }, { functionCall: { id, name, args: "SECRET" } }] } });
  writeFileSync(file, row("user", { message: { parts: [{ text: "SECRET" }] } }) + row("system", { subtype: "file_history_snapshot" }) + call("a", "run_shell_command"));
  const source = new QwenSource(root);
  const [first] = source.poll(now);
  assert.deepEqual(first, {
    id: "qwen:q1", source: "qwen", agent: "qwen", activity: "running", model: "qwen4-35b-a3b",
    startedAt: Date.parse(stamp), subagents: 0, cwd: "/work/my.app", host: undefined, project: "my.app",
  });
  appendFileSync(file, row("tool_result", { message: { parts: [{ functionResponse: { id: "a", response: "SECRET" } }] } }));
  assert.equal(source.poll(now)[0]!.activity, "thinking");
  const info = (pid: number) => writeFileSync(join(root, "sessions", "1.json"), JSON.stringify({ pid, sessionId: "q1" }));
  info(DEAD_PID);
  assert.deepEqual(source.poll(now + 3000), [], "killed in the middle of a turn");
  info(process.pid);
  assert.equal(source.poll(now + 6000).length, 1);
  appendFileSync(file, row("assistant", { message: { parts: [{ text: "SECRET" }] } }));
  assert.deepEqual(source.poll(now + 6000), []);
});

test("mistral vibe", (t) => {
  const root = tempDir(t);
  const base = join(root, "logs", "session");
  const journal = join(base, "unified", "v1", "journal");
  mkdirSync(journal, { recursive: true });
  mkdirSync(join(base, "active"));
  const lock = (pid: number) => writeFileSync(join(base, "active", "v1.lock.json"), JSON.stringify({ session_id: "v1", process_id: pid }));
  lock(process.pid);
  writeFileSync(join(base, "unified", "v1", "meta.json"), JSON.stringify({ session_id: "v1", parent_session_id: null, title: "SECRET", environment: { working_directory: "/work/app" }, config: { model_name: "devstral-3" } }));
  const file = join(journal, "0000000000000001.jsonl");
  const turn = (status: string) => line({ type: "projection_delta", payload: { delta: [{ op: "append_entry", entry: "SECRET" }, { op: "set_envelope", state: { latestTurn: { status, startedAt: 5000 } } }] } });
  const now = Date.now();
  const source = new VibeSource(root);
  assert.deepEqual(source.poll(now), []);
  writeFileSync(file, line({ type: "command_reserved", payload: { method: "turn/start" } }) + turn("in_progress"));
  const [first] = source.poll(now + 3000);
  assert.deepEqual(first, {
    id: "vibe:v1", source: "vibe", agent: "vibe", activity: "thinking", model: "devstral-3",
    startedAt: 5000, subagents: 0, cwd: "/work/app", host: undefined, project: "app",
  });
  const after = (type: string, payload: object) => (appendFileSync(file, line({ type, payload })), source.poll(now + 3000)[0]!.activity);
  assert.equal(after("action_intent", { action_id: "1", kind: "completion" }), "thinking");
  assert.equal(after("action_intent", { action_id: "2", kind: "tool", request: { call: { name: "file_system.write_file", arguments: "SECRET" } } }), "writing");
  assert.equal(after("callback_registered", { callback_id: "x", kind: "approval" }), "waiting");
  assert.equal(after("callback_resolved", { callback_id: "x" }), "writing");
  assert.equal(after("action_result", { action_id: "2" }), "thinking");
  lock(DEAD_PID);
  assert.deepEqual(source.poll(now + 6000), [], "left over from a crash");
  lock(process.pid);
  assert.equal(source.poll(now + 9000).length, 1);
  const next = join(journal, "0000000000000009.jsonl");
  writeFileSync(next, "");
  assert.equal(source.poll(now + 12_000).length, 1, "the journal continues in a new file");
  appendFileSync(next, turn("completed"));
  assert.deepEqual(source.poll(now + 12_000), []);
});
