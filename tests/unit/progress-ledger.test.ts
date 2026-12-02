import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const scriptPath = path.join(process.cwd(), "scripts", "verify-progress.mjs");
let fixtureRoot = "";

function createFixture(task: Record<string, unknown> = {}) {
  fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), "nexusdb-progress-"));
  const taskId = "TEST-001";
  const sourceId = "REQ-01-001";
  const metadataFields = [
    "dependencies",
    "component",
    "implementationFiles",
    "acceptanceTest",
    "evidence",
    "lastVerifiedCommit",
    "lastVerifiedAt",
    "blocker",
  ];
  const ledgerTask = {
    id: taskId,
    source: sourceId,
    name: "Exercise ledger validation.",
    tier: "A",
    status: "pending",
    dependencies: [],
    component: "Testing",
    implementationFiles: [],
    acceptanceTest: null,
    evidence: null,
    lastVerifiedCommit: null,
    lastVerifiedAt: null,
    blocker: null,
    ...task,
  };
  fs.writeFileSync(path.join(fixtureRoot, "task-ledger.json"), JSON.stringify({
    schemaVersion: 1,
    metadataFields,
    tasks: [ledgerTask],
  }));
  fs.writeFileSync(path.join(fixtureRoot, "MASTER_PLAN.md"), [
    "| Task ID | Source ID | Tier | Status | Requirement |",
    "|---|---|---|---|---|",
    `| ${taskId} | ${sourceId} | A | ${ledgerTask.status} | Exercise ledger validation. |`,
  ].join("\n"));
  fs.writeFileSync(path.join(fixtureRoot, "Redis_Engine_Master_Agent_Prompt.md"), [
    `Source requirement ${sourceId}.`,
    "<!-- LIVE ATOMIC TASK ENTRIES START -->",
    `- [ ] ${taskId} Exercise ledger validation.`,
    `  - Status: ${ledgerTask.status}`,
    "<!-- LIVE ATOMIC TASK ENTRIES END -->",
  ].join("\n"));
}

afterEach(() => {
  if (fixtureRoot) fs.rmSync(fixtureRoot, { recursive: true, force: true });
  fixtureRoot = "";
});

describe("progress ledger validation", () => {
  it("accepts a complete pending-task metadata record", () => {
    createFixture();
    const result = spawnSync(process.execPath, [scriptPath], { cwd: fixtureRoot, encoding: "utf8" });

    expect(result.status).toBe(0);
    expect(result.stdout).toContain('"pending": 1');
  });

  it("rejects a task missing its responsible component", () => {
    createFixture({ component: undefined });
    const result = spawnSync(process.execPath, [scriptPath], { cwd: fixtureRoot, encoding: "utf8" });

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("missing component");
  });

  it("rejects cyclic task dependencies", () => {
    createFixture({ dependencies: ["TEST-001"] });
    const result = spawnSync(process.execPath, [scriptPath], { cwd: fixtureRoot, encoding: "utf8" });

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("dependency cycle detected");
  });
});
