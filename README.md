# NexusDB

NexusDB is a local-first, Redis-inspired in-memory database server implemented as a TypeScript monorepo. It uses a custom in-memory engine and native Node.js TCP networking, not official Redis storage.

## Requirements

- Node.js 24 or newer
- npm 11 or newer

## Development

```bash
npm install
npm run dev
npm run test
npm run typecheck
npm run build
```

The server listens on `127.0.0.1:6380` by default. It is a separate development port from official Redis.

NexusDB accepts a subset of Redis Serialization Protocol 2 (RESP2) commands over TCP, so compatible RESP2 clients can connect for supported operations. It is not a Redis-compatible replacement: unsupported commands, RESP3 features, cluster behavior, and production-grade durability/security are not provided yet. `SELECT` is tracked per TCP connection, but database selection is not an authorization or tenant-isolation boundary.
