# NexusDB Benchmarks

## Status

No reproducible benchmark result is recorded yet. A raw TCP benchmark harness exists at `apps/server/src/benchmark.ts`, and `npm run benchmark` is available. The harness has not been run as part of this handoff, so no throughput or latency claim is made.

## Required Before Reporting Results

- Record hardware/OS, Node.js version, build mode, server configuration and benchmark command.
- Include warm-up, duration, request mix, concurrency, payload sizes and error counts.
- Record throughput and P50/P95/P99/max latency, with repeated runs and variance.
- Separate engine-only from end-to-end measurements; compare with Redis only under a documented equivalent setup.
- Retain raw sanitized output under `reports/evidence/` and avoid extrapolating beyond tested conditions.

## Current Result

| Date | Workload | Result |
|---|---|---|
| Not run | NexusDB TCP benchmark | No measurements available |
