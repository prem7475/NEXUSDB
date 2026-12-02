import fs from "node:fs";

const canonicalPath = "Redis_Engine_Master_Agent_Prompt.md";
const canonical = fs.readFileSync(canonicalPath, "utf8");
const sourceIds = [...new Set([...canonical.matchAll(/REQ-[0-9]+-[0-9]+/g)].map((match) => match[0]))];
const verificationDates = new Map();
for (const line of canonical.split(/\r?\n/)) {
  const [timestamp, ids, transition] = line.split("|").map((value) => value.trim());
  if (!transition?.includes("-> verified") || !/^\d{4}-\d\d-\d\dT/.test(timestamp)) continue;
  for (const id of ids.split("/").map((value) => value.trim())) verificationDates.set(id, timestamp);
}

const COMPONENTS = {
  "00": "Project governance",
  "02": "Tooling and development environment",
  "03": "System architecture",
  "04": "Configuration and startup",
  "05": "Storage engine",
  "06": "RESP protocol and TCP server",
  "07": "Command compatibility",
  "08": "Expiration and memory management",
  "09": "Persistence and recovery",
  "10": "Transactions and concurrency",
  "11": "Authentication and authorization",
  "12": "Replication and clustering",
  "13": "Messaging and streams",
  "14": "SDK and CLI",
  "15": "Control-plane API",
  "16": "Web authentication",
  "17": "Dashboard",
  "18": "MANOR demo application",
  "19": "Security validation",
  "20": "Observability",
  "21": "Testing",
  "22": "Benchmarking",
  "23": "Containers and local infrastructure",
  "24": "Kubernetes and infrastructure as code",
  "25": "CI/CD and supply chain",
  "26": "Backup and operations",
  "27": "Documentation",
  "28": "Public release",
  "29": "Final acceptance",
  "30": "Requirement decomposition",
  "31": "Technical references",
};

