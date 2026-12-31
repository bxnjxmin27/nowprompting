import { readdirSync, readFileSync } from "node:fs";

/** Names in a folder, or nothing if it does not exist. */
export function list(folder: string): string[] {
  try {
    return readdirSync(folder);
  } catch {
    return [];
  }
}

export function readJson(file: string): Record<string, any> | undefined {
  try {
    const value: unknown = JSON.parse(readFileSync(file, "utf8"));
    return value && typeof value === "object" ? value : undefined;
  } catch {
    return undefined; // being rewritten, or gone
  }
}

export function processAlive(pid: unknown): boolean {
  if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Files of crashed sessions stay behind and their pid may be reused, so compare the start time where we can.
 * `procStart` is the start time in clock ticks, optionally behind the id of the boot: "<boot id>:<ticks>".
 */
export function processMatches(pid: unknown, procStart: unknown): boolean {
  if (!processAlive(pid)) return false;
  if (process.platform !== "linux" || typeof procStart !== "string") return true;
  const [ticks, boot] = procStart.split(":").reverse();
  try {
    if (boot && readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim() !== boot) return false;
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    return stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19] === ticks;
  } catch {
    return false;
  }
}
