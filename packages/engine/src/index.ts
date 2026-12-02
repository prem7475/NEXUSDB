export type NexusValue =
  | { type: "string"; value: Buffer }
  | { type: "list"; value: NexusDeque }
  | { type: "hash"; value: Map<string, Buffer> }
  | { type: "set"; value: Set<string> }
  | { type: "zset"; value: Map<string, number> }
  | { type: "stream"; value: StreamEntry[] };

export interface StreamEntry {
  id: string;
  fields: Map<string, Buffer>;
}

class NexusDequeNode {
  constructor(
    public value: Buffer,
    public prev: NexusDequeNode | null = null,
    public next: NexusDequeNode | null = null,
  ) {}
}

export class NexusDeque {
  private head: NexusDequeNode | null = null;
  private tail: NexusDequeNode | null = null;
  length = 0;

  pushLeft(value: Buffer): void {
    const node = new NexusDequeNode(value, null, this.head);
    if (this.head) this.head.prev = node;
    else this.tail = node;
    this.head = node;
    this.length++;
  }

  pushRight(value: Buffer): void {
    const node = new NexusDequeNode(value, this.tail, null);
    if (this.tail) this.tail.next = node;
    else this.head = node;
    this.tail = node;
    this.length++;
  }

  popLeft(): Buffer | null {
    if (!this.head) return null;
    const node = this.head;
    this.head = node.next;
    if (this.head) this.head.prev = null;
    else this.tail = null;
    this.length--;
    return node.value;
  }

  popRight(): Buffer | null {
    if (!this.tail) return null;
    const node = this.tail;
    this.tail = node.prev;
    if (this.tail) this.tail.next = null;
    else this.head = null;
    this.length--;
    return node.value;
  }

  toArray(): Buffer[] {
    const values: Buffer[] = [];
    let node = this.head;
    while (node) {
      values.push(node.value);
      node = node.next;
    }
    return values;
  }

  static from(values: Buffer[]): NexusDeque {
    const deque = new NexusDeque();
    for (const value of values) deque.pushRight(value);
    return deque;
  }
}

export interface EngineResult {
  kind: "simple" | "error" | "integer" | "bulk" | "array" | "null";
  value?: unknown;
  message?: string;
}

export interface EngineOptions {
  maxKeyBytes?: number;
  maxValueBytes?: number;
  maxDataBytes?: number;
}

interface ExpiryHeapEntry {
  databaseIndex: number;
  key: string;
  expiresAt: number;
  generation: number;
}

const OK: EngineResult = { kind: "simple", value: "OK" };
const integer = (value: number | bigint): EngineResult => ({ kind: "integer", value });
const bulk = (value: Buffer | string | null): EngineResult => ({
  kind: value === null ? "null" : "bulk",
  value: typeof value === "string" ? Buffer.from(value) : value,
});
const array = (value: unknown[]): EngineResult => ({ kind: "array", value });
const error = (message: string): EngineResult => ({ kind: "error", message });

const COMMAND_ARITY: Readonly<Record<string, readonly [number, number]>> = {
  PING: [1, 2], ECHO: [2, 2], SELECT: [2, 2], DBSIZE: [1, 1],
  GET: [2, 2], SET: [3, Number.POSITIVE_INFINITY], DEL: [2, Number.POSITIVE_INFINITY], EXISTS: [2, Number.POSITIVE_INFINITY],
  MGET: [2, Number.POSITIVE_INFINITY], MSET: [3, Number.POSITIVE_INFINITY],
  INCR: [2, 2], DECR: [2, 2], INCRBY: [3, 3], DECRBY: [3, 3], EXPIRE: [3, 3], PEXPIRE: [3, 3],
  TTL: [2, 2], PTTL: [2, 2], PERSIST: [2, 2], APPEND: [3, 3], STRLEN: [2, 2], SETNX: [3, 3], GETSET: [3, 3],
  LPUSH: [3, Number.POSITIVE_INFINITY], RPUSH: [3, Number.POSITIVE_INFINITY], LPOP: [2, 2], RPOP: [2, 2],
  LRANGE: [4, 4], LLEN: [2, 2], HSET: [4, Number.POSITIVE_INFINITY], HGET: [3, 3], HDEL: [3, Number.POSITIVE_INFINITY],
  HGETALL: [2, 2], HEXISTS: [3, 3], SADD: [3, Number.POSITIVE_INFINITY], SREM: [3, Number.POSITIVE_INFINITY],
  SMEMBERS: [2, 2], SISMEMBER: [3, 3], SCARD: [2, 2], ZADD: [4, Number.POSITIVE_INFINITY],
  ZREM: [3, Number.POSITIVE_INFINITY], ZRANGE: [4, Number.POSITIVE_INFINITY], ZSCORE: [3, 3], ZCARD: [2, 2],
  XADD: [5, Number.POSITIVE_INFINITY], XRANGE: [4, Number.POSITIVE_INFINITY], XREAD: [5, Number.POSITIVE_INFINITY],
  PUBLISH: [3, 3], SCAN: [2, Number.POSITIVE_INFINITY], FLUSHDB: [1, 1], FLUSHALL: [1, 1], INFO: [1, 1], SAVE: [1, 1],
};

export function validateCommandArgs(args: readonly Buffer[]): EngineResult | null {
  const command = args[0]?.toString("utf8").toUpperCase() ?? "";
  const arity = COMMAND_ARITY[command];
  if (!arity) return error(`ERR unknown command '${command.toLowerCase()}'`);
  if (args.length < arity[0] || args.length > arity[1]) {
    return error(`ERR wrong number of arguments for '${command.toLowerCase()}'`);
  }
  if ((command === "MSET" && (args.length - 1) % 2 !== 0)
    || ((command === "HSET" || command === "ZADD") && args.length % 2 !== 0)) {
    return error(`ERR wrong number of arguments for '${command.toLowerCase()}'`);
  }
  if (command === "SET" && args.length > 3) {
    const option = args[3]?.toString("utf8").toUpperCase();
    const expiration = args[4]?.toString("utf8") ?? "";
    if (args.length !== 5 || (option !== "EX" && option !== "PX")) {
      return error("ERR syntax error");
    }
    if (!/^[1-9]\d*$/.test(expiration) || !Number.isSafeInteger(Number(expiration))) {
      return error("ERR invalid expire time in 'set' command");
    }
  }
  return null;
}

