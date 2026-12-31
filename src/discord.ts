import { EventEmitter } from "node:events";
import { connect, type Socket } from "node:net";
import { join } from "node:path";
import type { DiscordActivity } from "./presence.ts";

const OP = { handshake: 0, frame: 1, close: 2, ping: 3, pong: 4 } as const;
const SANDBOXES = [
  "app/com.discordapp.Discord", "app/com.discordapp.DiscordCanary", "app/com.discordapp.DiscordPTB",
  "app/dev.vencord.Vesktop", ".flatpak/com.discordapp.Discord/xdg-run", ".flatpak/dev.vencord.Vesktop/xdg-run",
  "snap.discord", "snap.discord-canary", "snap.discord-ptb",
];

/** Every place a Discord client may listen: regular, Flatpak and Snap installs. */
export function socketPaths(platform = process.platform, env: NodeJS.ProcessEnv = process.env): string[] {
  const numbers = Array.from({ length: 10 }, (_, i) => `discord-ipc-${i}`);
  if (platform === "win32") return numbers.map((n) => `\\\\?\\pipe\\${n}`);
  const roots = [...new Set([env.XDG_RUNTIME_DIR, env.TMPDIR, env.TMP, env.TEMP, "/tmp"].filter((d): d is string => !!d))];
  const folders = roots.flatMap((root) => [root, ...(platform === "linux" ? SANDBOXES.map((s) => join(root, s)) : [])]);
  return folders.flatMap((folder) => numbers.map((n) => join(folder, n)));
}

export function encode(op: number, payload: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(payload));
  const header = Buffer.alloc(8);
  header.writeUInt32LE(op, 0);
  header.writeUInt32LE(body.length, 4);
  return Buffer.concat([header, body]);
}

export class Decoder {
  #buffer: Buffer = Buffer.alloc(0);

  push(chunk: Buffer): { op: number; data: any }[] {
    this.#buffer = Buffer.concat([this.#buffer, chunk]);
    const frames = [];
    while (this.#buffer.length >= 8) {
      const length = this.#buffer.readUInt32LE(4);
      if (length > 1024 * 1024) throw new Error("Oversized message from Discord");
      if (this.#buffer.length < 8 + length) break;
      frames.push({ op: this.#buffer.readUInt32LE(0), data: JSON.parse(this.#buffer.toString("utf8", 8, 8 + length)) });
      this.#buffer = this.#buffer.subarray(8 + length);
    }
    return frames;
  }
}

/** One connection to the local Discord client. Emits "close" once, with a reason. */
export class DiscordClient extends EventEmitter<{ close: [string]; rejected: [string] }> {
  #socket: Socket;
  #nonce = 0;

  private constructor(socket: Socket) {
    super();
    this.#socket = socket;
  }

  /** Tries each path until a client completes the handshake. */
  static async connect(clientId: string, paths = socketPaths()): Promise<DiscordClient> {
    let reason = "Discord is not running";
    for (const path of paths) {
      try {
        return await DiscordClient.#open(clientId, path);
      } catch (error) {
        const { code, message } = error as NodeJS.ErrnoException;
        if (!["ENOENT", "ECONNREFUSED", "ENOTDIR"].includes(code ?? "")) reason = message;
      }
    }
    throw new Error(reason);
  }

  static #open(clientId: string, path: string): Promise<DiscordClient> {
    return new Promise((resolve, reject) => {
      const socket = connect(path);
      const decoder = new Decoder();
      let client: DiscordClient | undefined;
      let reason = "Discord closed the connection";
      const timer = setTimeout(() => socket.destroy(new Error("Discord did not answer")), 5000);
      socket.on("connect", () => socket.write(encode(OP.handshake, { v: 1, client_id: clientId })));
      socket.on("data", (chunk: Buffer) => {
        try {
          for (const { op, data } of decoder.push(chunk)) {
            if (op === OP.ping) socket.write(encode(OP.pong, data));
            else if (op === OP.close) {
              reason = `Discord: ${data.message ?? "closed"}`;
              socket.destroy();
            } else if (data.evt === "READY" && !client) {
              clearTimeout(timer);
              resolve((client = new DiscordClient(socket)));
            } else if (data.evt === "ERROR") client?.emit("rejected", String(data.data?.message ?? "unknown error"));
          }
        } catch (error) {
          socket.destroy(error as Error);
        }
      });
      socket.on("error", (error) => {
        reason = error.message;
        reject(error);
      });
      socket.on("close", () => {
        clearTimeout(timer);
        reject(new Error(reason));
        client?.emit("close", reason);
      });
    });
  }

  setActivity(activity: DiscordActivity | undefined): void {
    this.#socket.write(
      encode(OP.frame, { cmd: "SET_ACTIVITY", args: { pid: process.pid, activity: activity ?? null }, nonce: String(++this.#nonce) }),
    );
  }

  /** Ends the connection after pending writes. Discord then removes the activity by itself. */
  close(): Promise<void> {
    return new Promise((resolve) => {
      if (this.#socket.destroyed) return resolve();
      this.#socket.once("close", () => resolve());
      this.#socket.end();
      setTimeout(() => this.#socket.destroy(), 500).unref();
    });
  }
}
