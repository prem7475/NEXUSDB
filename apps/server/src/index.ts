import net from "node:net";
import { timingSafeEqual } from "node:crypto";
import { NexusEngine, validateCommandArgs } from "@nexusdb/engine";
import { RespParser, serializeResp } from "@nexusdb/protocol";
import { restoreSnapshot, saveSnapshot } from "@nexusdb/persistence";
import { EngineAclPolicy, type EngineRole } from "@nexusdb/security";
import { NexusObservability } from "@nexusdb/observability";
import { z } from "zod";

export interface ServerConfig {
  host: string;
  port: number;
  maxConnections: number;
  maxRequestBytes: number;
  idleTimeoutMs: number;
  dataDirectory: string;
  authRequired: boolean;
  authToken: string;
  maxKeyBytes: number;
  maxValueBytes: number;
  maxDataBytes: number;
  aclRole: EngineRole;
  aclKeyPrefixes: readonly string[];
  aclChannels: readonly string[];
}

export function parseServerConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const configSchema = z.object({
    host: z.enum(["127.0.0.1", "::1", "0.0.0.0"]),
    port: z.coerce.number().int().min(1).max(65535),
    maxConnections: z.coerce.number().int().min(1).max(100000),
    maxRequestBytes: z.coerce.number().int().min(1024).max(64 * 1024 * 1024),
    idleTimeoutMs: z.coerce.number().int().min(1000).max(24 * 60 * 60 * 1000),
    dataDirectory: z.string().trim().min(1).max(4096).refine((value) => {
      const normalized = value.replace(/\\/g, "/");
      const absoluteAllowed = normalized === "/app/data" || normalized.startsWith("/app/data/") || normalized === "/var/lib/nexusdb" || normalized.startsWith("/var/lib/nexusdb/");
      const traversalSafe = !normalized.includes("../") && !normalized.includes("/..");
      return traversalSafe && (!normalized.startsWith("/") || absoluteAllowed);
    }, "NEXUSDB_DATA_DIR must stay within a relative workspace path"),
    authRequired: z.enum(["true", "false"]).transform((value) => value === "true"),
    authToken: z.string().max(4096),
    maxKeyBytes: z.coerce.number().int().min(16).max(64 * 1024),
    maxValueBytes: z.coerce.number().int().min(16).max(16 * 1024 * 1024),
    maxDataBytes: z.coerce.number().int().min(1024).max(1024 * 1024 * 1024),
    aclRole: z.enum(["operator","readwrite","readonly","monitoring","replication"]),
    aclKeyPrefixes: z.string().transform((value) => value ? value.split(",").map((prefix) => prefix.trim()).filter(Boolean) : []),
    aclChannels: z.string().transform((value) => value ? value.split(",").map((channel) => channel.trim()).filter(Boolean) : []),
  }).refine((value) => !value.authRequired || value.authToken.length >= 16, {
    message: "NEXUSDB_AUTH_TOKEN must contain at least 16 characters when authentication is enabled",
  });

  const parsed = configSchema.safeParse({
    host: env.NEXUSDB_HOST ?? "127.0.0.1",
    port: env.NEXUSDB_PORT ?? "6380",
    maxConnections: env.NEXUSDB_MAX_CONNECTIONS ?? "10000",
    maxRequestBytes: env.NEXUSDB_MAX_REQUEST_BYTES ?? "16777216",
    idleTimeoutMs: env.NEXUSDB_IDLE_TIMEOUT_MS ?? "300000",
    dataDirectory: env.NEXUSDB_DATA_DIR ?? ".data",
    authRequired: env.NEXUSDB_REQUIRE_AUTH ?? "false",
    authToken: env.NEXUSDB_AUTH_TOKEN ?? "",
    maxKeyBytes: env.NEXUSDB_MAX_KEY_BYTES ?? "1024",
    maxValueBytes: env.NEXUSDB_MAX_VALUE_BYTES ?? "1048576",
    maxDataBytes: env.NEXUSDB_MAX_DATA_BYTES ?? "67108864",
    aclRole: env.NEXUSDB_ACL_ROLE ?? "operator",
    aclKeyPrefixes: env.NEXUSDB_ACL_KEY_PREFIXES ?? "",
    aclChannels: env.NEXUSDB_ACL_CHANNELS ?? "",
  });
  if (!parsed.success) throw new Error(`Invalid server configuration: ${parsed.error.issues.map((issue) => issue.message).join("; ")}`);
  return parsed.data;
}

