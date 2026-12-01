# ADR 0001: Node.js and TypeScript Engine

## Status

Accepted for initial implementation.

## Context

The project needs a typed, portable server and SDK suitable for rapid implementation on Windows and Linux.

## Decision

Use Node.js with strict TypeScript and native `node:net`, `node:buffer`, `node:fs/promises` and native collections.

## Consequences

- Node.js is retained for the initial engine and networking stack.
- Memory accounting must distinguish process RSS/heap and logical dataset estimates.
- Official Redis is used only as a comparison oracle.