export class NexusEngine {
  readonly databases = new Map<number, Map<string, NexusValue>>();
  readonly expirations = new Map<number, Map<string, number>>();
  readonly keyVersions = new Map<number, Map<string, number>>();
  selectedDatabase = 0;
  private readonly subscribers = new Map<string, Set<(channel: Buffer, message: Buffer) => void>>();
  private hits = 0;
  private misses = 0;
  private readonly maxKeyBytes: number;
  private readonly maxValueBytes: number;
  private readonly maxDataBytes: number;
  private logicalDataBytes = 0;
  private expiredKeys = 0;
  private evictedKeys = 0;
  private transactionQueue: Buffer[][] | null = null;
  private watchedVersions = new Map<string, { key: Buffer; databaseIndex: number; version: number }>();
  private readonly watchReferences = new Map<number, Map<string, number>>();
  private readonly expiryGenerations = new Map<number, Map<string, number>>();
  private expirySequence = 0;
  private expiryHeap: ExpiryHeapEntry[] = [];

  constructor(public readonly databaseCount = 16, options: EngineOptions = {}) {
    this.maxKeyBytes = options.maxKeyBytes ?? 1024;
    this.maxValueBytes = options.maxValueBytes ?? 1024 * 1024;
    this.maxDataBytes = options.maxDataBytes ?? 64 * 1024 * 1024;
    for (let i = 0; i < databaseCount; i++) {
      this.databases.set(i, new Map());
      this.expirations.set(i, new Map());
      this.keyVersions.set(i, new Map());
      this.watchReferences.set(i, new Map());
      this.expiryGenerations.set(i, new Map());
    }
  }

  private canonicalKey(key: Buffer | string): string {
    return Buffer.isBuffer(key) ? key.toString("base64") : Buffer.from(key, "utf8").toString("base64");
  }

  private db(index = this.selectedDatabase): Map<string, NexusValue> {
    const database = this.databases.get(index);
    if (!database) throw new Error("invalid database index");
    return database;
  }

  private expiryDb(index = this.selectedDatabase): Map<string, number> {
    return this.expirations.get(index)!;
  }

  private touch(key: string): void {
    this.touchKey(this.selectedDatabase, key);
  }

  private clearExpiryKey(databaseIndex: number, key: string): void {
    this.expirations.get(databaseIndex)?.delete(key);
    this.expiryGenerations.get(databaseIndex)?.delete(key);
  }

  private assertValueSize(key: Buffer, value: Buffer): void {
    if (key.length > this.maxKeyBytes) throw new Error("ERR key is too large");
    if (value.length > this.maxValueBytes) throw new Error("ERR value is too large");
  }

  private assertDataCapacity(additionalBytes: number): void {
    if (this.logicalDataBytes + additionalBytes > this.maxDataBytes) throw new Error("OOM command not allowed");
  }

  memoryStats(): { logicalDataBytes: number; maxDataBytes: number; processRssBytes: number } {
    return {
      logicalDataBytes: this.logicalDataBytes,
      maxDataBytes: this.maxDataBytes,
      processRssBytes: process.memoryUsage().rss,
    };
  }

  private valueSize(value: NexusValue | undefined): number {
    if (!value) return 0;
    if (value.type === "string") return value.value.length;
    if (value.type === "list") return value.value.toArray().reduce((total, item) => total + item.length, 0);
    if (value.type === "hash") return [...value.value.entries()].reduce((total, [field, item]) => total + Buffer.byteLength(field) + item.length, 0);
    if (value.type === "set") return [...value.value].reduce((total, item) => total + Buffer.byteLength(item), 0);
    if (value.type === "zset") return [...value.value.entries()].reduce((total, [member]) => total + Buffer.byteLength(member) + 8, 0);
    return value.value.reduce((total, entry) => total + Buffer.byteLength(entry.id) + [...entry.fields.entries()].reduce((fields, [field, item]) => fields + Buffer.byteLength(field) + item.length, 0), 0);
  }

  private recomputeLogicalMemory(): void {
    let total = 0;
    for (const database of this.databases.values()) {
      for (const [key, value] of database) total += Buffer.from(key, "base64").length + this.valueSize(value);
    }
    this.logicalDataBytes = total;
  }

  private parseSigned64(text: string): bigint | null {
    if (!/^-?(0|[1-9][0-9]*)$/.test(text)) return null;
    try {
      const value = BigInt(text);
      if (value < -9223372036854775808n || value > 9223372036854775807n) return null;
      return value;
    } catch {
      return null;
    }
  }

  private addSigned64(left: bigint, right: bigint): bigint | null {
    const result = left + right;
    if (result < -9223372036854775808n || result > 9223372036854775807n) return null;
    return result;
  }

  private pushExpiry(databaseIndex: number, key: string, expiresAt: number): void {
    const generation = ++this.expirySequence;
    this.expiryGenerations.get(databaseIndex)?.set(key, generation);
    const entry: ExpiryHeapEntry = { databaseIndex, key, expiresAt, generation };
    this.expiryHeap.push(entry);
    let index = this.expiryHeap.length - 1;
    while (index > 0) {
      const parent = Math.floor((index - 1) / 2);
      if (this.expiryHeap[parent].expiresAt <= expiresAt) break;
      [this.expiryHeap[parent], this.expiryHeap[index]] = [this.expiryHeap[index], this.expiryHeap[parent]];
      index = parent;
    }
    this.compactExpiryHeap();
  }

  private popExpiry(): ExpiryHeapEntry | null {
    if (this.expiryHeap.length === 0) return null;
    const root = this.expiryHeap[0];
    const last = this.expiryHeap.pop()!;
    if (this.expiryHeap.length > 0) {
      this.expiryHeap[0] = last;
      let index = 0;
      while (true) {
        const left = index * 2 + 1;
        const right = left + 1;
        if (left >= this.expiryHeap.length) break;
        const smaller = right < this.expiryHeap.length && this.expiryHeap[right].expiresAt < this.expiryHeap[left].expiresAt ? right : left;
        if (this.expiryHeap[index].expiresAt <= this.expiryHeap[smaller].expiresAt) break;
        [this.expiryHeap[index], this.expiryHeap[smaller]] = [this.expiryHeap[smaller], this.expiryHeap[index]];
        index = smaller;
      }
    }
    return root;
  }

