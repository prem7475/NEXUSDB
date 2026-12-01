import express from "express";
import helmet from "helmet";
import cors from "cors";
import { createRequire } from "node:module";
import type { RequestHandler } from "express";
import { NexusObservability } from "@nexusdb/observability";

export interface ApiDependencies {
  observability: NexusObservability;
  engineReady?: () => boolean | Promise<boolean>;
}

export function createApi(dependencies: ApiDependencies) {
  const app = express();
  app.disable("x-powered-by");
  app.use(helmet());
  app.use(cors({ origin: ["http://127.0.0.1:5173"], credentials: true, methods: ["GET","POST","PATCH","DELETE"] }));
  app.use(express.json({ limit: "64kb" }));
  const require = createRequire(import.meta.url);
  const pinoHttpFactory = require("pino-http") as (options: { logger: unknown }) => RequestHandler;
  app.use(pinoHttpFactory({ logger: dependencies.observability.logger }));

  app.get("/health/live", (_request, response) => response.status(200).json({ status: "alive" }));
  app.get("/health/ready", async (_request, response) => {
    const ready = dependencies.engineReady ? await dependencies.engineReady() : true;
    response.status(ready ? 200 : 503).json({ status: ready ? "ready" : "not-ready" });
  });
  app.get("/api/v1/version", (_request, response) => response.status(200).json({ name: "NexusDB", version: "0.1.0" }));
  app.get("/metrics", async (_request, response) => {
    response.setHeader("Content-Type", "text/plain; version=0.0.4");
    response.status(200).send(await dependencies.observability.metrics());
  });
  return app;
}

if (import.meta.url === `file://${process.argv[1]?.replace(/\\/g, "/")}`) {
  const observability = new NexusObservability();
  const app = createApi({ observability });
  const port = Number(process.env.API_PORT ?? 8080);
  app.listen(port, process.env.API_HOST ?? "127.0.0.1", () => {
    observability.logger.info({ port }, "NexusDB API listening");
  });
}
