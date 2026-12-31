import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { JsonlTail } from "../src/jsonl.ts";
import { ClaudeCodeSource } from "../src/sources/claude-code.ts";
import { CodexSource } from "../src/sources/codex.ts";
import { OpenCodeSource } from "../src/sources/opencode.ts";
import { T3CodeSource } from "../src/sources/t3code.ts";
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
  const withChild = source.poll(now + 11_000);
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
  assert.equal(scratch.agent, "mistral_vibe");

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