export function createNexusServer(config: ServerConfig, engine?: NexusEngine) {
  const boundedEngine = engine ?? new NexusEngine(16, {
    maxKeyBytes: config.maxKeyBytes,
    maxValueBytes: config.maxValueBytes,
    maxDataBytes: config.maxDataBytes,
  });
  const aclPolicy = new EngineAclPolicy({
    role: config.aclRole,
    databases: new Set(boundedEngine.databases.keys()),
    keyPrefixes: config.aclKeyPrefixes.map((prefix) => Buffer.from(prefix)),
    channels: config.aclChannels.map((channel) => Buffer.from(channel)),
    deniedCommands: new Set(["FLUSHALL","FLUSHDB","CONFIG","SAVE","BGSAVE"]),
  });
  let connections = 0;
  const observability = new NexusObservability();
  if (config.authRequired && config.authToken.length === 0) throw new Error("NEXUSDB_AUTH_TOKEN is required when authentication is enabled");
  const server = net.createServer((socket) => {
    if (connections >= config.maxConnections) {
      socket.destroy();
      return;
    }
    connections++;
    observability.connections.set(connections);
    socket.setTimeout(config.idleTimeoutMs);
    const parser = new RespParser(config.maxRequestBytes);
    let authenticated = !config.authRequired;
    let transactionQueue: Buffer[][] | null = null;
    let transactionQueueAborted = false;
    let selectedDatabase = boundedEngine.selectedDatabase;
    const watchedVersions = new Map<string, { key: Buffer; databaseIndex: number; version: number }>();
    const executeForClient = (commandArgs: Buffer[]) => {
      const previousDatabase = boundedEngine.selectedDatabase;
      boundedEngine.selectedDatabase = selectedDatabase;
      try {
        const result = boundedEngine.execute(commandArgs);
        selectedDatabase = boundedEngine.selectedDatabase;
        return result;
      } finally {
        boundedEngine.selectedDatabase = previousDatabase;
      }
    };
    const releaseWatchedVersions = () => {
      for (const { key, databaseIndex } of watchedVersions.values()) {
        boundedEngine.unwatchKey(key, databaseIndex);
      }
      watchedVersions.clear();
    };

    socket.on("timeout", () => socket.end());
    socket.on("close", () => {
      transactionQueue = null;
      transactionQueueAborted = false;
      releaseWatchedVersions();
      connections--;
      observability.connections.set(connections);
    });
    socket.on("error", () => socket.destroy());
    socket.on("data", (chunk: Buffer) => {
      try {
        const requests = parser.push(chunk);
        for (const request of requests) {
          const args = request.map((item) => Buffer.isBuffer(item) ? item : Buffer.from(String(item ?? "")));
          const command = args[0]?.toString("utf8").toUpperCase() ?? "";
          if (!authenticated && command !== "AUTH") {
            socket.write(Buffer.from("-NOAUTH Authentication required.\r\n"));
            continue;
          }
          if (command === "AUTH") {
            if (args.length !== 2) {
              socket.write(Buffer.from("-ERR wrong number of arguments for 'auth'\r\n"));
              continue;
            }
            const supplied = args[1];
            const expected = Buffer.from(config.authToken);
            authenticated = supplied.length === expected.length && timingSafeEqual(supplied, expected);
            socket.write(Buffer.from(authenticated ? "+OK\r\n" : "-ERR invalid password\r\n"));
            continue;
          }
          const authorization = aclPolicy.authorize(command, args.slice(1), selectedDatabase);
          if (!authorization.allowed) {
            if (transactionQueue !== null) transactionQueueAborted = true;
            socket.write(Buffer.from(`-${authorization.message}\r\n`));
            continue;
          }
          if (command === "MULTI") {
            if (transactionQueue !== null) {
              transactionQueueAborted = true;
              socket.write(Buffer.from("-ERR MULTI calls can not be nested\r\n"));
            } else {
              transactionQueue = [];
              transactionQueueAborted = false;
              socket.write(Buffer.from("+OK\r\n"));
            }
            continue;
          }
          if (command === "DISCARD") {
            if (transactionQueue === null) socket.write(Buffer.from("-ERR DISCARD without MULTI\r\n"));
            else {
              transactionQueue = null;
              transactionQueueAborted = false;
              releaseWatchedVersions();
              socket.write(Buffer.from("+OK\r\n"));
            }
            continue;
          }
          if (command === "WATCH") {
            if (transactionQueue !== null) {
              transactionQueueAborted = true;
              socket.write(Buffer.from("-ERR WATCH inside MULTI is not allowed\r\n"));
            }
            else if (args.length < 2) socket.write(Buffer.from("-ERR wrong number of arguments for 'watch'\r\n"));
            else {
              for (const key of args.slice(1)) {
                const identity = `${selectedDatabase}:${key.toString("base64")}`;
                if (!watchedVersions.has(identity)) {
                  watchedVersions.set(identity, {
                    key,
                    databaseIndex: selectedDatabase,
                    version: boundedEngine.watchKey(key, selectedDatabase),
                  });
                }
              }
              socket.write(Buffer.from("+OK\r\n"));
            }
            continue;
          }
          if (command === "UNWATCH") {
            releaseWatchedVersions();
            socket.write(Buffer.from("+OK\r\n"));
            continue;
          }
          if (command === "EXEC") {
            if (transactionQueue === null) socket.write(Buffer.from("-ERR EXEC without MULTI\r\n"));
            else if (transactionQueueAborted) {
              transactionQueue = null;
              transactionQueueAborted = false;
              releaseWatchedVersions();
              socket.write(Buffer.from("-EXECABORT Transaction discarded because of previous errors.\r\n"));
            }
            else {
              const conflicted = [...watchedVersions.values()].some(({ key, databaseIndex, version }) =>
                boundedEngine.keyVersion(key, databaseIndex) !== version,
              );
              if (conflicted) socket.write(Buffer.from("*-1\r\n"));
              else {
                let authorizationDatabase = selectedDatabase;
                const denied = transactionQueue.find((queued) => {
                  const queuedCommand = queued[0]?.toString("utf8").toUpperCase() ?? "";
                  const allowed = aclPolicy.authorize(queuedCommand, queued.slice(1), authorizationDatabase).allowed;
                  if (allowed && queuedCommand === "SELECT" && queued.length === 2) {
                    const targetDatabase = Number(queued[1].toString("utf8"));
                    if (Number.isInteger(targetDatabase) && boundedEngine.databases.has(targetDatabase)) {
                      authorizationDatabase = targetDatabase;
                    }
                  }
                  return !allowed;
                });
                if (denied) {
                  socket.write(Buffer.from("-NOPERM transaction contains a denied command\r\n"));
                  transactionQueue = null;
                  transactionQueueAborted = false;
                  releaseWatchedVersions();
                  continue;
                }
                const replies = transactionQueue.map((queued) => executeForClient(queued));
                const encoded = replies.map((result) => {
                  if (result.kind === "error") return Buffer.from(`-${result.message}\r\n`);
                  if (result.kind === "simple") return Buffer.from(`+${String(result.value)}\r\n`);
                  if (result.kind === "integer") return Buffer.from(`:${String(result.value)}\r\n`);
                  if (result.kind === "bulk") return serializeResp(result.value as Buffer | null);
                  if (result.kind === "null") return Buffer.from("$-1\r\n");
                  return serializeResp(result.value);
                });
                socket.write(Buffer.concat([Buffer.from(`*${encoded.length}\r\n`), ...encoded]));
              }
              transactionQueue = null;
              transactionQueueAborted = false;
              releaseWatchedVersions();
            }
            continue;
          }
          if (transactionQueue !== null) {
            const validationError = validateCommandArgs(args);
            if (validationError) {
              transactionQueueAborted = true;
              socket.write(Buffer.from(`-${validationError.message ?? "ERR invalid command"}\r\n`));
            } else if (transactionQueue.length >= 128) {
              transactionQueueAborted = true;
              socket.write(Buffer.from("-ERR transaction queue is full\r\n"));
            } else {
              transactionQueue.push(args);
              socket.write(Buffer.from("+QUEUED\r\n"));
            }
            continue;
          }
          if (command === "SAVE") {
            if (args.length !== 1) {
              socket.write(Buffer.from("-ERR wrong number of arguments for 'save'\r\n"));
              continue;
            }
            void saveSnapshot(boundedEngine, config.dataDirectory).then(() => socket.write(Buffer.from("+OK\r\n"))).catch((cause) => {
              const message = cause instanceof Error ? cause.message : "ERR snapshot failed";
              socket.write(Buffer.from(`-ERR ${message}\r\n`));
            });
            continue;
          }
          const startedAt = performance.now();
          const result = executeForClient(args);
          observability.recordCommand(command, result.kind === "error" ? "error" : "success", performance.now() - startedAt);
          let response: Buffer;
          if (result.kind === "error") response = Buffer.from(`-${result.message}\r\n`);
          else if (result.kind === "simple") response = Buffer.from(`+${String(result.value)}\r\n`);
          else if (result.kind === "integer") response = Buffer.from(`:${String(result.value)}\r\n`);
          else if (result.kind === "bulk") response = serializeResp(result.value as Buffer | null);
          else if (result.kind === "null") response = Buffer.from("$-1\r\n");
          else response = serializeResp(result.value);
          if (!socket.write(response)) socket.pause();
        }
      } catch (cause) {
        const message = cause instanceof Error ? cause.message : "ERR protocol error";
        socket.write(Buffer.from(`-${message}\r\n`));
      }
    });
    socket.on("drain", () => socket.resume());
  });
  return {
    server,
    observability,
    listen: async () => {
      await restoreSnapshot(boundedEngine, config.dataDirectory);
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(config.port, config.host, () => { server.off("error", reject); resolve(); });
      });
    },
    close: () => new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    }),
  };
}

const entryFile = process.argv[1]?.replace(/\\/g, "/");
if (entryFile && (import.meta.url === `file://${entryFile}` || import.meta.url.endsWith(entryFile.replace(/^.*[/:]/, "")))) {
  const config = parseServerConfig();
  const nexus = createNexusServer(config);
  nexus.listen().then(() => console.log(`NexusDB listening on ${config.host}:${config.port}`));
  const shutdown = () => nexus.close().finally(() => process.exit(0));
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}
