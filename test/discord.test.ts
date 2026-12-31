import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { Config } from "../src/config.ts";
import { runDaemon } from "../src/daemon.ts";
import { Decoder, DiscordClient, encode, socketPaths } from "../src/discord.ts";
import type { AgentSession } from "../src/types.ts";
import { config, session, tempDir } from "./helpers.ts";

/** Speaks Discord's side of the local protocol. */
class FakeDiscord {
  path: string;
  activities: any[] = [];
  sockets = new Set<Socket>();
  #server?: Server;

  constructor(t: TestContext, dir: string) {
    this.path = process.platform === "win32" ? `\\\\?\\pipe\\nowprompting-${process.pid}-${Math.random()}` : join(dir, "discord-ipc-0");
    t.after(() => this.stop());
  }
  async start(): Promise<void> {
    this.#server = createServer((socket) => {
      const decoder = new Decoder();
      this.sockets.add(socket);
      socket.on("error", () => {});
      socket.on("close", () => this.sockets.delete(socket));
      socket.on("data", (chunk: Buffer) => {
        for (const { op, data } of decoder.push(chunk)) {
          if (op === 0 && data.client_id === "bad") socket.end(encode(2, { code: 4000, message: "Invalid Client ID" }));
          else if (op === 0) socket.write(encode(1, { cmd: "DISPATCH", evt: "READY", data: {} }));
          else if (op === 1) this.activities.push(data.args.activity);
          else if (op === 4) this.activities.push({ pong: data });
        }
      });
    });
    await new Promise<void>((resolve) => this.#server!.listen(this.path, resolve));
  }
  stop(): void {
    for (const socket of this.sockets) socket.destroy();
    this.#server?.close();
  }
}

async function until(check: () => boolean, what: string): Promise<void> {
  const end = Date.now() + 5000;
  while (!check()) {
    if (Date.now() > end) throw new Error(`Timed out: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

test("messages survive being split and joined", () => {
  const bytes = Buffer.concat([encode(1, { text: "Grüße 👋" }), encode(3, { n: 2 })]);
  const decoder = new Decoder();
  const frames = [...bytes].flatMap((byte) => decoder.push(Buffer.from([byte])));
  assert.deepEqual(frames, [{ op: 1, data: { text: "Grüße 👋" } }, { op: 3, data: { n: 2 } }]);
  assert.equal(new Decoder().push(bytes).length, 2);
});

test("socket locations", () => {
  const linux = socketPaths("linux", { XDG_RUNTIME_DIR: "/run/user/1000" }).map((p) => p.replaceAll("\\", "/"));
  assert.equal(linux[0], "/run/user/1000/discord-ipc-0");
  assert.ok(linux.includes("/run/user/1000/app/com.discordapp.Discord/discord-ipc-0"), "Flatpak");
  assert.ok(linux.includes("/run/user/1000/snap.discord/discord-ipc-0"), "Snap");
  assert.equal(socketPaths("win32", {})[9], "\\\\?\\pipe\\discord-ipc-9");
});

test("connects, answers pings and explains refusals", async (t) => {
  const discord = new FakeDiscord(t, tempDir(t));
  await assert.rejects(DiscordClient.connect("1", [discord.path]), /not running/);
  await discord.start();
  await assert.rejects(DiscordClient.connect("bad", [discord.path]), /Invalid Client ID/);
  const client = await DiscordClient.connect("1", [discord.path]);
  for (const socket of discord.sockets) socket.write(encode(3, { n: 7 }));
  await until(() => discord.activities.length === 1, "pong");
  assert.deepEqual(discord.activities, [{ pong: { n: 7 } }]);
  await client.close();
});

test("the daemon shares, updates, reconnects and cleans up", async (t) => {
  const dir = tempDir(t);
  const stateFile = join(dir, "state.json");
  const discord = new FakeDiscord(t, dir);
  let sessions: AgentSession[] = [];
  let settings: Config = config();
  let minGap = 40;
  const logs: string[] = [];
  const abort = new AbortController();
  const broken = { id: "codex", poll: () => { throw new Error("format changed"); } };
  const daemon = runDaemon(
    {
      sources: [broken, { id: "t3code", poll: () => sessions }],
      stateFile,
      log: (m) => logs.push(m),
      config: () => settings,
      connect: (id) => DiscordClient.connect(id, [discord.path]),
      poll: 5, minGap: () => minGap, jumpGap: 0, retry: [10],
    },
    abort.signal,
  );
  t.after(() => abort.abort());
  const last = () => discord.activities.at(-1);

  await until(() => existsSync(stateFile), "state file");
  assert.equal(discord.sockets.size, 0, "does not connect while there is nothing to share");
  sessions = [session()];
  await until(() => logs.includes("Discord is not running"), "reports missing Discord");
  await discord.start();
  await until(() => last()?.state === "Thinking", "first activity");
  assert.equal(logs.filter((l) => l === "codex: format changed").length, 1, "a failing source is logged once and does not stop others");
  assert.equal(JSON.parse(readFileSync(stateFile, "utf8")).discord, "connected");

  const before = discord.activities.length;
  const changed = Date.now();
  for (const activity of ["writing", "running", "reading"] as const) {
    sessions = [session({ activity })];
    await new Promise((resolve) => setTimeout(resolve, 8));
  }
  await until(() => last()?.state === "Reading the code", "latest state wins");
  assert.ok(discord.activities.length - before <= 1 + Math.ceil((Date.now() - changed) / 40), "updates are throttled");

  minGap = 10_000;
  sessions = [session({ activity: "reading" }), session({ id: "chat", agent: "antigravity", startedAt: 2000 })];
  await until(() => last()?.details.startsWith("Antigravity"), "a new session does not wait for the throttle");
  sessions = [session({ activity: "reading" })];
  settings = config({ paused: true });
  await until(() => last() === null, "pausing removes the activity");
  minGap = 40;
  settings = config();
  await until(() => last()?.state === "Reading the code", "resuming shares again");

  for (const socket of discord.sockets) socket.destroy();
  discord.activities = [];
  await until(() => last()?.state === "Reading the code", "shares again after a reconnect");

  abort.abort();
  await daemon;
  assert.equal(last(), null, "stopping removes the activity");
});

test("unreadable settings pause sharing", async (t) => {
  const dir = tempDir(t);

  // In its own process, because the folder is read when the modules load.
  const { execFileSync } = await import("node:child_process");
  writeFileSync(join(dir, "config.json"), `{"ignore": ["/work"`);
  const url = new URL("../src/daemon.ts", import.meta.url).href;
  const script = `const { watchedConfig } = await import(${JSON.stringify(url)}); const logs = []; const c = watchedConfig((m) => logs.push(m))(); console.log(JSON.stringify([c.paused, logs.length]));`;
  const out = execFileSync(process.execPath, ["--no-warnings", "--input-type=module", "-e", script], { env: { ...process.env, NOWPROMPTING_HOME: dir }, encoding: "utf8" });

  assert.deepEqual(JSON.parse(out), [true, 1]);
});
