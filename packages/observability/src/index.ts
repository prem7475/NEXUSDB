import pino from "pino";
import { Counter, Gauge, Histogram, Registry } from "prom-client";

export class NexusObservability {
  readonly registry = new Registry();
  readonly logger = pino({
    level: process.env.LOG_LEVEL ?? "info",
    redact: ["req.headers.authorization", "authToken", "*.password", "*.secret", "args"],
  });
  readonly commands = new Counter({
    name: "nexusdb_commands_total",
    help: "Total allowlisted database commands",
    labelNames: ["command", "outcome"],
    registers: [this.registry],
  });
  readonly commandLatency = new Histogram({
    name: "nexusdb_command_duration_seconds",
    help: "Allowlisted database command execution duration",
    labelNames: ["command"],
    buckets: [0.001, 0.005, 0.01, 0.05, 0.1, 0.25, 0.5, 1],
    registers: [this.registry],
  });
  readonly connections = new Gauge({
    name: "nexusdb_connections_active",
    help: "Active database TCP connections",
    registers: [this.registry],
  });
  readonly logicalDataBytes = new Gauge({
    name: "nexusdb_logical_data_bytes",
    help: "Estimated logical key and value bytes",
    registers: [this.registry],
  });
  readonly processRssBytes = new Gauge({
    name: "nexusdb_process_rss_bytes",
    help: "Process resident memory bytes",
    registers: [this.registry],
  });
  readonly keyCount = new Gauge({
    name: "nexusdb_keys",
    help: "Current database key count",
    registers: [this.registry],
  });
  readonly expiredKeys = new Counter({
    name: "nexusdb_expired_keys_total",
    help: "Keys expired through lazy or active expiry",
    registers: [this.registry],
  });
  readonly evictedKeys = new Counter({
    name: "nexusdb_evicted_keys_total",
    help: "Keys evicted under a configured policy",
    registers: [this.registry],
  });

  recordCommand(command: string, outcome: "success" | "error", durationMs: number): void {
    const allowlisted = /^[A-Z][A-Z0-9_]{0,31}$/.test(command) ? command : "UNKNOWN";
    this.commands.labels(allowlisted, outcome).inc();
    this.commandLatency.labels(allowlisted).observe(durationMs / 1000);
  }

  async metrics(): Promise<string> {
    return this.registry.metrics();
  }
}
