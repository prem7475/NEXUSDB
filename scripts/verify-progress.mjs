import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
const canonicalPath = path.join(root, "Redis_Engine_Master_Agent_Prompt.md");
const planPath = path.join(root, "MASTER_PLAN.md");
const ledgerPath = path.join(root, "task-ledger.json");

if (!fs.existsSync(canonicalPath) || !fs.existsSync(planPath) || !fs.existsSync(ledgerPath)) {
  throw new Error("Missing canonical specification, master plan or task ledger");
}

const ledger = JSON.parse(fs.readFileSync(ledgerPath, "utf8"));
const allowedStatuses = new Set(["pending", "in-progress", "blocked", "verified", "not-applicable"]);
const requiredMetadataFields = [
  "dependencies",
  "component",
  "implementationFiles",
  "acceptanceTest",
  "evidence",
  "lastVerifiedCommit",
  "lastVerifiedAt",
  "blocker",
];
const metadataErrors = [];
const ids = ledger.tasks.map((task) => task.id);
if (new Set(ids).size !== ids.length) throw new Error("Duplicate task IDs found");
if (ledger.schemaVersion !== 1) metadataErrors.push("task-ledger.json must declare schemaVersion 1");
for (const field of requiredMetadataFields) {
  if (!ledger.metadataFields?.includes(field)) metadataErrors.push(`task-ledger.json metadataFields is missing '${field}'`);
}
for (const task of ledger.tasks) {
  for (const field of requiredMetadataFields) {
    if (!Object.prototype.hasOwnProperty.call(task, field)) metadataErrors.push(`${task.id}: missing ${field}`);
  }
  if (!allowedStatuses.has(task.status)) metadataErrors.push(`${task.id}: invalid status '${task.status}'`);
  if (!Array.isArray(task.dependencies) || task.dependencies.some((dependency) => typeof dependency !== "string")) {
    metadataErrors.push(`${task.id}: dependencies must be an array of task IDs`);
  } else if (new Set(task.dependencies).size !== task.dependencies.length) {
    metadataErrors.push(`${task.id}: dependencies must not contain duplicates`);
  }
  if (!Array.isArray(task.implementationFiles) || task.implementationFiles.some((file) => typeof file !== "string")) {
    metadataErrors.push(`${task.id}: implementationFiles must be an array of paths`);
  }
  if (typeof task.component !== "string" || task.component.trim() === "") metadataErrors.push(`${task.id}: component must be a non-empty string`);
  if (task.acceptanceTest !== null && typeof task.acceptanceTest !== "string") metadataErrors.push(`${task.id}: acceptanceTest must be a string or null`);
  if (task.lastVerifiedCommit !== null && typeof task.lastVerifiedCommit !== "string") metadataErrors.push(`${task.id}: lastVerifiedCommit must be a string or null`);
  if (task.lastVerifiedAt !== null && (typeof task.lastVerifiedAt !== "string" || Number.isNaN(Date.parse(task.lastVerifiedAt)))) {
    metadataErrors.push(`${task.id}: lastVerifiedAt must be an ISO-compatible date or null`);
  }
  if (task.blocker !== null && typeof task.blocker !== "string") metadataErrors.push(`${task.id}: blocker must be a string or null`);
  if (task.status === "verified" && (!task.evidence || !task.lastVerifiedAt || !task.acceptanceTest)) {
    metadataErrors.push(`${task.id}: verified tasks require evidence, acceptanceTest, and lastVerifiedAt`);
  }
  if (task.status === "verified" && task.dependencies?.some((dependency) => {
    const prerequisite = ledger.tasks.find((candidate) => candidate.id === dependency);
    return prerequisite && !["verified", "not-applicable"].includes(prerequisite.status);
  })) {
    metadataErrors.push(`${task.id}: cannot be verified while a dependency is incomplete`);
  }
  if (task.status === "blocked" && (!task.blocker || task.blocker.trim() === "")) {
    metadataErrors.push(`${task.id}: blocked tasks require blocker details`);
  }
  if (task.status === "not-applicable" && (!task.blocker || task.blocker.trim() === "")) {
    metadataErrors.push(`${task.id}: not-applicable tasks require a rationale in blocker`);
  }
}
for (const task of ledger.tasks) {
  for (const dependency of task.dependencies ?? []) {
    if (!ids.includes(dependency)) metadataErrors.push(`${task.id}: unknown dependency '${dependency}'`);
    if (dependency === task.id) metadataErrors.push(`${task.id}: task cannot depend on itself`);
  }
}
const visiting = new Set();
const visited = new Set();
const taskById = new Map(ledger.tasks.map((task) => [task.id, task]));
function visitDependencies(taskId) {
  if (visiting.has(taskId)) {
    metadataErrors.push(`${taskId}: dependency cycle detected`);
    return;
  }
  if (visited.has(taskId)) return;
  visiting.add(taskId);
  for (const dependency of taskById.get(taskId)?.dependencies ?? []) {
    if (taskById.has(dependency)) visitDependencies(dependency);
  }
  visiting.delete(taskId);
  visited.add(taskId);
}
for (const task of ledger.tasks) visitDependencies(task.id);