  private compactExpiryHeap(): void {
    let liveCount = 0;
    for (const expirations of this.expirations.values()) liveCount += expirations.size;
    if (this.expiryHeap.length <= liveCount * 2 + 128) return;
    this.expiryHeap = this.expiryHeap.filter((entry) => {
      const expiresAt = this.expirations.get(entry.databaseIndex)?.get(entry.key);
      const generation = this.expiryGenerations.get(entry.databaseIndex)?.get(entry.key) ?? 0;
      return expiresAt === entry.expiresAt && generation === entry.generation;
    });
    this.rebuildExpiryHeap();
  }

  private rebuildExpiryHeap(): void {
    for (let index = Math.floor(this.expiryHeap.length / 2) - 1; index >= 0; index--) {
      let current = index;
      while (true) {
        const left = current * 2 + 1;
        const right = left + 1;
        if (left >= this.expiryHeap.length) break;
        const smaller = right < this.expiryHeap.length && this.expiryHeap[right].expiresAt < this.expiryHeap[left].expiresAt ? right : left;
        if (this.expiryHeap[current].expiresAt <= this.expiryHeap[smaller].expiresAt) break;
        [this.expiryHeap[current], this.expiryHeap[smaller]] = [this.expiryHeap[smaller], this.expiryHeap[current]];
        current = smaller;
      }
    }
  }

  private lazyExpireKey(databaseIndex: number, key: string): boolean {
    const expiresAt = this.expirations.get(databaseIndex)?.get(key);
    if (expiresAt === undefined) return false;
    if (expiresAt > Date.now()) return false;
    this.databases.get(databaseIndex)?.delete(key);
    this.clearExpiryKey(databaseIndex, key);
    this.expiredKeys++;
    this.recomputeLogicalMemory();
    this.touchKey(databaseIndex, key);
    return true;
  }

  private lazyExpire(key: string): boolean {
    return this.lazyExpireKey(this.selectedDatabase, key);
  }

  activeExpire(limit = 20): number {
    let removed = 0;
    const now = Date.now();
    while (removed < limit && this.expiryHeap.length > 0) {
      const entry = this.popExpiry();
      if (!entry || entry.expiresAt > now) break;
      const expirations = this.expirations.get(entry.databaseIndex);
      const currentExpiresAt = expirations?.get(entry.key);
      const currentGeneration = this.expiryGenerations.get(entry.databaseIndex)?.get(entry.key) ?? 0;
      if (currentExpiresAt !== entry.expiresAt || currentGeneration !== entry.generation) continue;
      this.databases.get(entry.databaseIndex)?.delete(entry.key);
      this.clearExpiryKey(entry.databaseIndex, entry.key);
      this.expiredKeys++;
      this.touchKey(entry.databaseIndex, entry.key);
      removed++;
    }
    return removed;
  }

  telemetry(): { keyCount: number; expiredKeys: number; evictedKeys: number } {
    let keyCount = 0;
    for (const database of this.databases.values()) keyCount += database.size;
    return {
      keyCount,
      expiredKeys: this.expiredKeys,
      evictedKeys: this.evictedKeys,
    };
  }

  private touchKey(databaseIndex: number, key: string): void {
    const versions = this.keyVersions.get(databaseIndex);
    if (!versions) return;
    versions.set(key, (versions.get(key) ?? 0) + 1);
    this.reclaimVersionIfUnwatched(databaseIndex, key);
  }

  private reclaimVersionIfUnwatched(databaseIndex: number, key: string): void {
    if (this.databases.get(databaseIndex)?.has(key) || this.expirations.get(databaseIndex)?.has(key)) return;
    if ((this.watchReferences.get(databaseIndex)?.get(key) ?? 0) > 0) return;
    this.keyVersions.get(databaseIndex)?.delete(key);
  }

  watchKey(key: Buffer, databaseIndex = this.selectedDatabase): number {
    const version = this.keyVersion(key, databaseIndex);
    const canonicalKey = this.canonicalKey(key);
    const references = this.watchReferences.get(databaseIndex);
    if (!references) throw new Error("ERR DB index is out of range");
    references.set(canonicalKey, (references.get(canonicalKey) ?? 0) + 1);
    return version;
  }

  unwatchKey(key: Buffer, databaseIndex = this.selectedDatabase): void {
    const canonicalKey = this.canonicalKey(key);
    const references = this.watchReferences.get(databaseIndex);
    if (!references) return;
    const count = references.get(canonicalKey) ?? 0;
    if (count <= 1) references.delete(canonicalKey);
    else references.set(canonicalKey, count - 1);
    this.reclaimVersionIfUnwatched(databaseIndex, canonicalKey);
  }

  private clearEngineWatches(): void {
    for (const watch of this.watchedVersions.values()) {
      this.unwatchKey(watch.key, watch.databaseIndex);
    }
    this.watchedVersions.clear();
  }

  keyVersion(key: Buffer, databaseIndex = this.selectedDatabase): number {
    const versions = this.keyVersions.get(databaseIndex);
    if (!versions) throw new Error("ERR DB index is out of range");
    const canonicalKey = this.canonicalKey(key);
    this.lazyExpireKey(databaseIndex, canonicalKey);
    return versions.get(canonicalKey) ?? 0;
  }

  private getLive(key: string): NexusValue | undefined {
    if (this.lazyExpire(key)) return undefined;
    return this.db().get(key);
  }

