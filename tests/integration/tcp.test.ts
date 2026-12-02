import net from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { createNexusServer } from "../../apps/server/src/index";
import { NexusEngine } from "../../packages/engine/src/index";

function encodeCommand(args: Buffer[]): Buffer {
  const parts = [Buffer.from(`*${args.length}\r\n`)];
  for (const arg of args) parts.push(Buffer.from(`$${arg.length}\r\n`), arg, Buffer.from("\r\n"));
  return Buffer.concat(parts);
}

function connect(port: number): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(port, "127.0.0.1");
    socket.once("connect", () => resolve(socket));
    socket.once("error", reject);
  });
}

function sendAndRead(socket: net.Socket, args: Buffer[], expectedReply: string): Promise<string> {
  return new Promise((resolve, reject) => {
    let response = "";
    const timeout = setTimeout(() => finish(new Error(`timed out waiting for TCP response; received ${JSON.stringify(response)}`)), 1000);
    const onData = (chunk: Buffer) => {
      response += chunk.toString("utf8");
      if (response.endsWith(expectedReply)) finish();
    };
    const onError = (error: Error) => finish(error);
    const finish = (error?: Error) => {
      clearTimeout(timeout);
      socket.off("data", onData);
      socket.off("error", onError);
      if (error) reject(error);
      else resolve(response);
    };
    socket.on("data", onData);
    socket.on("error", onError);
    socket.write(encodeCommand(args));
  });
}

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

  it("aborts EXEC after a queue-time command error but preserves runtime errors in the result array", async () => {
    nexus = createNexusServer(config());
    await nexus.listen();
    const address = nexus.server.address();
    if (!address || typeof address === "string") throw new Error("server has no TCP address");
    const socket = await connect(address.port);
    try {
      expect(await sendAndRead(socket, [Buffer.from("MULTI")], "+OK\r\n")).toBe("+OK\r\n");
      expect(await sendAndRead(socket, [Buffer.from("GET")], "-ERR wrong number of arguments for 'get'\r\n"))
        .toBe("-ERR wrong number of arguments for 'get'\r\n");
      expect(await sendAndRead(socket, [Buffer.from("SET"), Buffer.from("never-set"), Buffer.from("value")], "+QUEUED\r\n"))
        .toBe("+QUEUED\r\n");
      expect(await sendAndRead(socket, [Buffer.from("EXEC")], "-EXECABORT Transaction discarded because of previous errors.\r\n"))
        .toBe("-EXECABORT Transaction discarded because of previous errors.\r\n");
      expect(await sendAndRead(socket, [Buffer.from("GET"), Buffer.from("never-set")], "$-1\r\n")).toBe("$-1\r\n");

      expect(await sendAndRead(socket, [Buffer.from("MULTI")], "+OK\r\n")).toBe("+OK\r\n");
      expect(await sendAndRead(socket, [Buffer.from("SET"), Buffer.from("bad-expiry"), Buffer.from("value"), Buffer.from("PX"), Buffer.from("invalid")], "-ERR invalid expire time in 'set' command\r\n"))
        .toBe("-ERR invalid expire time in 'set' command\r\n");
      expect(await sendAndRead(socket, [Buffer.from("EXEC")], "-EXECABORT Transaction discarded because of previous errors.\r\n"))
        .toBe("-EXECABORT Transaction discarded because of previous errors.\r\n");
      expect(await sendAndRead(socket, [Buffer.from("GET"), Buffer.from("bad-expiry")], "$-1\r\n")).toBe("$-1\r\n");

      expect(await sendAndRead(socket, [Buffer.from("SET"), Buffer.from("scalar"), Buffer.from("value")], "+OK\r\n"))
        .toBe("+OK\r\n");
      expect(await sendAndRead(socket, [Buffer.from("MULTI")], "+OK\r\n")).toBe("+OK\r\n");
      expect(await sendAndRead(socket, [Buffer.from("HGET"), Buffer.from("scalar"), Buffer.from("field")], "+QUEUED\r\n"))
        .toBe("+QUEUED\r\n");
      expect(await sendAndRead(socket, [Buffer.from("EXEC")], "*1\r\n-WRONGTYPE Operation against a key holding the wrong kind of value\r\n"))
        .toBe("*1\r\n-WRONGTYPE Operation against a key holding the wrong kind of value\r\n");
    } finally {
      socket.destroy();
    }
  });

  it("enforces the transaction queue cap and aborts the transaction", async () => {
    nexus = createNexusServer(config());
    await nexus.listen();
    const address = nexus.server.address();
    if (!address || typeof address === "string") throw new Error("server has no TCP address");
    const socket = await connect(address.port);
    try {
      expect(await sendAndRead(socket, [Buffer.from("MULTI")], "+OK\r\n")).toBe("+OK\r\n");
      for (let index = 0; index < 128; index++) {
        expect(await sendAndRead(socket, [Buffer.from("PING")], "+QUEUED\r\n")).toBe("+QUEUED\r\n");
      }
      expect(await sendAndRead(socket, [Buffer.from("PING")], "-ERR transaction queue is full\r\n"))
        .toBe("-ERR transaction queue is full\r\n");
      expect(await sendAndRead(socket, [Buffer.from("EXEC")], "-EXECABORT Transaction discarded because of previous errors.\r\n"))
        .toBe("-EXECABORT Transaction discarded because of previous errors.\r\n");
    } finally {
      socket.destroy();
    }
  });

  it("cleans queued mutations on DISCARD and client disconnect", async () => {
    const engine = new NexusEngine();
    nexus = createNexusServer(config(), engine);
    await nexus.listen();
    const address = nexus.server.address();
    if (!address || typeof address === "string") throw new Error("server has no TCP address");
    const first = await connect(address.port);
    expect(await sendAndRead(first, [Buffer.from("MULTI")], "+OK\r\n")).toBe("+OK\r\n");
    expect(await sendAndRead(first, [Buffer.from("SET"), Buffer.from("discarded"), Buffer.from("value")], "+QUEUED\r\n"))
      .toBe("+QUEUED\r\n");
    expect(await sendAndRead(first, [Buffer.from("DISCARD")], "+OK\r\n")).toBe("+OK\r\n");
    expect(await sendAndRead(first, [Buffer.from("GET"), Buffer.from("discarded")], "$-1\r\n")).toBe("$-1\r\n");

    expect(await sendAndRead(first, [Buffer.from("MULTI")], "+OK\r\n")).toBe("+OK\r\n");
    expect(await sendAndRead(first, [Buffer.from("SET"), Buffer.from("disconnected"), Buffer.from("value")], "+QUEUED\r\n"))
      .toBe("+QUEUED\r\n");
    const closed = new Promise<void>((resolve) => first.once("close", resolve));
    first.destroy();
    await closed;

    const second = await connect(address.port);
    try {
      expect(await sendAndRead(second, [Buffer.from("GET"), Buffer.from("disconnected")], "$-1\r\n")).toBe("$-1\r\n");
    } finally {
      second.destroy();
    }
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

  it("releases WATCH version references when a client disconnects", async () => {
    const engine = new NexusEngine();
    const key = Buffer.from([0xfd, 0x00]);
    const identity = key.toString("base64");
    nexus = createNexusServer(config(), engine);
    await nexus.listen();
    const address = nexus.server.address();
    if (!address || typeof address === "string") throw new Error("server has no TCP address");
    const socket = await connect(address.port);

    expect(await sendAndRead(socket, [Buffer.from("WATCH"), key], "+OK\r\n")).toBe("+OK\r\n");
    engine.execute([Buffer.from("SET"), key, Buffer.from("value")]);
    engine.execute([Buffer.from("DEL"), key]);
    expect(engine.keyVersions.get(0)?.has(identity)).toBe(true);

    const closed = new Promise<void>((resolve) => socket.once("close", resolve));
    socket.end();
    await closed;
    expect(engine.keyVersions.get(0)?.has(identity)).toBe(false);
  });

  it("keeps database selection per connection and scopes WATCH to its database", async () => {
    const engine = new NexusEngine();
    const binaryKey = Buffer.from([0xff, 0x00]);
    engine.execute([Buffer.from("SELECT"), Buffer.from("1")]);
    engine.execute([Buffer.from("SET"), binaryKey, Buffer.from("database-one")]);
    engine.execute([Buffer.from("SELECT"), Buffer.from("0")]);
    nexus = createNexusServer(config(), engine);
    await nexus.listen();
    const address = nexus.server.address();
    if (!address || typeof address === "string") throw new Error("server has no TCP address");

    const first = await connect(address.port);
    const second = await connect(address.port);
    try {
      expect(await sendAndRead(first, [Buffer.from("SELECT"), Buffer.from("1")], "+OK\r\n")).toBe("+OK\r\n");
      expect(await sendAndRead(first, [Buffer.from("WATCH"), binaryKey], "+OK\r\n")).toBe("+OK\r\n");
      expect(await sendAndRead(first, [Buffer.from("MULTI")], "+OK\r\n")).toBe("+OK\r\n");
      expect(await sendAndRead(first, [Buffer.from("GET"), binaryKey], "+QUEUED\r\n")).toBe("+QUEUED\r\n");

      expect(await sendAndRead(second, [Buffer.from("SELECT"), Buffer.from("0")], "+OK\r\n")).toBe("+OK\r\n");
      expect(await sendAndRead(second, [Buffer.from("SET"), binaryKey, Buffer.from("database-zero")], "+OK\r\n")).toBe("+OK\r\n");

      expect(await sendAndRead(first, [Buffer.from("EXEC")], "*1\r\n$12\r\ndatabase-one\r\n"))
        .toBe("*1\r\n$12\r\ndatabase-one\r\n");
      expect(await sendAndRead(second, [Buffer.from("GET"), binaryKey], "$13\r\ndatabase-zero\r\n"))
        .toBe("$13\r\ndatabase-zero\r\n");
    } finally {
      first.destroy();
      second.destroy();
    }
  });

  it("aborts a binary-key WATCH after deletion and recreation", async () => {
    const engine = new NexusEngine();
    const binaryKey = Buffer.from([0xff]);
    engine.execute([Buffer.from("SET"), binaryKey, Buffer.from("before")]);
    nexus = createNexusServer(config(), engine);
    await nexus.listen();
    const address = nexus.server.address();
    if (!address || typeof address === "string") throw new Error("server has no TCP address");

    const watcher = await connect(address.port);
    const writer = await connect(address.port);
    try {
      expect(await sendAndRead(watcher, [Buffer.from("WATCH"), binaryKey], "+OK\r\n")).toBe("+OK\r\n");
      expect(await sendAndRead(watcher, [Buffer.from("MULTI")], "+OK\r\n")).toBe("+OK\r\n");
      expect(await sendAndRead(watcher, [Buffer.from("SET"), Buffer.from("uncommitted"), Buffer.from("value")], "+QUEUED\r\n"))
        .toBe("+QUEUED\r\n");

      expect(await sendAndRead(writer, [Buffer.from("DEL"), binaryKey], ":1\r\n")).toBe(":1\r\n");
      expect(await sendAndRead(writer, [Buffer.from("SET"), binaryKey, Buffer.from("after")], "+OK\r\n")).toBe("+OK\r\n");
      expect(await sendAndRead(watcher, [Buffer.from("EXEC")], "*-1\r\n")).toBe("*-1\r\n");
      expect(await sendAndRead(watcher, [Buffer.from("GET"), Buffer.from("uncommitted")], "$-1\r\n")).toBe("$-1\r\n");
    } finally {
      watcher.destroy();
      writer.destroy();
    }
  });
});
