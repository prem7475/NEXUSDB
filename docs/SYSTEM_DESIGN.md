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
3. Each TCP connection applies its own selected database while synchronously invoking `NexusEngine`; WATCH versions retain the binary key identity and database observed by that connection.
4. The engine mutates or reads native collections.
5. `serializeResp` sends a RESP2 response.

Database selection is connection-local in the TCP server. It is not an authorization boundary: the configured role and key-prefix policy is applied across the engine's databases. Separate per-database tenant ACLs are not yet implemented.

## Persistence

The implemented snapshot format is a versioned JSON payload with a SHA-256 checksum. Snapshot writes use a temporary file, restrictive mode and atomic rename. Restoring is only enabled after checksum verification and format validation.

## Known Current Limitations

- WAL-backed crash recovery is not integrated into committed engine mutations.
- TLS and complete principal/database ACLs are not implemented.
- WATCH/EXEC still needs eviction-conflict coverage; transaction queue-time validation and EXECABORT semantics remain incomplete.
- Replication and clustering are not implemented.
- The dashboard is an operational shell; most administrative workflows are unavailable.
- Node.js garbage collection and heap memory are not a substitute for engine-managed memory accounting.
