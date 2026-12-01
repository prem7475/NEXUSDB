# NexusDB System Design

## Current Architecture

```text
Redis-compatible client
          |
       TCP/RESP2
          |
Native Node.js TCP server
          |
Custom NexusEngine
          |
Maps and native TypeScript collections
          |
Optional checksummed snapshot files
```

NexusDB currently uses native Node.js maps and collections as a custom storage engine. It does not use official Redis or another external database for key-value storage.

## Request Lifecycle

1. A TCP socket receives bytes.
2. `RespParser` handles partial packets and pipelined arrays.
3. Arguments are validated and routed to `NexusEngine`.
4. The engine mutates or reads native collections.
5. `serializeResp` sends a RESP2 response.

## Persistence

The implemented snapshot format is a versioned JSON payload with a SHA-256 checksum. Snapshot writes use a temporary file, restrictive mode and atomic rename. Restoring is only enabled after checksum verification and format validation.

## Known Current Limitations

- Persistence and TCP startup are not yet integrated into the final server lifecycle.
- Authentication, TLS and command authorization are not implemented.
- Replication and clustering are not implemented.
- Dashboard, control API and SDK are not implemented.
- Node.js garbage collection and heap memory are not a substitute for engine-managed memory accounting.
