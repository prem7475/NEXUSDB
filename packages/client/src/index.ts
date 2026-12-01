import net from "node:net";
import type { Socket } from "node:net";

export interface NexusClientOptions {
  host: string;
  port: number;
  auth?: string;
  timeoutMs?: number;
  maxPending?: number;
  reconnect?: boolean;
}

export class NexusClient {
  private socket: Socket | null = null;
  private buffer = Buffer.alloc(0);
  private readonly pending: Array<{ resolve: (value: unknown) => void; reject: (error: Error) => void }> = [];
  private connected = false;

  constructor(private readonly options: NexusClientOptions) {}

  async connect(): Promise<void> {
    if (this.connected) return;
    await new Promise<void>((resolve, reject) => {
      const socket = net.createConnection({ host: this.options.host, port: this.options.port });
      socket.setTimeout(this.options.timeoutMs ?? 5000);
      socket.once("connect", () => {
        this.socket = socket;
        this.connected = true;
        socket.on("data", (chunk) => this.read(chunk));
        socket.on("error", (error) => this.rejectPending(error));
        socket.on("close", () => {
          this.connected = false;
          this.rejectPending(new Error("NexusDB connection closed"));
        });
        resolve();
      });
      socket.once("error", reject);
    });
    if (this.options.auth) await this.sendCommand("AUTH", [this.options.auth]);
  }

  async disconnect(): Promise<void> {
    this.connected = false;
    this.socket?.destroy();
    this.socket = null;
  }

  async sendCommand(command: string, args: Array<string | Buffer> = []): Promise<unknown> {
    if (!this.socket || !this.connected) throw new Error("NexusDB client is not connected");
    if (this.pending.length >= (this.options.maxPending ?? 128)) throw new Error("NexusDB pending request limit reached");
    const encoded = [Buffer.from(command), ...args.map((arg) => Buffer.isBuffer(arg) ? arg : Buffer.from(arg))];
    const frame = Buffer.concat([Buffer.from(`*${encoded.length}\r\n`), ...encoded.map((item) => Buffer.concat([Buffer.from(`$${item.length}\r\n`), item, Buffer.from("\r\n")]))]);
    return new Promise((resolve, reject) => {
      this.pending.push({ resolve, reject });
      if (!this.socket?.write(frame)) this.socket?.once("drain", () => undefined);
    });
  }

  async get(key: string): Promise<Buffer | null> {
    return await this.sendCommand("GET", [key]) as Buffer | null;
  }

  async set(key: string, value: string | Buffer, ttlSeconds?: number): Promise<string> {
    const args: Array<string | Buffer> = [key, value];
    if (ttlSeconds !== undefined) args.push("EX", String(ttlSeconds));
    return await this.sendCommand("SET", args) as string;
  }

  async del(key: string): Promise<number> {
    return await this.sendCommand("DEL", [key]) as number;
  }

  async expire(key: string, seconds: number): Promise<number> {
    return await this.sendCommand("EXPIRE", [key, String(seconds)]) as number;
  }

  async ttl(key: string): Promise<number> {
    return await this.sendCommand("TTL", [key]) as number;
  }

  async incr(key: string): Promise<number> {
    return await this.sendCommand("INCR", [key]) as number;
  }

  async mget(keys: string[]): Promise<Array<Buffer | null>> {
    return await this.sendCommand("MGET", keys) as Array<Buffer | null>;
  }

  async mset(entries: Record<string, string | Buffer>): Promise<string> {
    const args: Array<string | Buffer> = [];
    for (const [key, value] of Object.entries(entries)) args.push(key, value);
    return await this.sendCommand("MSET", args) as string;
  }

  private read(chunk: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    while (this.pending.length > 0 && this.buffer.length > 0) {
      const parsed = this.parseReply();
      if (!parsed.complete) break;
      const pending = this.pending.shift();
      if (parsed.error) pending?.reject(new Error(parsed.error));
      else pending?.resolve(parsed.value);
      this.buffer = this.buffer.subarray(parsed.consumed);
    }
  }

  private parseReply(): { complete: boolean; consumed: number; value?: unknown; error?: string } {
    if (this.buffer.length === 0) return { complete: false, consumed: 0 };
    const marker = this.buffer[0];
    const lineEnd = this.buffer.indexOf("\r\n");
    if (lineEnd < 0) return { complete: false, consumed: 0 };
    if (marker === 43 || marker === 58) {
      const body = this.buffer.subarray(1, lineEnd).toString("utf8");
      return marker === 58
        ? { complete: true, consumed: lineEnd + 2, value: Number(body) }
        : { complete: true, consumed: lineEnd + 2, value: body };
    }
    if (marker === 45) return { complete: true, consumed: lineEnd + 2, error: this.buffer.subarray(1, lineEnd).toString("utf8") };
    if (marker === 36) {
      const length = Number(this.buffer.subarray(1, lineEnd).toString("ascii"));
      if (length === -1) return { complete: true, consumed: lineEnd + 2, value: null };
      const total = lineEnd + 2 + length + 2;
      if (this.buffer.length < total) return { complete: false, consumed: 0 };
      return { complete: true, consumed: total, value: this.buffer.subarray(lineEnd + 2, lineEnd + 2 + length) };
    }
    if (marker === 42) {
      const count = Number(this.buffer.subarray(1, lineEnd).toString("ascii"));
      if (count === -1) return { complete: true, consumed: lineEnd + 2, value: null };
      const saved = this.buffer;
      let offset = lineEnd + 2;
      const values: unknown[] = [];
      for (let i = 0; i < count; i++) {
        this.buffer = saved.subarray(offset);
        const parsed = this.parseReply();
        if (!parsed.complete) { this.buffer = saved; return { complete: false, consumed: 0 }; }
        if (parsed.error) { this.buffer = saved; return parsed; }
        values.push(parsed.value);
        offset += parsed.consumed;
      }
      this.buffer = saved;
      return { complete: true, consumed: offset, value: values };
    }
    return { complete: false, consumed: 0 };
  }

  private rejectPending(error: Error): void {
    while (this.pending.length > 0) this.pending.shift()?.reject(error);
  }
}
