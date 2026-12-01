export type EngineRole = "operator" | "readwrite" | "readonly" | "monitoring" | "replication";

export interface EngineAcl {
  role: EngineRole;
  databases: ReadonlySet<number>;
  keyPrefixes: readonly Buffer[];
  channels: readonly Buffer[];
  deniedCommands: ReadonlySet<string>;
}

export class EngineAclPolicy {
  constructor(private readonly acl: EngineAcl) {}

  authorize(command: string, args: readonly Buffer[], databaseIndex: number): { allowed: true } | { allowed: false; message: string } {
    const normalized = command.toUpperCase();
    if (this.acl.deniedCommands.has(normalized)) return { allowed: false, message: "NOPERM this command is denied" };
    if (!this.acl.databases.has(databaseIndex)) return { allowed: false, message: "NOPERM database is not allowed" };
    const keyExtraction = this.extractKeys(normalized, args);
    for (const key of keyExtraction.keys) {
      if (!this.matchesPrefix(key)) return { allowed: false, message: "NOPERM key is not allowed" };
    }
    for (const channel of keyExtraction.channels) {
      if (!this.acl.channels.some((allowed) => channel.subarray(0, allowed.length).equals(allowed))) return { allowed: false, message: "NOPERM channel is not allowed" };
    }
    if (normalized === "PUBLISH" && this.acl.role === "readonly") return { allowed: false, message: "NOPERM write command is not allowed" };
    if (this.acl.role === "readonly" && keyExtraction.write) return { allowed: false, message: "NOPERM write command is not allowed" };
    if (this.acl.role === "monitoring" && !["PING","ECHO","INFO","COMMAND","COMMAND INFO","TIME","DBSIZE","SCAN","SLOWLOG"].includes(normalized)) return { allowed: false, message: "NOPERM monitoring role cannot execute this command" };
    return { allowed: true };
  }

  private matchesPrefix(key: Buffer): boolean {
    return this.acl.keyPrefixes.length === 0 || this.acl.keyPrefixes.some((prefix) =>
      key.length >= prefix.length && prefix.every((byte, index) => key[index] === byte),
    );
  }

  private extractKeys(command: string, args: readonly Buffer[]): { keys: Buffer[]; channels: Buffer[]; write: boolean } {
    const writeCommands = new Set(["SET","DEL","MSET","INCR","DECR","INCRBY","DECRBY","EXPIRE","PEXPIRE","PERSIST","APPEND","SETNX","GETSET","LPUSH","RPUSH","LPOP","RPOP","HSET","HDEL","SADD","SREM","ZADD","ZREM","XADD","PUBLISH","FLUSHDB","FLUSHALL","SAVE","BGSAVE"]);
    const keyIndexCommands = new Set(["GET","EXISTS","TTL","PTTL","STRLEN","LLEN","LRANGE","HGET","HDEL","HGETALL","HEXISTS","SMEMBERS","SISMEMBER","SCARD","ZSCORE","ZCARD","ZRANGE","ZREVRANGE","XRANGE","XREAD"]);
    const write = writeCommands.has(command);
    const keys: Buffer[] = [];
    if (command === "MSET") {
      for (let i = 0; i < args.length; i += 2) if (args[i]) keys.push(args[i]);
    } else if (command === "MGET") {
      for (let i = 0; i < args.length; i++) if (args[i]) keys.push(args[i]);
    } else if (writeCommands.has(command) || keyIndexCommands.has(command)) {
      if (args[0]) keys.push(args[0]);
    }
    const channels = command === "PUBLISH" || command === "SUBSCRIBE" || command === "UNSUBSCRIBE" ? args.slice(0, command === "PUBLISH" ? 1 : undefined).map((value) => value) : [];
    return { keys, channels, write };
  }
}
