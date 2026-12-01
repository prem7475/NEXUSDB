import os from "node:os";
import path from "node:path";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { afterEach, describe, expect, it } from "vitest";
import { NexusEngine } from "../../packages/engine/src/index";
import { restoreSnapshot, saveSnapshot, WalWriter } from "../../packages/persistence/src/index";

describe("NexusDB snapshots", () => {
  const directories: string[] = [];
  afterEach(async () => {
    await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
  });

  it("saves and restores string and hash data atomically", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "nexusdb-"));
    directories.push(directory);
    const source = new NexusEngine();
    source.execute([Buffer.from("SET"), Buffer.from("key"), Buffer.from("value")]);
    source.execute([Buffer.from("HSET"), Buffer.from("hash"), Buffer.from("field"), Buffer.from("item")]);
    await saveSnapshot(source, directory);

    const restored = new NexusEngine();
    expect(await restoreSnapshot(restored, directory)).toBe(true);
    expect(restored.execute([Buffer.from("GET"), Buffer.from("key")]).value).toEqual(Buffer.from("value"));
    expect(restored.execute([Buffer.from("HGET"), Buffer.from("hash"), Buffer.from("field")]).value).toEqual(Buffer.from("item"));
  });

  it("rejects corrupted snapshot checksums", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "nexusdb-"));
    directories.push(directory);
    await writeFile(path.join(directory, "nexusdb.snapshot.json"), "{\"format\":\"nexusdb-snapshot\",\"version\":1,\"databases\":[],\"checksum\":\"bad\"}");
    await expect(restoreSnapshot(new NexusEngine(), directory)).rejects.toThrow("checksum mismatch");
  });

  it("writes and replays sequence-numbered WAL frames", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "nexusdb-wal-"));
    directories.push(directory);
    const wal = new WalWriter(directory, "always");
    expect(await wal.append({ databaseIndex: 0, operation: "SET", args: ["key", "value"], absoluteExpiry: null })).toBe(1);
    expect(await wal.append({ databaseIndex: 0, operation: "DEL", args: ["key"], absoluteExpiry: null })).toBe(2);
    const replay = await wal.replay();
    expect(replay.completeFrames).toBe(2);
    expect(replay.records.map((record) => record.operation)).toEqual(["SET", "DEL"]);
  });

  it("detects a corrupted WAL checksum without replaying it", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "nexusdb-wal-"));
    directories.push(directory);
    const wal = new WalWriter(directory, "always");
    await wal.append({ databaseIndex: 0, operation: "SET", args: ["key", "value"], absoluteExpiry: null });
    const { readFile, writeFile } = await import("node:fs/promises");
    const file = path.join(directory, "nexusdb.kvwal");
    const data = await readFile(file);
    data[data.length - 1] = data[data.length - 1] ^ 1;
    await writeFile(file, data);
    const replay = await wal.replay();
    expect(replay.corruptFrames).toBe(1);
    expect(replay.records).toHaveLength(0);
  });
});
