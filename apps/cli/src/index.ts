import { NexusClient } from "@nexusdb/client";

export interface CliOptions {
  host: string;
  port: number;
  auth?: string;
  timeoutMs: number;
  json: boolean;
  raw: boolean;
  command: string[];
}

export function parseCliArguments(argv: readonly string[]): CliOptions {
  let host = "127.0.0.1";
  let port = 6380;
  let auth: string | undefined;
  let timeoutMs = 5000;
  let json = false;
  let raw = false;
  const command: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--host") host = argv[++i] ?? host;
    else if (arg === "--port") port = Number(argv[++i]);
    else if (arg === "--auth") auth = argv[++i];
    else if (arg === "--timeout") timeoutMs = Number(argv[++i]);
    else if (arg === "--json") json = true;
    else if (arg === "--raw") raw = true;
    else if (arg === "--help" || arg === "-h") command.push("--help");
    else if (arg === "--version") command.push("--version");
    else command.push(arg);
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("invalid --port");
  if (!Number.isInteger(timeoutMs) || timeoutMs < 100) throw new Error("invalid --timeout");
  return { host, port, auth, timeoutMs, json, raw, command };
}

export function formatCliReply(value: unknown, options: Pick<CliOptions, "json" | "raw">): string {
  if (Buffer.isBuffer(value)) {
    if (options.raw) return value.toString("binary");
    if (options.json) return JSON.stringify(value.toString("utf8"));
    return value.toString("utf8");
  }
  if (value === null) return "(nil)";
  if (options.json) {
    const normalized = Array.isArray(value)
      ? value.map((item) => Buffer.isBuffer(item) ? item.toString("utf8") : item)
      : value;
    return JSON.stringify(normalized);
  }
  if (Array.isArray(value)) return value.map((item) => formatCliReply(item, options)).join("\n");
  return String(value);
}

export async function runCli(argv: readonly string[]): Promise<number> {
  const options = parseCliArguments(argv);
  if (options.command.includes("--help")) {
    process.stdout.write("nexusdb [--host HOST] [--port PORT] [--auth TOKEN] [--timeout MS] [--json|--raw] COMMAND [ARG...]\n");
    return 0;
  }
  if (options.command.includes("--version")) {
    process.stdout.write("nexusdb 0.1.0\n");
    return 0;
  }
  if (options.command.length === 0) throw new Error("a command is required");
  const client = new NexusClient({ host: options.host, port: options.port, auth: options.auth, timeoutMs: options.timeoutMs });
  await client.connect();
  try {
    const [command, ...args] = options.command;
    const reply = await client.sendCommand(command, args);
    process.stdout.write(formatCliReply(reply, options) + "\n");
    return 0;
  } finally {
    await client.disconnect();
  }
}

if (import.meta.url === `file://${process.argv[1]?.replace(/\\/g, "/")}`) {
  runCli(process.argv.slice(2)).then((code) => process.exitCode = code).catch((error) => {
    process.stderr.write(`nexusdb: ${error instanceof Error ? error.message : "unknown error"}\n`);
    process.exitCode = 1;
  });
}
