#!/usr/bin/env node
import { existsSync, readFileSync, rmSync, statSync } from "node:fs";
import { DEFAULTS, loadConfig, parseConfig, parseValue, readRawConfig, saveConfig } from "./config.ts";
import type { State } from "./daemon.ts";
import { configFile, stateFile } from "./paths.ts";
import type { DiscordActivity } from "./presence.ts";

// node:sqlite is stable enough for reading but still prints an "experimental" warning.
process.removeAllListeners("warning");
process.on("warning", (w) => {
  if (!(w.name === "ExperimentalWarning" && w.message.includes("SQLite"))) console.warn(`${w.name}: ${w.message}`);
});

const HELP = `nowprompting: shows on Discord what your AI coding agents are doing

  install              start now and at every login
  uninstall            remove it again (settings stay)
  status               what is shared right now
  preview              show what would be shared, without Discord
  pause | resume       stop or continue sharing
  config               show all settings
  config set KEY VALUE for example: config set showProject on
  config unset KEY     back to the default
  doctor               check agents, Discord and settings
  run                  run in this terminal
`;

async function main([command, ...args]: string[]): Promise<void> {
  switch (command) {
    case "run":
      return run();
    case "install": {
      loadConfig();
      const service = await import("./service.ts");
      service.install(stopDaemon);
      console.log("Installed. It runs in the background and starts at login.\nTry `nowprompting status`, or `nowprompting pause` to stop sharing.");
      return;
    }
    case "uninstall": {
      const service = await import("./service.ts");
      service.uninstall(stopDaemon);
      console.log(`Removed. Your settings are still in ${configFile}`);
      return;
    }
    case "status":
      return status();
    case "preview":
      return preview();
    case "pause":
    case "resume":
      saveConfig({ ...readRawConfig(), paused: command === "pause" });
      console.log(command === "pause" ? "Paused. Nothing is shared until `nowprompting resume`." : "Sharing again.");
      return;
    case "config":
      return config(args);
    case "doctor":
      return doctor();
    case "--version":
    case "-v":
      console.log(JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version);
      return;
    case undefined:
    case "help":
    case "--help":
    case "-h":
      console.log(HELP);
      return;
    default:
      throw new Error(`Unknown command "${command}"\n\n${HELP}`);
  }
}

async function run(): Promise<void> {
  const other = readState();
  if (other && other.pid !== process.pid) throw new Error(`Already running (pid ${other.pid})`);
  const { runDaemon } = await import("./daemon.ts");
  const { createSources } = await import("./sources/index.ts");
  const abort = new AbortController();
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => abort.abort());
  const log = (message: string) => console.log(`${new Date().toISOString()} ${message}`);
  await runDaemon({ sources: createSources(), stateFile, log }, abort.signal);
  rmSync(stateFile, { force: true });
}

/** State of the running daemon, or undefined when none runs. */
function readState(): State | undefined {
  try {
    // After a crash the pid may belong to someone else by now, so the file also has to be fresh.
    if (Date.now() - statSync(stateFile).mtimeMs > 60_000) return undefined;
    const state = JSON.parse(readFileSync(stateFile, "utf8")) as State;
    process.kill(state.pid, 0);
    return state;
  } catch {
    return undefined;
  }
}

function stopDaemon(): void {
  const state = readState();
  if (state && state.pid !== process.pid) process.kill(state.pid, "SIGTERM");
}

function status(): void {
  const state = readState();
  if (!state) {
    console.log("Not running. Start it with `nowprompting install`.");
    process.exitCode = 1;
    return;
  }
  const { paused } = loadConfig();
  console.log(`Running (pid ${state.pid}), Discord ${state.discord}${state.problem ? `: ${state.problem}` : ""}`);
  if (paused) console.log("Paused, nothing is shared.");
  else console.log(state.activity ? card(state.activity) : "No agent is working, so nothing is shared.");
}

async function preview(): Promise<void> {
  const { collect } = await import("./daemon.ts");
  const { createSources } = await import("./sources/index.ts");
  const { Presence } = await import("./presence.ts");
  const settings = { ...loadConfig(), paused: false };
  const now = Date.now();
  const sources = createSources();
  const sessions = collect(sources, settings, now, (id, error) => console.error(`${id}: ${error.message}`));
  for (const source of sources) source.close?.();
  const activity = new Presence().update(sessions, settings, now);
  console.log(activity ? card(activity) : "No agent is working right now, so nothing would be shared.");
}

function card(activity: DiscordActivity): string {
  const lines = [activity.details, activity.state];
  if (activity.timestamps) {
    const seconds = Math.max(0, Math.round((Date.now() - activity.timestamps.start) / 1000));
    lines.push(`${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")} elapsed`);
  }
  lines.push(`Hover text: ${activity.assets.large_text}`);
  for (const button of activity.buttons ?? []) lines.push(`[${button.label}] ${button.url}`);
  return lines.map((line) => `  ${line}`).join("\n");
}

function config([action, key, ...rest]: string[]): void {
  if (!action) {
    const current = loadConfig();
    for (const [name, value] of Object.entries(current)) {
      const changed = JSON.stringify(value) !== JSON.stringify(DEFAULTS[name as keyof typeof DEFAULTS]);
      console.log(`${changed ? "*" : " "} ${name} = ${Array.isArray(value) ? value.join(", ") || "(none)" : value === "" ? "(not set)" : value}`);
    }
    console.log(`\n* changed by you, in ${configFile}`);
    return;
  }
  if (!key || (action !== "set" && action !== "unset") || (action === "set" && !rest.length))
    throw new Error("Usage: nowprompting config set KEY VALUE, or config unset KEY");
  const raw = readRawConfig();
  if (action === "set") raw[key] = parseValue(key, rest.join(" "));
  else delete raw[key];
  parseConfig(raw);
  saveConfig(raw);
  console.log(action === "set" ? `${key} = ${JSON.stringify(raw[key])}` : `${key} is back to its default`);
}

async function doctor(): Promise<void> {
  const { DiscordClient } = await import("./discord.ts");
  const { createSources } = await import("./sources/index.ts");
  const service = await import("./service.ts");
  const line = (ok: boolean, text: string) => console.log(`${ok ? "ok  " : "FAIL"} ${text}`);
  let settings = parseConfig({});
  try {
    settings = loadConfig();
    line(true, existsSync(configFile) ? `Settings: ${configFile}` : "Settings: defaults");
  } catch (error) {
    line(false, `Settings: ${(error as Error).message}`);
  }
  for (const source of createSources()) {
    try {
      const count = source.poll(Date.now()).length;
      line(true, `${source.id}: ${count ? `${count} working` : "nothing working, or not installed"}`);
    } catch (error) {
      line(false, `${source.id}: ${(error as Error).message}`);
    }
    source.close?.();
  }
  if (!settings.clientId) line(false, "Discord: no application ID set");
  else
    try {
      const client = await DiscordClient.connect(settings.clientId);
      await client.close();
      line(true, "Discord: connection works");
    } catch (error) {
      line(false, `Discord: ${(error as Error).message}`);
    }
  line(service.isInstalled(), service.isInstalled() ? "Autostart: installed" : "Autostart: not installed, run `nowprompting install`");
  line(!!readState(), readState() ? "Background service: running" : "Background service: not running");
}

main(process.argv.slice(2)).catch((error: Error) => {
  console.error(error.message);
  process.exitCode = 1;
});
