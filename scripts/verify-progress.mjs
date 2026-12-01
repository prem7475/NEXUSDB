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
const ids = ledger.tasks.map((task) => task.id);
if (new Set(ids).size !== ids.length) throw new Error("Duplicate task IDs found");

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

if (missingPlan.length || missingCanonical.length || missingEvidence.length || missingSource.length || planMismatches.length || canonicalMismatches.length) {
  const details = [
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
