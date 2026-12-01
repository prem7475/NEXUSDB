import { describe, expect, it } from "vitest";
import { NexusClient } from "../../packages/client/src/index";
import { createNexusServer } from "../../apps/server/src/index";
import { NexusEngine } from "../../packages/engine/src/index";

describe("NexusClient", () => {
  it("connects and executes typed commands over live TCP", async () => {
    const nexus = createNexusServer({
      host: "127.0.0.1",
      port: 0,
      maxConnections: 10,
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
    const client = new NexusClient({ host: "127.0.0.1", port: address.port, timeoutMs: 1000 });
    await client.connect();
    expect(await client.set("product", "tea", 60)).toBe("OK");
    expect(await client.sendCommand("TTL", ["product"])).toBeGreaterThan(0);
    expect((await client.get("product"))?.toString()).toBe("tea");
    expect(await client.ttl("product")).toBeGreaterThan(0);
    expect(await client.mget(["product", "missing"])).toEqual([Buffer.from("tea"), null]);
    await client.disconnect();
    await nexus.close();
  });
});
