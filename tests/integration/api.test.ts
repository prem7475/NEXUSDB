import { describe, expect, it } from "vitest";
import request from "supertest";
import { createApi } from "../../apps/api/src/index";
import { NexusObservability } from "../../packages/observability/src/index";

describe("NexusDB control API", () => {
  it("reports live, ready and version state", async () => {
    const observability = new NexusObservability();
    const app = createApi({ observability, engineReady: () => true });
    expect((await request(app).get("/health/live")).status).toBe(200);
    expect((await request(app).get("/health/ready")).status).toBe(200);
    expect((await request(app).get("/api/v1/version")).body.version).toBe("0.1.0");
  });

  it("returns readiness failure from real dependency state", async () => {
    const observability = new NexusObservability();
    const app = createApi({ observability, engineReady: () => false });
    expect((await request(app).get("/health/ready")).status).toBe(503);
  });

  it("serves real Prometheus metrics with security headers", async () => {
    const observability = new NexusObservability();
    observability.recordCommand("GET", "success", 1);
    const app = createApi({ observability });
    const response = await request(app).get("/metrics");
    expect(response.status).toBe(200);
    expect(response.text).toContain("nexusdb_commands_total");
    expect(response.headers["x-content-type-options"]).toBe("nosniff");
  });
});
