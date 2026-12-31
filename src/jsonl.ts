import { closeSync, fstatSync, openSync, readSync } from "node:fs";

const TAIL = 512 * 1024;

/** Follows an append-only JSONL file. The first read starts near the end, so huge logs stay cheap. */
export class JsonlTail {
  #file: string;
  #offset = -1;
  #rest: Buffer = Buffer.alloc(0);

  constructor(file: string) {
    this.#file = file;
  }

  /** Complete lines added since the last call. Lines that are not JSON are skipped. */
  read(): Record<string, any>[] {
    const fd = openSync(this.#file, "r");
    try {
      const { size } = fstatSync(fd);
      let skipFirst = false;
      if (this.#offset < 0 || size < this.#offset) {
        this.#offset = Math.max(0, size - TAIL);
        this.#rest = Buffer.alloc(0);
        skipFirst = this.#offset > 0;
      } else if (size - this.#offset > TAIL) {
        this.#offset = size - TAIL;
        this.#rest = Buffer.alloc(0);
        skipFirst = true;
      }
      const chunk = Buffer.alloc(size - this.#offset);
      const length = readSync(fd, chunk, 0, chunk.length, this.#offset);
      this.#offset += length;
      let data = Buffer.concat([this.#rest, chunk.subarray(0, length)]);
      if (skipFirst) {
        const cut = data.indexOf(10);
        data = data.subarray(cut < 0 ? data.length : cut + 1);
      }
      const end = data.lastIndexOf(10) + 1;
      this.#rest = Buffer.from(data.subarray(end));
      return data.subarray(0, end).toString("utf8").split("\n").flatMap(parse);
    } finally {
      closeSync(fd);
    }
  }
}

function parse(line: string): Record<string, any>[] {
  if (!line.trim()) return [];
  try {
    const value: unknown = JSON.parse(line);
    return value && typeof value === "object" ? [value as Record<string, any>] : [];
  } catch {
    return [];
  }
}

/** The first line of a file, or undefined if it is not complete JSON within `max` bytes. */
export function firstLine(file: string, max = 1024 * 1024): Record<string, any> | undefined {
  const fd = openSync(file, "r");
  try {
    const buffer = Buffer.alloc(Math.min(max, fstatSync(fd).size));
    const length = readSync(fd, buffer, 0, buffer.length, 0);
    const end = buffer.subarray(0, length).indexOf(10);
    return end < 0 ? undefined : parse(buffer.subarray(0, end).toString("utf8"))[0];
  } finally {
    closeSync(fd);
  }
}