  execute(args: Buffer[]): EngineResult {
    if (args.length === 0) return error("ERR empty command");
    const validationError = validateCommandArgs(args);
    if (validationError) return validationError;
    const command = args[0].toString("utf8").toUpperCase();
    const rest = args.slice(1);

    try {
      switch (command) {
        case "PING": return rest.length === 0 ? { kind: "simple", value: "PONG" } : bulk(rest[0].toString("utf8"));
        case "ECHO": return rest.length === 1 ? bulk(rest[0].toString("utf8")) : error("ERR wrong number of arguments for 'echo'");
        case "SELECT": {
          if (rest.length !== 1) return error("ERR wrong number of arguments for 'select'");
          const index = Number(rest[0].toString("utf8"));
          if (!Number.isInteger(index) || !this.databases.has(index)) return error("ERR DB index is out of range");
          this.selectedDatabase = index;
          return OK;
        }
        case "DBSIZE": return integer(this.db().size);
        case "SET": return this.set(rest);
        case "GET": return this.get(rest);
        case "DEL": return this.del(rest);
        case "EXISTS": return integer(rest.reduce((count, arg) => count + (this.getLive(this.canonicalKey(arg)) === undefined ? 0 : 1), 0));
        case "MSET": return this.mset(rest);
        case "MGET": return array(rest.map((arg) => this.getLive(this.canonicalKey(arg))?.type === "string"
          ? (this.getLive(this.canonicalKey(arg)) as { type: "string"; value: Buffer }).value
          : null));
        case "INCR": return this.increment(rest, 1);
        case "DECR": return this.increment(rest, -1);
        case "INCRBY": return rest.length === 2 ? this.incrementBy(rest) : error("ERR wrong number of arguments for 'incrby'");
        case "DECRBY": return rest.length === 2 ? this.decrementBy(rest) : error("ERR wrong number of arguments for 'decrby'");
        case "EXPIRE": return rest.length === 2 ? this.expire(rest, Number(rest[1].toString("utf8")) * 1000) : error("ERR wrong number of arguments for 'expire'");
        case "PEXPIRE": return rest.length === 2 ? this.expire(rest, Number(rest[1].toString("utf8"))) : error("ERR wrong number of arguments for 'pexpire'");
        case "TTL": return rest.length === 1 ? this.ttl(rest[0].toString("utf8"), false) : error("ERR wrong number of arguments for 'ttl'");
        case "PTTL": return rest.length === 1 ? this.ttl(rest[0].toString("utf8"), true) : error("ERR wrong number of arguments for 'pttl'");
        case "PERSIST": return this.persist(rest);
        case "APPEND": return this.append(rest);
        case "STRLEN": return this.strlen(rest);
        case "SETNX": return rest.length === 2 ? this.setnx(rest) : error("ERR wrong number of arguments for 'setnx'");
        case "GETSET": return this.getset(rest);
        case "LPUSH": return rest.length >= 2 ? this.listPush(rest, "left") : error("ERR wrong number of arguments for 'lpush'");
        case "RPUSH": return rest.length >= 2 ? this.listPush(rest, "right") : error("ERR wrong number of arguments for 'rpush'");
        case "LPOP": return rest.length === 1 ? this.listPop(rest[0], "left") : error("ERR wrong number of arguments for 'lpop'");
        case "RPOP": return rest.length === 1 ? this.listPop(rest[0], "right") : error("ERR wrong number of arguments for 'rpop'");
        case "LRANGE": return rest.length === 3 ? this.lrange(rest) : error("ERR wrong number of arguments for 'lrange'");
        case "LLEN": return rest.length === 1 ? this.llen(rest[0].toString("utf8")) : error("ERR wrong number of arguments for 'llen'");
        case "HSET": return rest.length >= 3 ? this.hset(rest) : error("ERR wrong number of arguments for 'hset'");
        case "HGET": return rest.length === 2 ? this.hget(rest) : error("ERR wrong number of arguments for 'hget'");
        case "HDEL": return rest.length >= 2 ? this.hdel(rest) : error("ERR wrong number of arguments for 'hdel'");
        case "HGETALL": return rest.length === 1 ? this.hgetall(rest[0].toString("utf8")) : error("ERR wrong number of arguments for 'hgetall'");
        case "HEXISTS": return rest.length === 2 ? this.hexists(rest) : error("ERR wrong number of arguments for 'hexists'");
        case "SADD": return rest.length >= 2 ? this.sadd(rest) : error("ERR wrong number of arguments for 'sadd'");
        case "SREM": return rest.length >= 2 ? this.srem(rest) : error("ERR wrong number of arguments for 'srem'");
        case "SMEMBERS": return rest.length === 1 ? this.smembers(rest[0].toString("utf8")) : error("ERR wrong number of arguments for 'smembers'");
        case "SISMEMBER": return rest.length === 2 ? this.sismember(rest) : error("ERR wrong number of arguments for 'sismember'");
        case "SCARD": return rest.length === 1 ? this.scard(rest[0].toString("utf8")) : error("ERR wrong number of arguments for 'scard'");
        case "ZADD": return rest.length >= 3 ? this.zadd(rest) : error("ERR wrong number of arguments for 'zadd'");
        case "ZREM": return rest.length >= 2 ? this.zrem(rest) : error("ERR wrong number of arguments for 'zrem'");
        case "ZRANGE": return rest.length >= 3 ? this.zrange(rest) : error("ERR wrong number of arguments for 'zrange'");
        case "ZSCORE": return rest.length === 2 ? this.zscore(rest) : error("ERR wrong number of arguments for 'zscore'");
        case "ZCARD": return rest.length === 1 ? this.zcard(rest[0].toString("utf8")) : error("ERR wrong number of arguments for 'zcard'");
        case "XADD": return rest.length >= 4 ? this.xadd(rest) : error("ERR wrong number of arguments for 'xadd'");
        case "XRANGE": return rest.length >= 3 ? this.xrange(rest) : error("ERR wrong number of arguments for 'xrange'");
        case "XREAD": return rest.length >= 4 ? this.xread(rest) : error("ERR wrong number of arguments for 'xread'");
        case "PUBLISH": return rest.length === 2 ? this.publish(rest[0].toString("utf8"), rest[1]) : error("ERR wrong number of arguments for 'publish'");
        case "SCAN": return rest.length >= 1 ? this.scan(rest) : error("ERR wrong number of arguments for 'scan'");
        case "FLUSHDB":
          {
            const keys = [...this.db().keys()];
            this.db().clear();
            this.expiryDb().clear();
            this.expiryGenerations.get(this.selectedDatabase)?.clear();
            for (const key of keys) this.touchKey(this.selectedDatabase, key);
            this.recomputeLogicalMemory();
            return OK;
          }
        case "FLUSHALL":
          for (const [databaseIndex, database] of this.databases) {
            const keys = [...database.keys()];
            database.clear();
            this.expirations.get(databaseIndex)?.clear();
            this.expiryGenerations.get(databaseIndex)?.clear();
            for (const key of keys) this.touchKey(databaseIndex, key);
          }
          this.recomputeLogicalMemory();
          return OK;
        case "INFO": return bulk("# Server\r\nnexusdb_version:0.1.0\r\nprocess_id:" + process.pid);
        case "SAVE": return { kind: "simple", value: "SAVE handled by server" };
        default: return error(`ERR unknown command '${command.toLowerCase()}'`);
      }
    } catch (cause) {
      return cause instanceof Error ? error(cause.message) : error("ERR internal error");
    }
  }

