# ADR 0002: Original RESP2 Subset

## Status

Accepted for initial implementation.

## Context

Supported Redis clients need a practical standalone protocol, while broad Redis compatibility would create unsupported scope.

## Decision

Implement a documented RESP2 subset in an original parser and encoder. Do not claim Redis wire-format ownership or RDB/AOF compatibility.

## Consequences

- External clients can be tested against supported commands.
- Unsupported commands and flags must return explicit predictable errors.