const tasks = sourceIds.map((source, index) => {
  const section = source.slice(4, 6);
  const line = canonical.split(/\r?\n/).find((entry) => entry.includes(source));
  const name = line?.replace(/^- \[.\] \*\*[^*]+\*\*\s*/, "").trim() ?? source;
  return {
    id: `P${section}-${String(index + 1).padStart(3, "0")}`,
    source,
    name,
    tier: Number(section) <= 14 ? "A" : Number(section) <= 18 ? "B" : Number(section) <= 27 ? "C/D" : "E",
    status: "pending",
    dependencies: [],
    component: COMPONENTS[section] ?? "Unassigned",
    implementationFiles: [],
    acceptanceTest: null,
    evidence: null,
    lastVerifiedCommit: null,
    lastVerifiedAt: null,
    blocker: null,
    implementationSummary: null,
    acceptanceResults: null,
    securityConsiderations: null,
    nextAction: null,
  };
});
const commandNames = [
  "PING","ECHO","AUTH","SELECT","QUIT","HELLO","CLIENT","GET","SET","DEL","EXISTS","TYPE","DBSIZE","MGET","MSET","SETNX",
  "INCR","DECR","INCRBY","DECRBY","EXPIRE","PEXPIRE","TTL","PTTL","PERSIST","APPEND","STRLEN","GETSET","GETDEL","GETEX","MSETNX","GETRANGE","SETRANGE","INCRBYFLOAT",
  "SCAN","RENAME","RENAMENX","COPY","UNLINK","RANDOMKEY","TOUCH","LPUSH","RPUSH","LPOP","RPOP","LLEN","LRANGE","LINDEX","LSET","LTRIM","LREM","LPUSHX","RPUSHX",
  "HSET","HGET","HMGET","HDEL","HGETALL","HEXISTS","HLEN","HKEYS","HVALS","HINCRBY","HSETNX","HSCAN","SADD","SREM","SMEMBERS","SISMEMBER","SCARD","SMISMEMBER","SUNION","SINTER","SDIFF","SSCAN","SPOP","SRANDMEMBER",
  "ZADD","ZREM","ZSCORE","ZCARD","ZRANGE","ZREVRANGE","ZRANK","ZREVRANK","ZINCRBY","ZCOUNT","ZRANGEBYSCORE","ZSCAN","MULTI","EXEC","DISCARD","WATCH","UNWATCH",
  "PUBLISH","SUBSCRIBE","UNSUBSCRIBE","PSUBSCRIBE","PUNSUBSCRIBE","PUBSUB","INFO","COMMAND","TIME","CONFIG","SAVE","BGSAVE","LASTSAVE","SLOWLOG","FLUSHDB","FLUSHALL",
  "XADD","XRANGE","XREVRANGE","XLEN","XTRIM","XREAD","XGROUP","XREADGROUP","XACK","XPENDING","XCLAIM","XAUTOCLAIM","BLPOP","BRPOP"
];
for (const command of commandNames) {
  tasks.push({
    id: `P-CMD-${command}`,
    source: "REQ-07",
    name: `Implement, validate and test ${command} with arity, reply type, type/TTL/memory/ACL/durability semantics.`,
    tier: "A/B/C",
    status: "pending",
    dependencies: [],
    component: "Command compatibility",
    implementationFiles: [],
    acceptanceTest: null,
    evidence: null,
    lastVerifiedCommit: null,
    lastVerifiedAt: null,
    blocker: null,
    implementationSummary: null,
    acceptanceResults: null,
    securityConsiderations: null,
    nextAction: null,
  });
}
for (let index = 1; index <= 45; index++) {
  const number = String(index).padStart(2, "0");
  tasks.push({
    id: `P-SEC-${number}`,
    source: "REQ-19",
    name: `Create and execute adversarial security scenario S${number}; record evidence or legitimate N/A/blocker.`,
    tier: "B/C",
    status: "pending",
    dependencies: [],
    component: "Security validation",
    implementationFiles: [],
    acceptanceTest: null,
    evidence: null,
    lastVerifiedCommit: null,
    lastVerifiedAt: null,
    blocker: null,
    implementationSummary: null,
    acceptanceResults: null,
    securityConsiderations: null,
    nextAction: null,
  });
}

const previousLedgerPath = "task-ledger.json";
const previous = fs.existsSync(previousLedgerPath) ? JSON.parse(fs.readFileSync(previousLedgerPath, "utf8")) : { tasks: [] };
const previousById = new Map(previous.tasks.map((task) => [task.id, task]));
for (const task of tasks) {
  const old = previousById.get(task.id);
  if (old) {
    task.status = old.status ?? task.status;
    for (const field of Object.keys(task)) {
      if (field !== "id" && field !== "source" && field !== "name" && field !== "tier") {
        task[field] = old[field] ?? task[field];
      }
    }
  }
  if (task.status === "verified" && !task.lastVerifiedAt) task.lastVerifiedAt = verificationDates.get(task.id) ?? null;
  if (task.status === "verified" && !task.lastVerifiedAt && task.evidence && fs.existsSync(task.evidence)) {
    const evidence = fs.readFileSync(task.evidence);
    const text = evidence[0] === 0xff && evidence[1] === 0xfe
      ? evidence.toString("utf16le")
      : evidence.toString("utf8");
    task.lastVerifiedAt = text.match(/Timestamp:\s*(\d{4}-\d\d-\d\dT[^\s]+)/)?.[1] ?? null;
  }
  if (task.status === "verified" && !task.acceptanceTest && task.evidence) {
    task.acceptanceTest = `See ${task.evidence} for task acceptance evidence; record a specific test here when applicable.`;
  }
  if (!task.nextAction) task.nextAction = task.status === "verified"
    ? "Retain status and rerun regressions when dependent code changes."
    : "Implement and verify this task.";
}
fs.writeFileSync(previousLedgerPath, JSON.stringify({
  schemaVersion: 1,
  metadataFields: [
    "id",
    "tier",
    "dependencies",
    "status",
    "component",
    "implementationFiles",
    "acceptanceTest",
    "evidence",
    "lastVerifiedCommit",
    "lastVerifiedAt",
    "blocker",
  ],
  tasks,
}, null, 2));