  stats(): { hits: number; misses: number; hitRatio: number } {
    const total = this.hits + this.misses;
    return { hits: this.hits, misses: this.misses, hitRatio: total === 0 ? 0 : this.hits / total };
  }

  multi(): EngineResult {
    if (this.transactionQueue !== null) return error("ERR MULTI calls can not be nested");
    this.transactionQueue = [];
    return OK;
  }

  queueTransactionCommand(args: Buffer[]): EngineResult {
    if (this.transactionQueue === null) return error("ERR EXEC without MULTI");
    if (this.transactionQueue.length >= 128) return error("ERR transaction queue is full");
    this.transactionQueue.push(args);
    return { kind: "simple", value: "QUEUED" };
  }

  watch(keys: Buffer[]): EngineResult {
    for (const keyBuffer of keys) {
      const key = this.canonicalKey(keyBuffer);
      const identity = `${this.selectedDatabase}:${key}`;
      if (!this.watchedVersions.has(identity)) {
        this.watchedVersions.set(identity, {
          key: Buffer.from(keyBuffer),
          databaseIndex: this.selectedDatabase,
          version: this.watchKey(keyBuffer, this.selectedDatabase),
        });
      }
    }
    return OK;
  }

  unwatch(): EngineResult {
    this.clearEngineWatches();
    return OK;
  }

  discard(): EngineResult {
    if (this.transactionQueue === null) return error("ERR DISCARD without MULTI");
    this.transactionQueue = null;
    this.clearEngineWatches();
    return OK;
  }

  exec(): EngineResult {
    if (this.transactionQueue === null) return error("ERR EXEC without MULTI");
    for (const watch of this.watchedVersions.values()) {
      if (this.keyVersion(watch.key, watch.databaseIndex) !== watch.version) {
        this.transactionQueue = null;
        this.clearEngineWatches();
        return { kind: "null", value: null };
      }
    }
    const queue = this.transactionQueue;
    this.transactionQueue = null;
    this.clearEngineWatches();
    return array(queue.map((args) => this.execute(args)));
  }

  exportSnapshot(): unknown {
    const databases: unknown[] = [];
    for (let index = 0; index < this.databaseCount; index++) {
      const entries: Record<string, unknown>[] = [];
      for (const [key, value] of this.databases.get(index) ?? []) {
        if (value.type === "string") entries.push({ key: Buffer.from(key).toString("base64"), type: value.type, value: value.value.toString("base64") });
        else if (value.type === "list") entries.push({ key: Buffer.from(key).toString("base64"), type: value.type, value: value.value.toArray().map((item) => item.toString("base64")) });
        else if (value.type === "hash") entries.push({ key: Buffer.from(key).toString("base64"), type: value.type, value: [...value.value.entries()].map(([field, item]) => [Buffer.from(field).toString("base64"), item.toString("base64")]) });
        else if (value.type === "set") entries.push({ key: Buffer.from(key).toString("base64"), type: value.type, value: [...value.value].map((item) => Buffer.from(item).toString("base64")) });
        else if (value.type === "zset") entries.push({ key: Buffer.from(key).toString("base64"), type: value.type, value: [...value.value.entries()] });
        else entries.push({ key: Buffer.from(key).toString("base64"), type: value.type, value: value.value.map((entry) => ({ id: entry.id, fields: [...entry.fields.entries()].map(([field, item]) => [Buffer.from(field).toString("base64"), item.toString("base64")]) })) });
      }
      databases.push({
        entries,
        expirations: [...(this.expirations.get(index) ?? [])].map(([key, expiresAt]) => [Buffer.from(key).toString("base64"), expiresAt]),
      });
    }
    return { format: "nexusdb-snapshot", version: 1, databases };
  }

  restoreSnapshot(snapshot: unknown): void {
    if (!snapshot || typeof snapshot !== "object") throw new Error("ERR invalid snapshot");
    const data = snapshot as { format?: string; version?: number; databases?: Array<{ entries?: Array<Record<string, unknown>>; expirations?: Array<[string, number]> }> };
    if (data.format !== "nexusdb-snapshot" || data.version !== 1 || !Array.isArray(data.databases)) throw new Error("ERR unsupported snapshot format");
    for (let index = 0; index < this.databaseCount; index++) {
      const database = this.databases.get(index)!;
      const expirations = this.expirations.get(index)!;
      database.clear();
      expirations.clear();
      this.expiryGenerations.get(index)?.clear();
      const source = data.databases[index];
      if (!source) continue;
      for (const entry of source.entries ?? []) {
        const key = Buffer.from(String(entry.key), "base64").toString("utf8");
        if (entry.type === "string") database.set(key, { type: "string", value: Buffer.from(String(entry.value), "base64") });
        else if (entry.type === "list") database.set(key, { type: "list", value: NexusDeque.from((entry.value as string[]).map((item) => Buffer.from(item, "base64"))) });
        else if (entry.type === "hash") database.set(key, { type: "hash", value: new Map((entry.value as string[][]).map(([field, item]) => [Buffer.from(field, "base64").toString("utf8"), Buffer.from(item, "base64")])) });
        else if (entry.type === "set") database.set(key, { type: "set", value: new Set((entry.value as string[]).map((item) => Buffer.from(item, "base64").toString("utf8"))) });
        else if (entry.type === "zset") database.set(key, { type: "zset", value: new Map(entry.value as [string, number][]) });
        else database.set(key, { type: "stream", value: (entry.value as Array<{ id: string; fields: string[][] }>).map((streamEntry) => ({ id: streamEntry.id, fields: new Map(streamEntry.fields.map(([field, item]) => [Buffer.from(field, "base64").toString("utf8"), Buffer.from(item, "base64")])) })) });
      }
      for (const [encodedKey, expiresAt] of source.expirations ?? []) {
        const key = Buffer.from(encodedKey, "base64").toString("utf8");
        if (typeof expiresAt === "number") expirations.set(key, expiresAt);
      }
    }
  }

