import { describe, expect, it } from "vitest";
import { createNexusServer } from "../../apps/server/src/index";
import { runTcpBenchmark } from "../../apps/server/src/benchmark";

describe("TCP benchmark harness", () => {
  it("runs a bounded live SET workload", async () => {
    const nexus = createNexusServer({
      host: "127.0.0.1",
      port: 0,
      maxConnections: 20,
      maxRequestBytes: 1024,
      idleTimeoutMs: 1000,
      dataDirectory: ".data-test",
      authRequired: false,
      authToken: "",
      maxKeyBytes: 1024,
      maxValueBytes: 1048576,
      maxDataBytes: 67108864,
      aclRole: "operator",
      aclKeyPrefixes: [],
      aclChannels: [],
    });
    await nexus.listen();
    const address = nexus.server.address();
    if (!address || typeof address === "string") throw new Error("server has no TCP address");
    const result = await runTcpBenchmark({
      host: "127.0.0.1",
      port: address.port,
      payloadBytes: 16,
      operations: 20,
      warmup: 5,
      concurrency: 4,
    });
    expect(result.operations).toBe(20);
    expect(result.errors).toBe(0);
    expect(result.throughput).toBeGreaterThan(0);
    await nexus.close();
  });
});
