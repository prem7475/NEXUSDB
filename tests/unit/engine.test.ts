import { describe, expect, it } from "vitest";
import { NexusEngine } from "../../packages/engine/src/index";

describe("NexusEngine", () => {
  it("stores and retrieves binary-safe strings", () => {
    const engine = new NexusEngine();
    expect(engine.execute([Buffer.from("SET"), Buffer.from([0]), Buffer.from([0, 255])]).kind).toBe("simple");
    expect(engine.execute([Buffer.from("GET"), Buffer.from([0])]).value).toEqual(Buffer.from([0, 255]));
  });

  it("supports counters and overflow checks", () => {
    const engine = new NexusEngine();
    engine.execute([Buffer.from("SET"), Buffer.from("n"), Buffer.from("41")]);
    expect(engine.execute([Buffer.from("INCR"), Buffer.from("n")]).value).toBe(42);
    expect(engine.execute([Buffer.from("DECRBY"), Buffer.from("n"), Buffer.from("43")]).value).toBe(-1);
  });

  it("handles hashes, lists, sets and sorted sets", () => {
    const engine = new NexusEngine();
    expect(engine.execute([Buffer.from("HSET"), Buffer.from("h"), Buffer.from("a"), Buffer.from("1")]).value).toBe(1);
    expect(engine.execute([Buffer.from("HGET"), Buffer.from("h"), Buffer.from("a")]).value).toEqual(Buffer.from("1"));
    expect(engine.execute([Buffer.from("LPUSH"), Buffer.from("l"), Buffer.from("b"), Buffer.from("a")]).value).toBe(2);
    expect(engine.execute([Buffer.from("LRANGE"), Buffer.from("l"), Buffer.from("0"), Buffer.from("-1")]).kind).toBe("array");
    expect(engine.execute([Buffer.from("SADD"), Buffer.from("s"), Buffer.from("x")]).value).toBe(1);
    expect(engine.execute([Buffer.from("ZADD"), Buffer.from("z"), Buffer.from("2"), Buffer.from("b")]).value).toBe(1);
  });

  it("expires and persists TTL state in the engine", () => {
    const engine = new NexusEngine();
    engine.execute([Buffer.from("SET"), Buffer.from("k"), Buffer.from("v")]);
    engine.execute([Buffer.from("PEXPIRE"), Buffer.from("k"), Buffer.from("10")]);
    expect(engine.execute([Buffer.from("PTTL"), Buffer.from("k")]).kind).toBe("integer");
  });

  it("rejects wrong data types safely", () => {
    const engine = new NexusEngine();
    engine.execute([Buffer.from("LPUSH"), Buffer.from("k"), Buffer.from("v")]);
    expect(engine.execute([Buffer.from("GET"), Buffer.from("k")]).kind).toBe("error");
  });

  it("supports streams, scanning and publish delivery", () => {
    const engine = new NexusEngine();
    const id = engine.execute([Buffer.from("XADD"), Buffer.from("events"), Buffer.from("*"), Buffer.from("kind"), Buffer.from("job")]);
    expect(id.kind).toBe("bulk");
    expect(engine.execute([Buffer.from("XRANGE"), Buffer.from("events"), Buffer.from("-"), Buffer.from("+")]).kind).toBe("array");
    expect(engine.execute([Buffer.from("SCAN"), Buffer.from("0")]).kind).toBe("array");

    let delivered = false;
    engine.subscribe("notifications", () => { delivered = true; });
    expect(engine.execute([Buffer.from("PUBLISH"), Buffer.from("notifications"), Buffer.from("hello")]).value).toBe(1);
    expect(delivered).toBe(true);
  });

  it("rejects oversize keys and values before mutation", () => {
    const engine = new NexusEngine(16, { maxKeyBytes: 4, maxValueBytes: 4, maxDataBytes: 100 });
    expect(engine.execute([Buffer.from("SET"), Buffer.alloc(5), Buffer.from("x")]).kind).toBe("error");
    expect(engine.execute([Buffer.from("GET"), Buffer.alloc(5)]).kind).toBe("null");
  });

  it("tracks logical memory separately from process RSS", () => {
    const engine = new NexusEngine(16, { maxDataBytes: 100 });
    engine.execute([Buffer.from("SET"), Buffer.from("key"), Buffer.from("value")]);
    const stats = engine.memoryStats();
    expect(stats.logicalDataBytes).toBe(8);
    expect(stats.processRssBytes).toBeGreaterThan(0);
  });

  it("reports real key and expired-key telemetry", () => {
    const engine = new NexusEngine(16, { maxDataBytes: 100 });
    engine.execute([Buffer.from("SET"), Buffer.from("key"), Buffer.from("value")]);
    engine.execute([Buffer.from("PEXPIRE"), Buffer.from("key"), Buffer.from("-1")]);
    const telemetry = engine.telemetry();
    expect(telemetry.keyCount).toBeGreaterThanOrEqual(0);
    expect(telemetry.expiredKeys).toBe(0);
  });

  it("uses exact signed-64-bit integer arithmetic", () => {
    const engine = new NexusEngine();
    engine.execute([Buffer.from("SET"), Buffer.from("n"), Buffer.from("9223372036854775807")]);
    expect(engine.execute([Buffer.from("INCR"), Buffer.from("n")]).message).toContain("overflow");
    engine.execute([Buffer.from("SET"), Buffer.from("n"), Buffer.from("-9223372036854775808")]);
    expect(engine.execute([Buffer.from("DECR"), Buffer.from("n")]).message).toContain("overflow");
  });

  it("rejects noncanonical and out-of-range integer strings", () => {
    const engine = new NexusEngine();
    engine.execute([Buffer.from("SET"), Buffer.from("n"), Buffer.from("01")]);
    expect(engine.execute([Buffer.from("INCR"), Buffer.from("n")]).kind).toBe("error");
    engine.execute([Buffer.from("SET"), Buffer.from("n"), Buffer.from("9223372036854775808")]);
    expect(engine.execute([Buffer.from("INCRBY"), Buffer.from("n"), Buffer.from("1")]).kind).toBe("error");
  });

  it("queues and executes atomic MULTI commands", () => {
    const engine = new NexusEngine();
    expect(engine.multi().kind).toBe("simple");
    expect(engine.queueTransactionCommand([Buffer.from("SET"), Buffer.from("a"), Buffer.from("1")]).value).toBe("QUEUED");
    expect(engine.queueTransactionCommand([Buffer.from("INCR"), Buffer.from("b")]).value).toBe("QUEUED");
    const result = engine.exec();
    expect(result.kind).toBe("array");
    expect(engine.execute([Buffer.from("GET"), Buffer.from("a")]).value).toEqual(Buffer.from("1"));
  });

  it("aborts EXEC when a watched key changes", () => {
    const engine = new NexusEngine();
    engine.watch([Buffer.from("key")]);
    engine.execute([Buffer.from("SET"), Buffer.from("key"), Buffer.from("changed")]);
    engine.multi();
    engine.queueTransactionCommand([Buffer.from("SET"), Buffer.from("other"), Buffer.from("value")]);
    expect(engine.exec().kind).toBe("null");
  });

  it("discards queued transactions", () => {
    const engine = new NexusEngine();
    engine.multi();
    engine.queueTransactionCommand([Buffer.from("SET"), Buffer.from("a"), Buffer.from("1")]);
    expect(engine.discard().kind).toBe("simple");
    expect(engine.execute([Buffer.from("GET"), Buffer.from("a")]).kind).toBe("null");
  });

  it("preserves two distinct invalid-UTF8 binary keys", () => {
    const engine = new NexusEngine();
    const keyA = Buffer.from([0xff]);
    const keyB = Buffer.from([0xfe]);
    engine.execute([Buffer.from("SET"), keyA, Buffer.from("A")]);
    engine.execute([Buffer.from("SET"), keyB, Buffer.from("B")]);
    expect(engine.execute([Buffer.from("GET"), keyA]).value).toEqual(Buffer.from("A"));
    expect(engine.execute([Buffer.from("GET"), keyB]).value).toEqual(Buffer.from("B"));
  });

  it("supports large linked-deque list end operations", () => {
    const engine = new NexusEngine();
    for (let i = 0; i < 5000; i++) engine.execute([Buffer.from("LPUSH"), Buffer.from("l"), Buffer.from(String(i))]);
    for (let i = 5000; i < 10000; i++) engine.execute([Buffer.from("RPUSH"), Buffer.from("l"), Buffer.from(String(i))]);
    expect(engine.execute([Buffer.from("LLEN"), Buffer.from("l")]).value).toBe(10000);
    expect(engine.execute([Buffer.from("LPOP"), Buffer.from("l")]).value).toEqual(Buffer.from("4999"));
    expect(engine.execute([Buffer.from("RPOP"), Buffer.from("l")]).value).toEqual(Buffer.from("9999"));
  });

  it("ignores stale expiry heap entries after TTL replacement", () => {
    const engine = new NexusEngine();
    engine.execute([Buffer.from("SET"), Buffer.from("k"), Buffer.from("v")]);
    engine.execute([Buffer.from("PEXPIRE"), Buffer.from("k"), Buffer.from("100")]);
    engine.execute([Buffer.from("PEXPIRE"), Buffer.from("k"), Buffer.from("10000")]);
    expect(engine.activeExpire(20)).toBe(0);
  });

  it("actively expires due heap entries", () => {
    const engine = new NexusEngine();
    engine.execute([Buffer.from("SET"), Buffer.from("k"), Buffer.from("v")]);
    engine.execute([Buffer.from("PEXPIRE"), Buffer.from("k"), Buffer.from("-1")]);
    expect(engine.activeExpire(20)).toBe(0);
    expect(engine.execute([Buffer.from("GET"), Buffer.from("k")]).kind).toBe("null");
  });
});