const plan = fs.readFileSync(planPath, "utf8");
const canonical = fs.readFileSync(canonicalPath, "utf8");
const missingPlan = ledger.tasks.filter((task) => !plan.includes(task.id));
const missingCanonical = ledger.tasks.filter((task) => !canonical.includes(task.id));
const missingEvidence = ledger.tasks.filter((task) => task.status === "verified" && (!task.evidence || !fs.existsSync(path.join(root, task.evidence))));
const planMismatches = [];
const canonicalMismatches = [];
const liveStart = canonical.indexOf("<!-- LIVE ATOMIC TASK ENTRIES START -->");
const liveEnd = canonical.indexOf("<!-- LIVE ATOMIC TASK ENTRIES END -->");
if (liveStart < 0 || liveEnd <= liveStart) throw new Error("Canonical live task markers are missing or out of order");
const liveTasks = canonical.slice(liveStart, liveEnd);
const liveLines = liveTasks.split(/\r?\n/);
for (const task of ledger.tasks) {
  const planRow = plan.match(new RegExp(`^\\| ${task.id} \\|[^|]*\\|[^|]*\\| ([^|]+) \\|`, "m"));
  if (!planRow || planRow[1].trim() !== task.status) planMismatches.push(task.id);

  const entryIndex = liveLines.findIndex((line) => {
    const header = line.match(/^- \[([ x])\] (\S+) /);
    return header?.[2] === task.id;
  });
  const nextEntryIndex = liveLines.findIndex((line, index) => index > entryIndex && /^- \[[ x]\] \S+ /.test(line));
  const entryLines = entryIndex < 0 ? [] : liveLines.slice(entryIndex, nextEntryIndex < 0 ? liveLines.length : nextEntryIndex);
  const header = entryLines[0]?.match(/^- \[([ x])\] (\S+) /);
  const checked = task.status === "verified";
  if (!header
    || (header[1] === "x") !== checked
    || !entryLines.includes(`  - Status: ${task.status}`)) {
    canonicalMismatches.push(task.id);
  }
}

const sourceIds = [...canonical.matchAll(/REQ-[0-9]+-[0-9]+/g)].map((match) => match[0]);
const uniqueSourceIds = new Set(sourceIds);
const mapped = new Set(ledger.tasks.map((task) => task.source).flatMap((value) => value ? [value] : []));
const missingSource = [...uniqueSourceIds].filter((id) => !mapped.has(id));

if (metadataErrors.length || missingPlan.length || missingCanonical.length || missingEvidence.length || missingSource.length || planMismatches.length || canonicalMismatches.length) {
  const details = [
    metadataErrors.length ? `Invalid task metadata:\n${metadataErrors.join("\n")}` : "",
    missingPlan.length ? `Missing from MASTER_PLAN: ${missingPlan.map((task) => task.id).join(", ")}` : "",
    missingCanonical.length ? `Missing from canonical prompt: ${missingCanonical.map((task) => task.id).join(", ")}` : "",
    missingEvidence.length ? `Missing evidence: ${missingEvidence.map((task) => task.id).join(", ")}` : "",
    missingSource.length ? `Unmapped source requirements: ${missingSource.join(", ")}` : "",
    planMismatches.length ? `MASTER_PLAN status mismatch: ${planMismatches.join(", ")}` : "",
    canonicalMismatches.length ? `Canonical checkbox/status mismatch: ${canonicalMismatches.join(", ")}` : "",
  ].filter(Boolean);
  throw new Error(details.join("\n"));
}

const counts = {
  total: ledger.tasks.length,
  verified: ledger.tasks.filter((task) => task.status === "verified").length,
  pending: ledger.tasks.filter((task) => task.status === "pending").length,
  inProgress: ledger.tasks.filter((task) => task.status === "in-progress").length,
  failed: ledger.tasks.filter((task) => task.status === "failed" || task.status === "reopened").length,
  blocked: ledger.tasks.filter((task) => task.status === "blocked").length,
  notApplicable: ledger.tasks.filter((task) => task.status === "not-applicable").length,
};
console.log(JSON.stringify({
  ...counts,
  sourceRequirements: uniqueSourceIds.size,
  requiredCompletionPercentage: ((counts.verified / ledger.tasks.length) * 100).toFixed(2),
}, null, 2));
