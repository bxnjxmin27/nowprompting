import { execFileSync, spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { appDir, dataDir, home, logFile } from "./paths.ts";

const NAME = "nowprompting";
const LABEL = "dev.nowprompting";
const RUN_KEY = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";
const cli = join(appDir, "dist", "cli.js");

const run = (command: string, ...args: string[]) => execFileSync(command, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
const quiet = (command: string, ...args: string[]) => {
  try {
    run(command, ...args);
  } catch {
    // not installed or not running
  }
};

export function systemdUnit(node = process.execPath, script = cli): string {
  const quote = (text: string) => `"${text.replace(/["\\]/g, "\\$&").replaceAll("%", "%%").replaceAll("$", "$$$$")}"`;
  return `[Unit]
Description=Discord Rich Presence for AI coding agents

[Service]
ExecStart=${quote(node)} ${quote(script)} run
Restart=on-failure
RestartSec=10
Nice=10

[Install]
WantedBy=default.target
`;
}

export function launchdPlist(node = process.execPath, script = cli, log = logFile): string {
  const text = (s: string) => `<string>${s.replaceAll("&", "&amp;").replaceAll("<", "&lt;")}</string>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key>${text(LABEL)}
  <key>ProgramArguments</key><array>${[node, script, "run"].map(text).join("")}</array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>ProcessType</key><string>Background</string>
  <key>StandardOutPath</key>${text(log)}
  <key>StandardErrorPath</key>${text(log)}
</dict></plist>
`;
}

/** conhost --headless starts a console program without a window. */
export const windowsCommand = (node = process.execPath, script = cli) => `conhost.exe --headless "${node}" "${script}" run`;

const unitFile = join(process.env.XDG_CONFIG_HOME || join(home, ".config"), "systemd", "user", `${NAME}.service`);
const plistFile = join(home, "Library", "LaunchAgents", `${LABEL}.plist`);
const domain = () => `gui/${process.getuid!()}`;

function writeFile(file: string, content: string): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
}

/** Copies the app to a fixed place first, because npx runs from a cache that gets cleaned. */
export function install(stopRunning: () => void): void {
  const source = dirname(dirname(fileURLToPath(import.meta.url)));
  if (!existsSync(join(source, "dist", "cli.js"))) throw new Error("Run `npm run build` first");
  stop();
  stopRunning();
  if (source !== appDir) {
    rmSync(appDir, { recursive: true, force: true });
    mkdirSync(appDir, { recursive: true });
    cpSync(join(source, "dist"), join(appDir, "dist"), { recursive: true });
    cpSync(join(source, "package.json"), join(appDir, "package.json"));
  }
  if (process.platform === "linux") {
    writeFile(unitFile, systemdUnit());
    run("systemctl", "--user", "daemon-reload");
    run("systemctl", "--user", "enable", "--now", NAME);
  } else if (process.platform === "darwin") {
    writeFile(plistFile, launchdPlist());
    run("launchctl", "bootstrap", domain(), plistFile);
  } else if (process.platform === "win32") {
    run("reg", "add", RUN_KEY, "/v", NAME, "/t", "REG_SZ", "/d", windowsCommand(), "/f");
    start();
  } else throw new Error(`Autostart is not supported on ${process.platform}. Use \`${NAME} run\`.`);
}

export function start(): void {
  if (process.platform === "linux") run("systemctl", "--user", "start", NAME);
  else if (process.platform === "darwin") run("launchctl", "bootstrap", domain(), plistFile);
  else spawn(process.execPath, [cli, "run"], { detached: true, stdio: "ignore", windowsHide: true }).unref();
}

export function stop(): void {
  if (process.platform === "linux") quiet("systemctl", "--user", "stop", NAME);
  else if (process.platform === "darwin") quiet("launchctl", "bootout", `${domain()}/${LABEL}`);
}

export function isInstalled(): boolean {
  if (process.platform === "linux") return existsSync(unitFile);
  if (process.platform === "darwin") return existsSync(plistFile);
  return existsSync(cli);
}

/** Removes the service and the app. Settings stay. */
export function uninstall(stopRunning: () => void): void {
  stop();
  stopRunning();
  if (process.platform === "linux") {
    quiet("systemctl", "--user", "disable", NAME);
    rmSync(unitFile, { force: true });
    quiet("systemctl", "--user", "daemon-reload");
  } else if (process.platform === "darwin") rmSync(plistFile, { force: true });
  else if (process.platform === "win32") quiet("reg", "delete", RUN_KEY, "/v", NAME, "/f");
  rmSync(appDir, { recursive: true, force: true });
  rmSync(join(dataDir, "state.json"), { force: true });
  rmSync(logFile, { force: true });
}
