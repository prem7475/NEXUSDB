import net from "node:net";
import { performance } from "node:perf_hooks";

export interface BenchmarkOptions {
  host: string;
  port: number;
  payloadBytes: number;
  operations: number;
  warmup: number;
  concurrency: number;
}

export interface BenchmarkResult {
  operations: number;
  errors: number;
  throughput: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
}

function percentile(sorted: number[], fraction: number): number {
  if (sorted.length === 0) return 0;
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * fraction) - 1)];
}

export async function runTcpBenchmark(options: BenchmarkOptions): Promise<BenchmarkResult> {
  const payload = "x".repeat(options.payloadBytes);
  const samples: number[] = [];
  let errors = 0;
  const runOne = async (): Promise<void> => {
    const socket = net.createConnection({ host: options.host, port: options.port });
    await new Promise<void>((resolve, reject) => {
      socket.once("connect", () => resolve());
      socket.once("error", reject);
    });
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      socket.once("data", () => {
        if (settled) return;
        settled = true;
        resolve();
      });
      socket.once("error", reject);
      const start = performance.now();
      socket.write(`*3\r\n$3\r\nSET\r\n$4\r\nbench\r\n$${payload.length}\r\n${payload}\r\n`);
      socket.once("data", () => {
        samples.push(performance.now() - start);
      });
    });
    socket.destroy();
  };
  for (let i = 0; i < options.warmup; i++) {
    try { await runOne(); } catch { errors++; }
  }
  const start = performance.now();
  const batches = Math.ceil(options.operations / options.concurrency);
  for (let batch = 0; batch < batches; batch++) {
    const count = Math.min(options.concurrency, options.operations - batch * options.concurrency);
    await Promise.all(Array.from({ length: count }, async () => {
      try { await runOne(); } catch { errors++; }
    }));
  }
  const elapsedSeconds = (performance.now() - start) / 1000;
  samples.sort((a, b) => a - b);
  return {
    operations: options.operations,
    errors,
    throughput: elapsedSeconds > 0 ? options.operations / elapsedSeconds : 0,
    p50: percentile(samples, 0.50),
    p95: percentile(samples, 0.95),
    p99: percentile(samples, 0.99),
    max: samples.at(-1) ?? 0,
  };
}

if (import.meta.url === `file://${process.argv[1]?.replace(/\\/g, "/")}`) {
  const result = await runTcpBenchmark({
    host: process.env.BENCHMARK_HOST ?? "127.0.0.1",
    port: Number(process.env.BENCHMARK_PORT ?? 6380),
    payloadBytes: Number(process.env.BENCHMARK_PAYLOAD_BYTES ?? 128),
    operations: Number(process.env.BENCHMARK_OPERATIONS ?? 100),
    warmup: Number(process.env.BENCHMARK_WARMUP ?? 10),
    concurrency: Number(process.env.BENCHMARK_CONCURRENT ?? 10),
  }).catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : "benchmark failed"}\n`);
    process.exitCode = 1;
  });
  if (result) process.stdout.write(JSON.stringify(result, null, 2) + "\n");
}