const counts = {
  total: tasks.length,
  verified: tasks.filter((task) => task.status === "verified").length,
  pending: tasks.filter((task) => task.status === "pending").length,
  inProgress: tasks.filter((task) => task.status === "in-progress").length,
  failed: tasks.filter((task) => task.status === "failed" || task.status === "reopened").length,
  blocked: tasks.filter((task) => task.status === "blocked").length,
  notApplicable: tasks.filter((task) => task.status === "not-applicable").length,
};
const nextTask = tasks.find((task) => task.status === "pending");
const completion = ((counts.verified / counts.total) * 100).toFixed(2);
const tableValue = (value) => String(value ?? "not recorded").replace(/\|/g, "\\|");
const rows = tasks.map((task) => `| ${task.id} | ${task.source} | ${task.tier} | ${task.status} | ${tableValue(task.dependencies.join(", ") || "none recorded")} | ${tableValue(task.component)} | ${tableValue(task.implementationFiles.join(", ") || "not recorded")} | ${tableValue(task.acceptanceTest)} | ${tableValue(task.evidence)} | ${tableValue(task.lastVerifiedCommit)} / ${tableValue(task.lastVerifiedAt)} | ${tableValue(task.blocker)} | ${tableValue(task.name)} |`);
const plan = `# NexusDB Master Development Plan

## Exhaustive Requirement Ledger

Current policy: every source \`REQ-*\` item is one atomic task until it is expanded or marked not-applicable. Each ledger task stores release tier, explicit dependencies (an empty array means none recorded), responsible component, implementation files, acceptance test, evidence, last verification commit/date, and blocker.

| Task ID | Source ID | Tier | Status | Dependencies | Component | Implementation files | Acceptance test | Evidence | Last verified commit / date | Blocker | Atomic requirement |
|---|---|---|---|---|---|---|---|---|---|---|---|
${rows.join("\n")}

## Mandatory Expanded Work

- [ ] P-SEC-001 through P-SEC-045: add one atomic task per S01-S45 security scenario.
- [ ] P-CMD-001 through P-CMD-*: add one atomic task per supported command and option family.
- [ ] P-API-001 through P-API-*: add one atomic task per API route and browser page.
- [ ] P-INFRA-001 through P-INFRA-*: add one atomic task per Docker, Kubernetes, Terraform and CI/CD deliverable.
- [ ] P-TEST-001 through P-TEST-*: add one atomic task per test category and acceptance gate.

## Live Counts

- Total source-ledger tasks: ${counts.total}
- Verified: ${counts.verified}
- Pending: ${counts.pending}
- In progress: ${counts.inProgress}
- Failed/reopened: ${counts.failed}
- Blocked: ${counts.blocked}
- Not applicable: ${counts.notApplicable}
- Required completion percentage: ${completion}%
- Next ready task: ${nextTask?.id ?? "none"}
`;
fs.writeFileSync("MASTER_PLAN.md", plan);

const mirror = tasks.map((task) => `- [${task.status === "verified" ? "x" : " "}] ${task.id} ${task.name}
  - Source: ${task.source}
  - Required / conditional: required local
  - Depends on: ${task.dependencies.join(", ") || "none recorded"}
  - Responsible component: ${task.component}
  - Status: ${task.status}
  - What was implemented: ${task.implementationSummary ?? (task.status === "verified" ? "Previously verified; consult the recorded evidence and event history." : "Not yet verified.")}
  - Changed files: ${task.implementationFiles.join("; ") || (task.status === "verified" ? "Not normalized in the task ledger; consult evidence." : "None recorded yet.")}
  - Acceptance test: ${task.acceptanceTest ?? "Not recorded yet."}
  - Acceptance tests / results: ${task.acceptanceResults ?? (task.status === "verified" ? "Historical task verification is recorded in the evidence/event history; see TEST_REPORT.md for current suite results." : "Not yet run.")}
  - Evidence: ${task.evidence ?? "none"}
  - Last verified commit: ${task.lastVerifiedCommit ?? "Not recorded."}
  - Verified at: ${task.lastVerifiedAt ?? "Not yet verified."}
  - Security considerations: ${task.securityConsiderations ?? "Not recorded."}
  - Blocker: ${task.blocker ?? (task.status === "blocked" ? "Blocker details required." : "None recorded.")}
  - Next action: ${task.nextAction}`);
