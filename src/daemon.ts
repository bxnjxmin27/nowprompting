import { statSync } from "node:fs";
import { loadConfig, parseConfig, writeJson, type Config } from "./config.ts";
import { DiscordClient } from "./discord.ts";
import { configFile } from "./paths.ts";
import { Presence, type DiscordActivity } from "./presence.ts";
import { mergeSessions } from "./select.ts";
import type { AgentSession, Source } from "./types.ts";

const POLL = 1500;
/** Discord drops updates beyond five per twenty seconds. Changes of activity use four, the fifth is for a new session. */
const MIN_GAP = 5000;
const JUMP_GAP = 20_000;
/** The state file is rewritten at least this often, so others can tell a live daemon from a leftover file. */
export const HEARTBEAT = 20_000;
const RETRY = [5000, 10_000, 30_000, 60_000];

export interface State {
  pid: number;
  discord: "connected" | "disconnected";
  problem?: string;
  activity?: DiscordActivity;
}

export interface DaemonOptions {
  sources: Source[];
  stateFile: string;
  log?: (message: string) => void;
  config?: () => Config;
  connect?: (clientId: string) => Promise<DiscordClient>;
  poll?: number;
  minGap?: () => number;
  jumpGap?: number;
  retry?: number[];
}

/** Asks every source. One that fails (locked or changed format) must not take the others down. */
export function collect(sources: Source[], config: Config, now: number, onError: (source: string, error: Error) => void): AgentSession[] {
  const found = sources.flatMap((source) => {
    if (config.disabled.includes(source.id)) return [];
    try {
      return source.poll(now);
    } catch (error) {
      onError(source.id, error as Error);
      return [];
    }
  });
  return mergeSessions(found, config);
}

/** Reloads the config when the file changes. A broken file pauses sharing instead of falling back to defaults. */
export function watchedConfig(log: (message: string) => void): () => Config {
  let stamp: number | undefined;
  let config: Config;
  return () => {
    const mtime = statSync(configFile, { throwIfNoEntry: false })?.mtimeMs ?? 0;
    if (mtime !== stamp) {
      stamp = mtime;
      try {
        config = loadConfig();
      } catch (error) {
        log(`Sharing paused, config.json is not readable: ${(error as Error).message}`);
        config = parseConfig({ paused: true });
      }
    }
    return config;
  };
}

export async function runDaemon(options: DaemonOptions, signal: AbortSignal): Promise<void> {
  const { sources, stateFile, log = console.log, poll = POLL, minGap = () => MIN_GAP, jumpGap = JUMP_GAP, retry = RETRY } = options;
  const getConfig = options.config ?? watchedConfig(log);
  const connect = options.connect ?? ((id: string) => DiscordClient.connect(id));
  const presence = new Presence();
  const failing = new Map<string, string>();
  let client: DiscordClient | undefined;
  let clientId = "";
  let problem: string | undefined;
  let attempts = 0;
  let nextTry = 0;
  let sent = "";
  let sentAt = -Infinity;
  let sentId: string | undefined;
  let jumpedAt = -Infinity;
  let written = "";
  let writtenAt = 0;

  const report = (activity: DiscordActivity | undefined) => {
    const state: State = { pid: process.pid, discord: client ? "connected" : "disconnected", problem, activity };
    const text = JSON.stringify(state);
    if (text === written && Date.now() - writtenAt < HEARTBEAT) return;
    writeJson(stateFile, state);
    written = text;
    writtenAt = Date.now();
  };

  try {
    report(undefined); // connecting can take a while, but we are already running
    while (!signal.aborted) {
      const now = Date.now();
      const config = getConfig();
      const sessions = collect(sources, config, now, (id, error) => {
        if (failing.get(id) !== error.message) log(`${id}: ${error.message}`);
        failing.set(id, error.message);
      });
      const activity = presence.update(sessions, config, now);

      if (client && clientId !== config.clientId) {
        const old = client;
        client = undefined;
        await old.close();
        nextTry = 0;
      }
      // Only talk to Discord when there is something to show.
      if (!client && activity && now >= nextTry) {
        try {
          if (!config.clientId) throw new Error("No Discord application ID set");
          clientId = config.clientId;
          const fresh = await connect(clientId);
          client = fresh;
          sent = "";
          sentAt = -Infinity;
          problem = undefined;
          attempts = 0;
          log("Connected to Discord");
          fresh.on("rejected", (reason) => log(`Discord rejected the activity: ${reason}`));
          fresh.on("close", (reason) => {
            if (client !== fresh) return;
            client = undefined;
            problem = reason;
            log(`Disconnected: ${reason}`);
          });
        } catch (error) {
          const reason = (error as Error).message;
          if (reason !== problem) log(reason);
          problem = reason;
          nextTry = Date.now() + retry[Math.min(attempts++, retry.length - 1)]!;
        }
      }
      const text = JSON.stringify(activity ?? null);
      // Removing the activity is never delayed.
      // A new session may skip the queue, so even a short chat shows up.
      const jump = presence.shown !== sentId && Date.now() - jumpedAt >= jumpGap;
      if (client && text !== sent && (!activity || jump || Date.now() - sentAt >= minGap())) {
        if (jump) jumpedAt = Date.now();
        sentId = presence.shown;
        if (activity || sent) client.setActivity(activity);
        sent = text;
        sentAt = Date.now();
      }
      report(activity);
      await sleep(poll, signal);
    }
  } finally {
    const last = client;
    client = undefined;
    if (last) {
      last.setActivity(undefined);
      await last.close();
    }
    for (const source of sources) source.close?.();
  }
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done);
  });
}
