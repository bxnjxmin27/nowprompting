import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { configFile } from "./paths.ts";

export const HOMEPAGE = "https://github.com/bxnjxmin27/nowprompting";
/** Public Discord application ID. Not a secret. */
export const DEFAULT_CLIENT_ID = "1588175583706353828";

export const DEFAULTS = {
  paused: false,
  showModel: true,
  showProject: false,
  showHost: true,
  showSubagents: true,
  showElapsed: true,
  showButton: true,
  /** Folders whose sessions are treated as if they did not exist. */
  ignore: [] as string[],
  /** Sources to switch off, e.g. ["opencode"]. */
  disabled: [] as string[],
  clientId: DEFAULT_CLIENT_ID,
  artUrl: "https://raw.githubusercontent.com/bxnjxmin27/nowprompting/main/assets",
};
export type Config = typeof DEFAULTS;

/** Throws on unknown keys and wrong types: a typo in `ignore` must not end in sharing more than intended. */
export function parseConfig(raw: Record<string, unknown>): Config {
  const config: Record<string, unknown> = structuredClone(DEFAULTS);
  for (const [key, value] of Object.entries(raw)) {
    if (!Object.hasOwn(DEFAULTS, key)) throw new Error(`Unknown setting "${key}". Known: ${Object.keys(DEFAULTS).join(", ")}`);
    const fallback = DEFAULTS[key as keyof Config];
    const valid = Array.isArray(fallback) ? Array.isArray(value) && value.every((v) => typeof v === "string") : typeof value === typeof fallback;
    if (!valid) throw new Error(`"${key}" must be ${Array.isArray(fallback) ? "a list of texts" : `a ${typeof fallback}`}`);
    config[key] = value;
  }
  return config as Config;
}

export function readRawConfig(): Record<string, unknown> {
  let text: string;
  try {
    text = readFileSync(configFile, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
  const raw: unknown = JSON.parse(text);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("config.json must contain an object");
  return raw as Record<string, unknown>;
}

export const loadConfig = (): Config => parseConfig(readRawConfig());

export function saveConfig(raw: Record<string, unknown>): void {
  writeJson(configFile, raw);
}

export function writeJson(file: string, value: unknown): void {
  mkdirSync(dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  renameSync(temp, file);
}

/** Parses the text after `config set <key>` according to the type of the default. */
export function parseValue(key: string, text: string): unknown {
  if (!Object.hasOwn(DEFAULTS, key)) throw new Error(`Unknown setting "${key}". Known: ${Object.keys(DEFAULTS).join(", ")}`);
  const fallback = DEFAULTS[key as keyof Config];
  if (typeof fallback === "boolean") {
    if (/^(true|on|yes|1)$/i.test(text)) return true;
    if (/^(false|off|no|0)$/i.test(text)) return false;
    throw new Error(`${key} must be on or off`);
  }
  if (Array.isArray(fallback)) return text.split(",").map((s) => s.trim()).filter(Boolean);
  return text;
}