  private set(rest: Buffer[]): EngineResult {
    let expiresAt: number | undefined;
    if (rest.length > 2) {
      const option = rest[2].toString("utf8").toUpperCase();
      const duration = Number(rest[3].toString("utf8")) * (option === "EX" ? 1000 : 1);
      expiresAt = Date.now() + duration;
    }
    const key = this.canonicalKey(rest[0]);
    const value = rest[1];
    this.assertValueSize(rest[0], value);
    const keyBytes = rest[0].length;
    const existing = this.db().get(key);
    const existingBytes = this.valueSize(existing);
    const incomingBytes = keyBytes + value.length;
    this.assertDataCapacity(incomingBytes - existingBytes);
    this.db().set(key, { type: "string", value });
    this.logicalDataBytes += incomingBytes - existingBytes;
    this.clearExpiryKey(this.selectedDatabase, key);
    this.touch(key);
    if (expiresAt !== undefined) {
      this.expiryDb().set(key, expiresAt);
      this.pushExpiry(this.selectedDatabase, key, expiresAt);
    }
    return OK;
  }
  private get(rest: Buffer[]): EngineResult {
    if (rest.length !== 1) return error("ERR wrong number of arguments for 'get'");
    const value = this.getLive(this.canonicalKey(rest[0]));
    if (!value) { this.misses++; return bulk(null); }
    if (value.type !== "string") { this.misses++; return error("WRONGTYPE Operation against a key holding the wrong kind of value"); }
    this.hits++; return bulk(value.value);
  }
  private del(rest: Buffer[]): EngineResult {
    let removed = 0;
    for (const arg of rest) {
      const key = this.canonicalKey(arg);
      if (this.lazyExpire(key)) continue;
      if (this.db().delete(key)) { this.clearExpiryKey(this.selectedDatabase, key); this.touch(key); removed++; }
    }
    this.recomputeLogicalMemory();
    return integer(removed);
  }
  private mset(rest: Buffer[]): EngineResult {
    if (rest.length < 2 || rest.length % 2 !== 0) return error("ERR wrong number of arguments for 'mset'");
    for (let i = 0; i < rest.length; i += 2) this.set([rest[i], rest[i + 1]]);
    return OK;
  }
  private increment(rest: Buffer[], delta: number): EngineResult {
    if (rest.length === 0) return error("ERR wrong number of arguments");
    const key = this.canonicalKey(rest[0]);
    const existing = this.getLive(key);
    if (existing && existing.type !== "string") return error("WRONGTYPE Operation against a key holding the wrong kind of value");
    let number = 0n;
    if (existing) {
      const text = existing.value.toString("utf8");
      const parsed = this.parseSigned64(text);
      if (parsed === null) return error("ERR value is not an integer or out of range");
      number = parsed;
    }
    const next = this.addSigned64(number, BigInt(delta));
    if (next === null) return error("ERR increment would produce overflow");
    this.db().set(key, { type: "string", value: Buffer.from(next.toString()) });
    this.touch(key);
    this.recomputeLogicalMemory();
    return integer(Number(next));
  }
  private incrementBy(rest: Buffer[]): EngineResult {
    const operand = this.parseSigned64(rest[1].toString("utf8"));
    if (operand === null) return error("ERR value is not an integer or out of range");
    return this.incrementSigned(rest[0], operand);
  }
  private decrementBy(rest: Buffer[]): EngineResult {
    const operand = this.parseSigned64(rest[1].toString("utf8"));
    if (operand === null) return error("ERR value is not an integer or out of range");
    return this.incrementSigned(rest[0], -operand);
  }
  private incrementSigned(keyBuffer: Buffer, operand: bigint): EngineResult {
    const key = this.canonicalKey(keyBuffer);
    const existing = this.getLive(key);
    if (existing && existing.type !== "string") return error("WRONGTYPE Operation against a key holding the wrong kind of value");
    let number = 0n;
    if (existing) {
      const parsed = this.parseSigned64(existing.value.toString("utf8"));
      if (parsed === null) return error("ERR value is not an integer or out of range");
      number = parsed;
    }
    const next = this.addSigned64(number, operand);
    if (next === null) return error("ERR increment would produce overflow");
    this.db().set(key, { type: "string", value: Buffer.from(next.toString()) });
    this.touch(key);
    this.recomputeLogicalMemory();
    return integer(Number(next));
  }
  private expire(rest: Buffer[], duration: number): EngineResult {
    const key = this.canonicalKey(rest[0]);
    const seconds = rest[1].toString("utf8");
    if (!/^[-+]?\d+$/.test(seconds)) return error("ERR value is not an integer or out of range");
    if (!this.getLive(key)) return integer(0);
    if (duration <= 0) {
      this.db().delete(key);
      this.clearExpiryKey(this.selectedDatabase, key);
      this.touch(key);
      this.recomputeLogicalMemory();
      return integer(1);
    }
    const expiresAt = Date.now() + duration;
    this.expiryDb().set(key, expiresAt);
    this.pushExpiry(this.selectedDatabase, key, expiresAt);
    this.touch(key);
    return integer(1);
  }
  private ttl(key: string, milliseconds: boolean): EngineResult {
    key = this.canonicalKey(key);
    if (this.lazyExpire(key)) return integer(-2);
    if (!this.db().has(key)) return integer(-2);
    const expiresAt = this.expiryDb().get(key);
    if (expiresAt === undefined) return integer(-1);
    const remaining = expiresAt - Date.now();
    return integer(milliseconds ? Math.max(0, remaining) : Math.max(0, Math.ceil(remaining / 1000)));
  }
  private persist(rest: Buffer[]): EngineResult {
    if (rest.length !== 1) return integer(0);
    const key = this.canonicalKey(rest[0]);
    if (!this.getLive(key) || !this.expiryDb().has(key)) return integer(0);
    this.clearExpiryKey(this.selectedDatabase, key);
    this.touch(key);
    return integer(1);
  }
  private append(rest: Buffer[]): EngineResult {
    if (rest.length !== 2) return error("ERR wrong number of arguments for 'append'");
    const key = this.canonicalKey(rest[0]);
    const existing = this.getLive(key);
    if (existing && existing.type !== "string") return error("WRONGTYPE Operation against a key holding the wrong kind of value");
    const value = Buffer.concat([existing?.type === "string" ? existing.value : Buffer.alloc(0), rest[1]]);
    this.db().set(key, { type: "string", value });
    this.touch(key);
    return integer(value.length);
  }
  private strlen(rest: Buffer[]): EngineResult {
    if (rest.length !== 1) return error("ERR wrong number of arguments for 'strlen'");
    const value = this.getLive(this.canonicalKey(rest[0]));
    if (!value) return integer(0);
    if (value.type !== "string") return error("WRONGTYPE Operation against a key holding the wrong kind of value");
    return integer(value.value.length);
  }
  private setnx(rest: Buffer[]): EngineResult {
    const key = this.canonicalKey(rest[0]);
    if (this.getLive(key) !== undefined) return integer(0);
    this.db().set(key, { type: "string", value: rest[1] });
    this.touch(key);
    return integer(1);
  }
  private getset(rest: Buffer[]): EngineResult {
    if (rest.length !== 2) return error("ERR wrong number of arguments for 'getset'");
    const key = this.canonicalKey(rest[0]);
    const old = this.getLive(key);
    if (old && old.type !== "string") return error("WRONGTYPE Operation against a key holding the wrong kind of value");
    this.db().set(key, { type: "string", value: rest[1] });
    this.clearExpiryKey(this.selectedDatabase, key);
    this.touch(key);
    return bulk(old?.type === "string" ? old.value : null);
  }
  private ensureType(key: string, type: NexusValue["type"]): NexusValue | null {
    const value = this.getLive(key);
    if (value && value.type !== type) throw new Error("WRONGTYPE Operation against a key holding the wrong kind of value");
    return value ?? null;
  }
  private listPush(rest: Buffer[], side: "left" | "right"): EngineResult {
    const key = this.canonicalKey(rest[0]);
    const current = this.ensureType(key, "list");
    const list = current?.type === "list" ? current.value : new NexusDeque();
    for (const item of rest.slice(1)) {
      if (side === "left") list.pushLeft(item);
      else list.pushRight(item);
    }
    this.db().set(key, { type: "list", value: list });
    this.touch(key);
    return integer(list.length);
  }
  private listPop(keyBuffer: Buffer, side: "left" | "right"): EngineResult {
    const key = this.canonicalKey(keyBuffer);
    const current = this.ensureType(key, "list");
    if (!current) return bulk(null);
    const list = current.value as NexusDeque;
    const item = side === "left" ? list.popLeft() : list.popRight();
    if (list.length === 0) { this.db().delete(key); this.clearExpiryKey(this.selectedDatabase, key); }
    this.touch(key);
    return bulk(item);
  }
  private lrange(rest: Buffer[]): EngineResult {
    const key = this.canonicalKey(rest[0]);
    const current = this.ensureType(key, "list");
    if (!current) return array([]);
    const list = (current.value as NexusDeque).toArray();
    let start = Number(rest[1].toString("utf8"));
    let end = Number(rest[2].toString("utf8"));
    if (start < 0) start = Math.max(list.length + start, 0);
    if (end < 0) end = list.length + end;
    if (start > end || start >= list.length) return array([]);
    return array(list.slice(start, end + 1));
  }
  private llen(key: string): EngineResult {
    const current = this.ensureType(this.canonicalKey(key), "list");
    return integer(current?.type === "list" ? current.value.length : 0);
  }
  private hset(rest: Buffer[]): EngineResult {
    if (rest.length % 2 !== 1) return error("ERR wrong number of arguments for 'hset'");
    const key = this.canonicalKey(rest[0]);
    const current = this.ensureType(key, "hash");
    const hash = current?.type === "hash" ? current.value : new Map<string, Buffer>();
    let added = 0;
    for (let i = 1; i < rest.length; i += 2) {
      const field = rest[i].toString("utf8");
      if (!hash.has(field)) added++;
      hash.set(field, rest[i + 1]);
    }
    this.db().set(key, { type: "hash", value: hash });
    this.touch(key);
    return integer(added);
  }
  private hget(rest: Buffer[]): EngineResult {
    const current = this.ensureType(this.canonicalKey(rest[0]), "hash");
    if (!current) return bulk(null);
    const value = current.value as Map<string, Buffer>;
    return bulk(value.get(rest[1].toString("utf8")) ?? null);
  }
  private hdel(rest: Buffer[]): EngineResult {
    const key = this.canonicalKey(rest[0]);
    const current = this.ensureType(key, "hash");
    if (!current) return integer(0);
    const hash = current.value as Map<string, Buffer>;
    let removed = 0;
    for (const arg of rest.slice(1)) if (hash.delete(arg.toString("utf8"))) removed++;
    if (hash.size === 0) this.db().delete(key);
    this.touch(key);
    return integer(removed);
  }
  private hgetall(key: string): EngineResult {
    const current = this.ensureType(key, "hash");
    if (!current) return array([]);
    const result: Buffer[] = [];
    for (const [field, value] of current.value as Map<string, Buffer>) result.push(Buffer.from(field), value);
    return array(result);
  }
  private hexists(rest: Buffer[]): EngineResult {
    const current = this.ensureType(rest[0].toString("utf8"), "hash");
    if (!current) return integer(0);
    return integer((current.value as Map<string, Buffer>).has(rest[1].toString("utf8")) ? 1 : 0);
  }
  private sadd(rest: Buffer[]): EngineResult {
    const key = this.canonicalKey(rest[0]);
    const current = this.ensureType(key, "set");
    const set = current?.type === "set" ? current.value : new Set<string>();
    let added = 0;
    for (const arg of rest.slice(1)) if (!set.has(arg.toString("utf8"))) { set.add(arg.toString("utf8")); added++; }
    this.db().set(key, { type: "set", value: set });
    this.touch(key);
    return integer(added);
  }
  private srem(rest: Buffer[]): EngineResult {
    const key = this.canonicalKey(rest[0]);
    const current = this.ensureType(key, "set");
    if (!current) return integer(0);
    const set = current.value as Set<string>;
    let removed = 0;
    for (const arg of rest.slice(1)) if (set.delete(arg.toString("utf8"))) removed++;
    if (set.size === 0) this.db().delete(key);
    this.touch(key);
    return integer(removed);
  }
  private smembers(key: string): EngineResult {
    const current = this.ensureType(key, "set");
    return array(current?.type === "set" ? [...current.value].map((member) => Buffer.from(member)) : []);
  }
  private sismember(rest: Buffer[]): EngineResult {
    const current = this.ensureType(rest[0].toString("utf8"), "set");
    return integer(current?.type === "set" && current.value.has(rest[1].toString("utf8")) ? 1 : 0);
  }
  private scard(key: string): EngineResult {
    const current = this.ensureType(key, "set");
    return integer(current?.type === "set" ? current.value.size : 0);
  }
  private zadd(rest: Buffer[]): EngineResult {
    if (rest.length % 2 !== 1) return error("ERR wrong number of arguments for 'zadd'");
    const key = this.canonicalKey(rest[0]);
    const current = this.ensureType(key, "zset");
    const zset = current?.type === "zset" ? current.value : new Map<string, number>();
    let added = 0;
    for (let i = 1; i < rest.length; i += 2) {
      const score = Number(rest[i].toString("utf8"));
      if (!Number.isFinite(score)) return error("ERR value is not a valid float");
      const member = rest[i + 1].toString("utf8");
      if (!zset.has(member)) added++;
      zset.set(member, score);
    }
    this.db().set(key, { type: "zset", value: zset });
    this.touch(key);
    return integer(added);
  }
  private zrem(rest: Buffer[]): EngineResult {
    const key = this.canonicalKey(rest[0]);
    const current = this.ensureType(key, "zset");
    if (!current) return integer(0);
    const zset = current.value as Map<string, number>;
    let removed = 0;
    for (const arg of rest.slice(1)) if (zset.delete(arg.toString("utf8"))) removed++;
    if (zset.size === 0) this.db().delete(key);
    return integer(removed);
  }
  private zrange(rest: Buffer[]): EngineResult {
    const key = this.canonicalKey(rest[0]);
    const current = this.ensureType(key, "zset");
    if (!current) return array([]);
    let start = Number(rest[1].toString("utf8"));
    let end = Number(rest[2].toString("utf8"));
    const sorted = [...(current.value as Map<string, number>).entries()].sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0]));
    if (start < 0) start = Math.max(sorted.length + start, 0);
    if (end < 0) end = sorted.length + end;
    if (start > end || start >= sorted.length) return array([]);
    const selected = sorted.slice(start, end + 1);
    return rest.length >= 4 && rest[3].toString("utf8").toUpperCase() === "WITHSCORES"
      ? array(selected.flatMap(([member, score]) => [Buffer.from(member), Buffer.from(String(score))]))
      : array(selected.map(([member]) => Buffer.from(member)));
  }
  private zscore(rest: Buffer[]): EngineResult {
    const current = this.ensureType(this.canonicalKey(rest[0]), "zset");
    if (!current) return bulk(null);
    const score = (current.value as Map<string, number>).get(rest[1].toString("utf8"));
    return score === undefined ? bulk(null) : bulk(String(score));
  }
  private zcard(key: string): EngineResult {
    const current = this.ensureType(this.canonicalKey(key), "zset");
    return integer(current?.type === "zset" ? current.value.size : 0);
  }
  private xadd(rest: Buffer[]): EngineResult {
    const key = this.canonicalKey(rest[0]);
    const current = this.ensureType(key, "stream");
    const stream = current?.type === "stream" ? current.value : [];
    const id = rest[1].toString("utf8") === "*" ? `${Date.now()}-${stream.length}` : rest[1].toString("utf8");
    const fields = new Map<string, Buffer>();
    for (let i = 2; i < rest.length; i += 2) fields.set(rest[i].toString("utf8"), rest[i + 1]);
    stream.push({ id, fields });
    this.db().set(key, { type: "stream", value: stream });
    this.touch(key);
    return bulk(id);
  }
  private xrange(rest: Buffer[]): EngineResult {
    const key = this.canonicalKey(rest[0]);
    const current = this.ensureType(key, "stream");
    if (!current) return array([]);
    const start = rest[1].toString("utf8");
    const end = rest[2].toString("utf8");
    const entries = (current.value as StreamEntry[]).filter((entry) => (start === "-" || entry.id >= start) && (end === "+" || entry.id <= end));
    return array(entries.map((entry) => [Buffer.from(entry.id), [...entry.fields.entries()].flatMap(([field, value]) => [Buffer.from(field), value])]));
  }
  private xread(rest: Buffer[]): EngineResult {
    if (rest.length < 4 || rest[0].toString("utf8").toUpperCase() !== "STREAMS") return error("ERR syntax error");
    const streamCount = (rest.length - 1) / 2;
    if (!Number.isInteger(streamCount) || streamCount < 1) return error("ERR syntax error");
    const result: unknown[] = [];
    for (let i = 0; i < streamCount; i++) {
      const key = this.canonicalKey(rest[1 + i]);
      const after = rest[1 + streamCount + i].toString("utf8");
      const current = this.ensureType(key, "stream");
      if (!current) continue;
      const entries = (current.value as StreamEntry[]).filter((entry) => after === "$" ? false : entry.id > after);
      if (entries.length > 0) result.push([Buffer.from(key), entries.map((entry) => [Buffer.from(entry.id), [...entry.fields.entries()].flatMap(([field, value]) => [Buffer.from(field), value])])]);
    }
    return result.length === 0 ? bulk(null) : array(result);
  }
  private scan(rest: Buffer[]): EngineResult {
    const cursor = rest[0].toString("utf8");
    if (!/^\d+$/.test(cursor)) return error("ERR invalid cursor");
    const pageSize = 100;
    const keys = [...this.db().keys()].filter((key) => this.getLive(key) !== undefined);
    let start = Number(cursor);
    if (!Number.isSafeInteger(start) || start < 0) start = 0;
    const page = keys.slice(start, start + pageSize);
    const next = start + pageSize < keys.length ? String(start + pageSize) : "0";
    return array([Buffer.from(next), page.map((key) => Buffer.from(key))]);
  }

  subscribe(channel: string, callback: (channel: Buffer, message: Buffer) => void): void {
    let callbacks = this.subscribers.get(channel);
    if (!callbacks) { callbacks = new Set(); this.subscribers.set(channel, callbacks); }
    callbacks.add(callback);
  }
  unsubscribe(channel: string, callback: (channel: Buffer, message: Buffer) => void): number {
    const callbacks = this.subscribers.get(channel);
    callbacks?.delete(callback);
    if (callbacks?.size === 0) this.subscribers.delete(channel);
    return callbacks?.size ?? 0;
  }
  publish(channel: string, message: Buffer): EngineResult {
    let delivered = 0;
    for (const callback of this.subscribers.get(channel) ?? []) { callback(Buffer.from(channel), message); delivered++; }
    return integer(delivered);
  }
}
