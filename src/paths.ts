import { homedir } from "node:os";
import { join } from "node:path";

const env = process.env;
const windows = process.platform === "win32";

export const home = homedir();
/** Runs of whatever we may be pointed at in tests use NOWPROMPTING_HOME. */
const own = env.NOWPROMPTING_HOME;

export const configDir =
  own ?? (windows ? join(env.APPDATA ?? join(home, "AppData", "Roaming"), "nowprompting") : join(env.XDG_CONFIG_HOME || join(home, ".config"), "nowprompting"));
export const dataDir =
  own ?? (windows ? join(env.LOCALAPPDATA ?? join(home, "AppData", "Local"), "nowprompting") : join(env.XDG_DATA_HOME || join(home, ".local", "share"), "nowprompting"));

export const configFile = join(configDir, "config.json");
export const stateFile = join(dataDir, "state.json");
export const logFile = join(dataDir, "nowprompting.log");
export const appDir = join(dataDir, "app");
