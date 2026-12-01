import { Buffer } from "node:buffer";

export type RespValue = string | number | Buffer | RespValue[] | null;

export class RespParser {
  private buffer = Buffer.alloc(0);
  private readonly maxSize: number;
  private readonly maxArrayItems: number;
  private readonly maxDepth: number;

  constructor(maxSize = 16 * 1024 * 1024, maxArrayItems = 1024, maxDepth = 16) {
    this.maxSize = maxSize;
    this.maxArrayItems = maxArrayItems;
    this.maxDepth = maxDepth;
  }

  push(chunk: Buffer): RespValue[][] {
    if (this.buffer.length + chunk.length > this.maxSize) throw new Error("ERR request too large");
    this.buffer = Buffer.concat([this.buffer, chunk]);
    const requests: RespValue[][] = [];
    while (this.buffer.length > 0) {
      const parsed = this.parseValue(0);
      if (parsed.complete === false) break;
      if (!Array.isArray(parsed.value)) throw new Error("ERR unsupported request type");
      requests.push(parsed.value.map((item) => item));
      this.buffer = this.buffer.subarray(parsed.consumed);
    }
    return requests;
  }

  private parseValue(depth = 0): { complete: false } | { complete: true; value: RespValue; consumed: number } {
    if (this.buffer.length === 0) return { complete: false };
    if (depth > this.maxDepth) throw new Error("ERR Protocol error: maximum nesting depth exceeded");
    const type = this.buffer[0];
    if (type === 42) return this.parseArray(depth);
    if (type === 36) return this.parseBulk();
    if (type === 43) return this.parseLine("simple");
    if (type === 58) return this.parseLine("integer");
    if (type === 45) return this.parseLine("error");
    throw new Error("ERR Protocol error: invalid RESP type");
  }

  private line(): { line: Buffer; consumed: number } | null {
    const end = this.buffer.indexOf("\r\n");
    if (end < 0) return null;
    return { line: this.buffer.subarray(1, end), consumed: end + 2 };
  }

  private parseLine(kind: "simple" | "integer" | "error"): { complete: false } | { complete: true; value: RespValue; consumed: number } {
    const found = this.line();
    if (!found) return { complete: false };
    if (kind === "integer") {
      const value = Number(found.line.toString("ascii"));
      if (!Number.isSafeInteger(value)) throw new Error("ERR invalid integer");
      return { complete: true, value, consumed: found.consumed };
    }
    if (kind === "error") throw new Error("ERR Protocol error: " + found.line.toString("utf8"));
    return { complete: true, value: found.line.toString("utf8"), consumed: found.consumed };
  }

  private parseBulk(): { complete: false } | { complete: true; value: RespValue; consumed: number } {
    const headerEnd = this.buffer.indexOf("\r\n");
    if (headerEnd < 0) return { complete: false };
    const length = Number(this.buffer.subarray(1, headerEnd).toString("ascii"));
    if (!Number.isSafeInteger(length) || length < -1) throw new Error("ERR invalid bulk length");
    if (length > this.maxSize) throw new Error("ERR Protocol error: bulk string exceeds maximum size");
    if (length === -1) return { complete: true, value: null, consumed: headerEnd + 2 };
    const total = headerEnd + 2 + length + 2;
    if (this.buffer.length < total) return { complete: false };
    if (this.buffer[headerEnd + 2 + length] !== 13 || this.buffer[headerEnd + 3 + length] !== 10) throw new Error("ERR Protocol error: invalid bulk string");
    return { complete: true, value: this.buffer.subarray(headerEnd + 2, headerEnd + 2 + length), consumed: total };
  }

  private parseArray(depth: number): { complete: false } | { complete: true; value: RespValue[]; consumed: number } {
    const headerEnd = this.buffer.indexOf("\r\n");
    if (headerEnd < 0) return { complete: false };
    const count = Number(this.buffer.subarray(1, headerEnd).toString("ascii"));
    if (!Number.isSafeInteger(count) || count < -1) throw new Error("ERR invalid array length");
    if (count > this.maxArrayItems) throw new Error("ERR Protocol error: array exceeds maximum item count");
    if (count === -1) return { complete: true, value: [], consumed: headerEnd + 2 };
    let offset = headerEnd + 2;
    const saved = this.buffer;
    const values: RespValue[] = [];
    for (let i = 0; i < count; i++) {
      this.buffer = saved.subarray(offset);
      const parsed = this.parseValue(depth + 1);
      if (parsed.complete === false) {
        this.buffer = saved;
        return { complete: false };
      }
      values.push(parsed.value);
      offset += parsed.consumed;
    }
    this.buffer = saved;
    return { complete: true, value: values, consumed: offset };
  }
}

export function serializeResp(value: unknown): Buffer {
  if (value === null) return Buffer.from("$-1\r\n");
  if (typeof value === "string") return Buffer.concat([Buffer.from("+"), Buffer.from(value.replace(/\r|\n/g, " "), "utf8"), Buffer.from("\r\n")]);
  if (typeof value === "number") return Buffer.from(`:${Math.trunc(value)}\r\n`);
  if (Buffer.isBuffer(value)) {
    return Buffer.concat([Buffer.from(`$${value.length}\r\n`), value, Buffer.from("\r\n")]);
  }
  if (Array.isArray(value)) return Buffer.concat([Buffer.from(`*${value.length}\r\n`), ...value.map(serializeResp)]);
  throw new Error("unsupported response type");
}