const liveCanonical = fs.readFileSync(canonicalPath, "utf8");
const startMarker = "<!-- LIVE ATOMIC TASK ENTRIES START -->";
const endMarker = "<!-- LIVE ATOMIC TASK ENTRIES END -->";
const start = liveCanonical.indexOf(startMarker);
const end = liveCanonical.indexOf(endMarker);
if (start < 0 || end < 0) throw new Error("Canonical live task marker block is missing");
const mirroredCanonical = liveCanonical.slice(0, start + startMarker.length)
  + "\n\n" + mirror.join("\n\n")
  + "\n\n" + liveCanonical.slice(end);
const eventStart = mirroredCanonical.indexOf("<!-- LIVE EVENT HISTORY START -->");
const eventEnd = mirroredCanonical.indexOf("<!-- LIVE EVENT HISTORY END -->");
const eventHistory = eventStart >= 0 && eventEnd > eventStart
  ? mirroredCanonical.slice(eventStart, eventEnd)
  : "";
const latestEvent = [...eventHistory.matchAll(/^(\d{4}-\d\d-\d\dT[^\s]+)\s+\|\s+([^|]+)\|\s+pending\s+->\s+verified\s+\|/gm)]
  .sort((left, right) => left[1].localeCompare(right[1]))
  .pop();
const statusValues = {
  "Full project status": "Partial; not release-ready",
  "Current tier / phase": "Pre-Tier A / core stabilization and remaining requirements",
  "Last updated (timestamp and timezone)": new Date().toISOString(),
  "Total atomic tasks": String(counts.total),
  "Applicable required tasks": String(counts.total - counts.notApplicable),
  "Verified required tasks": String(counts.verified),
  "Pending / in-progress / failed-reopened / blocked required": `${counts.pending} / ${counts.inProgress} / ${counts.failed} / ${counts.blocked}`,
  "Optional and conditional tasks (by status)": "Not separately classified in the generated ledger",
  "Legitimately not-applicable tasks": String(counts.notApplicable),
  "Required completion percentage": `${completion}%`,
  "Last verified task ID": latestEvent ? latestEvent[2].trim() : "None recorded",
  "Outstanding local / external required tasks": `${counts.pending} ledger tasks remain pending; full-project final gates are not verified.`,
  "Next ready task ID and action": nextTask ? `${nextTask.id}: ${nextTask.name}` : "None",
  "Tracker validation result / evidence": "Run npm run verify:progress; see reports/evidence/ for sanitized task evidence.",
  "Final completion gate": "Not verified",
};
const statusStart = mirroredCanonical.indexOf("| Field | Current value |");
if (statusStart >= 0) {
  const statusEnd = mirroredCanonical.indexOf("\n\n### 33.2", statusStart);
  if (statusEnd < 0) throw new Error("Canonical project status table boundary is missing");
  const statusTable = [
    "| Field | Current value |",
    "|---|---|",
    ...Object.entries(statusValues).map(([field, value]) => `| ${field} | ${value} |`),
  ].join("\n");
  fs.writeFileSync(canonicalPath, mirroredCanonical.slice(0, statusStart) + statusTable + mirroredCanonical.slice(statusEnd));
} else {
  fs.writeFileSync(canonicalPath, mirroredCanonical);
}
