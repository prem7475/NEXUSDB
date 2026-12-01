import { describe, expect, it } from "vitest";
import { NexusObservability } from "../../packages/observability/src/index";

describe("NexusObservability", () => {
  it("records bounded command metrics without raw values", async () => {
    const observability = new NexusObservability();
    observability.recordCommand("SET", "success", 2);
    observability.recordCommand("secret-key", "error", 1);
    const metrics = await observability.metrics();
    expect(metrics).toContain("nexusdb_commands_total");
    expect(metrics).toContain('command="SET"');
    expect(metrics).not.toContain("secret-key");
  });
});
