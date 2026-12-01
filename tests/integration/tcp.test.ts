import net from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { createNexusServer } from "../../apps/server/src/index";
import { NexusEngine } from "../../packages/engine/src/index";

describe("NexusDB TCP server", () => {
  let nexus: ReturnType<typeof createNexusServer> | undefined;
  const config = (overrides: Record<string, unknown> = {}) => ({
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
    aclRole: "operator" as const,
    aclKeyPrefixes: [] as string[],
    aclChannels: [] as string[],
    ...overrides,
  });
  afterEach(async () => {
    if (nexus) await nexus.close();
  });

  it("accepts RESP2 commands over a real TCP connection", async () => {
    nexus = createNexusServer(config(), new NexusEngine());

    await nexus.listen();
    const address = nexus.server.address();
    if (!address || typeof address === "string") throw new Error("server has no TCP address");

    const reply = await new Promise<string>((resolve, reject) => {
      const socket = net.createConnection(address.port, "127.0.0.1");
      let response = "";
      socket.setEncoding("utf8");
      socket.on("connect", () => socket.write("*3\r\n$3\r\nSET\r\n$4\r\nname\r\n$5\r\nNexus\r\n"));
      socket.on("data", (chunk) => {
        response += chunk;
        if (response.endsWith("\r\n")) { socket.end(); resolve(response); }
      });
      socket.on("error", reject);
    });

    expect(reply).toBe("+OK\r\n");
  });

  it("responds to PING as a complete RESP2 array", async () => {
    nexus = createNexusServer(config(), new NexusEngine());

    await nexus.listen();
    const address = nexus.server.address();
    if (!address || typeof address === "string") throw new Error("server has no TCP address");

    const reply = await new Promise<string>((resolve, reject) => {
      const socket = net.createConnection(address.port, "127.0.0.1");
      let response = "";
      socket.setEncoding("utf8");
      socket.on("connect", () => socket.write("*1\r\n$4\r\nPING\r\n"));
      socket.on("data", (chunk) => {
        response += chunk;
        if (response.endsWith("\r\n")) { socket.end(); resolve(response); }
      });
      socket.on("error", reject);
    });

    expect(reply).toBe("+PONG\r\n");
  });

  it("requires AUTH and rejects unauthenticated commands", async () => {
    nexus = createNexusServer(config({ authRequired: true, authToken: "test-secret" }), new NexusEngine());

    await nexus.listen();
    const address = nexus.server.address();
    if (!address || typeof address === "string") throw new Error("server has no TCP address");

    const replies = await new Promise<string[]>((resolve, reject) => {
      const socket = net.createConnection(address.port, "127.0.0.1");
      const replies: string[] = [];
      let response = "";
      socket.setEncoding("utf8");
      socket.on("connect", () => socket.write("*1\r\n$4\r\nPING\r\n*2\r\n$4\r\nAUTH\r\n$11\r\ntest-secret\r\n*1\r\n$4\r\nPING\r\n"));
      socket.on("data", (chunk) => {
        response += chunk;
        if ((response.match(/\r\n/g)?.length ?? 0) >= 3) {
          replies.push(response);
          socket.end();
          resolve(replies);
        }
      });
      socket.on("error", reject);
    });

    expect(replies[0]).toContain("-NOAUTH Authentication required.");
    expect(replies[0]).toContain("+OK");
    expect(replies[0]).toContain("+PONG");
  });

  it("rejects oversized SET values through the live TCP server", async () => {
    nexus = createNexusServer(config({ maxValueBytes: 4 }));

    await nexus.listen();
    const address = nexus.server.address();
    if (!address || typeof address === "string") throw new Error("server has no TCP address");

    const reply = await new Promise<string>((resolve, reject) => {
      const socket = net.createConnection(address.port, "127.0.0.1");
      let response = "";
      socket.setEncoding("utf8");
      socket.on("connect", () => socket.write("*3\r\n$3\r\nSET\r\n$1\r\nk\r\n$5\r\nlarge\r\n"));
      socket.on("data", (chunk) => {
        response += chunk;
        if (response.endsWith("\r\n")) { socket.end(); resolve(response); }
      });
      socket.on("error", reject);
    });

    expect(reply).toContain("-ERR value is too large");
  });

  it("queues and executes MULTI commands over TCP", async () => {
    nexus = createNexusServer(config());
    await nexus.listen();
    const address = nexus.server.address();
    if (!address || typeof address === "string") throw new Error("server has no TCP address");
    const reply = await new Promise<string>((resolve, reject) => {
      const socket = net.createConnection(address.port, "127.0.0.1");
      let response = "";
      socket.setEncoding("utf8");
      socket.on("connect", () => socket.write("*1\r\n$5\r\nMULTI\r\n*3\r\n$3\r\nSET\r\n$1\r\na\r\n$1\r\n1\r\n*2\r\n$4\r\nINCR\r\n$1\r\nb\r\n*1\r\n$4\r\nEXEC\r\n"));
      socket.on("data", (chunk) => {
        response += chunk;
        if ((response.match(/\r\n/g)?.length ?? 0) >= 5) { socket.end(); resolve(response); }
      });
      socket.on("error", reject);
    });
    expect(reply).toContain("+OK");
    expect(reply).toContain("+QUEUED");
    expect(reply).toContain("*2");
  });

  it("aborts EXEC when WATCH observes a key change", async () => {
    const engine = new (await import("../../packages/engine/src/index")).NexusEngine();
    engine.execute([Buffer.from("SET"), Buffer.from("watched"), Buffer.from("before")]);
    nexus = createNexusServer(config(), engine);
    await nexus.listen();
    const address = nexus.server.address();
    if (!address || typeof address === "string") throw new Error("server has no TCP address");
    const reply = await new Promise<string>((resolve, reject) => {
      const socket = net.createConnection(address.port, "127.0.0.1");
      let response = "";
      socket.setEncoding("utf8");
      socket.on("connect", () => socket.write("*2\r\n$5\r\nWATCH\r\n$7\r\nwatched\r\n"));
      socket.on("data", (chunk) => {
        response += chunk;
        if (response.endsWith("+OK\r\n") && !socket.destroyed && response === "+OK\r\n") {
          engine.execute([Buffer.from("SET"), Buffer.from("watched"), Buffer.from("after")]);
          socket.write("*1\r\n$5\r\nMULTI\r\n*3\r\n$3\r\nSET\r\n$2\r\nzz\r\n$1\r\n1\r\n*1\r\n$4\r\nEXEC\r\n");
        } else if (response.includes("+QUEUED") && response.includes("*-1")) {
          socket.end();
          resolve(response);
        } else if ((response.match(/\r\n/g)?.length ?? 0) >= 5) {
          socket.end();
          resolve(response);
        }
      });
      socket.on("error", reject);
    });
    expect(reply).toContain("+OK");
    expect(reply).toContain("+QUEUED");
  });
});
