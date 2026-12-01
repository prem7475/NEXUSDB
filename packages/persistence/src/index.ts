import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile, appendFile, open } from "node:fs/promises";
import path from "node:path";
import type { NexusEngine } from "@nexusdb/engine";

export async function saveSnapshot(engine: NexusEngine, dataDirectory: string, filename = "nexusdb.snapshot.json"): Promise<string> {
  await mkdir(dataDirectory, { recursive: true });
  const snapshot = engine.exportSnapshot();
  const body = JSON.stringify(snapshot);
  const checksum = createHash("sha256").update(body).digest("hex");
  const snapshotRecord = snapshot as Record<string, unknown>;
  const payload = JSON.stringify({ ...snapshotRecord, checksum });
  const destination = path.resolve(dataDirectory, filename);
  const temporary = `${destination}.${process.pid}.tmp`;
  await writeFile(temporary, payload, { encoding: "utf8", flag: "wx", mode: 0o600 });
  await rename(temporary, destination);
  return destination;
}

export async function restoreSnapshot(engine: NexusEngine, dataDirectory: string, filename = "nexusdb.snapshot.json"): Promise<boolean> {
  const source = path.resolve(dataDirectory, filename);
  let payload: string;
  try {
    payload = await readFile(source, "utf8");
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw cause;
  }
  const parsed = JSON.parse(payload) as Record<string, unknown> & { checksum?: string };
  const checksum = parsed.checksum;
  if (typeof checksum !== "string") throw new Error("ERR snapshot checksum missing");
  delete parsed.checksum;
  const body = JSON.stringify(parsed);
  if (createHash("sha256").update(body).digest("hex") !== checksum) throw new Error("ERR snapshot checksum mismatch");
  engine.restoreSnapshot(parsed);
  return true;
}

export type FsyncPolicy = "always" | "everysec" | "none";

export interface WalRecord {
  sequence: number;
  databaseIndex: number;
  operation: string;
  args: string[];
  absoluteExpiry: number | null;
}

export class WalWriter {
  private sequence = 0;
  private readonly filename: string;

  constructor(
    private readonly dataDirectory: string,
    private readonly policy: FsyncPolicy = "everysec",
  ) {
    this.filename = path.resolve(dataDirectory, "nexusdb.kvwal");
  }

  async append(record: Omit<WalRecord, "sequence">): Promise<number> {
    await mkdir(this.dataDirectory, { recursive: true });
    this.sequence++;
    const payload = JSON.stringify({ sequence: this.sequence, ...record });
    const checksum = createHash("sha256").update(payload).digest("hex");
    const frame = Buffer.concat([
      Buffer.from("KVWAL1"),
      Buffer.alloc(4),
      Buffer.from(payload),
      Buffer.from(checksum),
    ]);
    frame.writeUInt32BE(Buffer.byteLength(payload), 6);
    await appendFile(this.filename, frame, { mode: 0o600 });
    if (this.policy === "always") {
      const handle = await open(this.filename, "r+");
      try {
        await handle.sync();
      } finally {
        await handle.close();
      }
    }
    return this.sequence;
  }

  async replay(): Promise<{ records: WalRecord[]; completeFrames: number; corruptFrames: number }> {
    const records: WalRecord[] = [];
    let completeFrames = 0;
    let corruptFrames = 0;
    let payload: Buffer;
    try {
      payload = await readFile(this.filename);
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code === "ENOENT") return { records, completeFrames, corruptFrames };
      throw cause;
    }
    let offset = 0;
    while (offset + 10 <= payload.length) {
      if (!payload.subarray(offset, offset + 6).equals(Buffer.from("KVWAL1"))) throw new Error("ERR WAL magic mismatch");
      const length = payload.readUInt32BE(offset + 6);
      const end = offset + 10 + length + 64;
      if (payload.length < end) break;
      const payloadBytes = payload.subarray(offset + 10, offset + 10 + length);
      const checksumBytes = payload.subarray(offset + 10 + length, end).toString("ascii");
      const checksum = createHash("sha256").update(payloadBytes).digest("hex");
      if (checksum !== checksumBytes) { corruptFrames++; offset = end; continue; }
      const parsed = JSON.parse(payloadBytes.toString("utf8")) as WalRecord;
      records.push(parsed);
      completeFrames++;
      offset = end;
    }
    if (offset !== payload.length) corruptFrames++;
    return { records, completeFrames, corruptFrames };
  }
}
