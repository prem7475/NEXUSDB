# NexusDB Security Audit

## Status and Scope

This is a current-state risk summary, not a complete security audit or production approval. It records source inspection and test observations from the local development workspace on 2026-12-01. No public deployment was performed. No Gitleaks, SAST, container scan, full dependency audit or penetration test was run during this handoff.

## Findings

| Finding | Status | Evidence / Required action |
|---|---|---|
| TCP authentication defaults to disabled | Open risk | `apps/server/src/index.ts` defaults `NEXUSDB_REQUIRE_AUTH` to false. Keep the service on loopback/private networks until secure defaults and deployment controls are complete. |
| API metrics are unauthenticated | Open risk | `apps/api/src/index.ts` serves `/metrics` without an authentication middleware; integration tests observed HTTP 200. Restrict or authenticate before network exposure. |
| TLS is not implemented for the TCP engine | Open risk | TCP traffic is plaintext. Do not send credentials or application traffic over untrusted networks. |
| ACL policy is incomplete | Open risk | A first-pass command/key authorization package is wired into the TCP server; complete identity, command/key coverage, namespace enforcement, subscription handling and authorization testing. |
| WAL durability is incomplete | Open risk | A checksummed WAL prototype exists but is not integrated into all committed engine mutations and restart recovery. Do not claim crash-safe durability. |
| WATCH behavior needs stronger verification | Open risk | Prior implementation notes identify a possible mismatch between raw WATCH keys and canonical binary key identifiers. Assert conflict abort semantics and deletion/recreation behavior before relying on transactions. |
| Secret handling in current workspace | Limited check only | No obvious GitHub-token or private-key marker was found in the repository text scan. This was not a comprehensive secret scan. `.env.example` contains placeholders, and `.env*` secrets are excluded by `.gitignore`. |
| Docker network exposure | Not verified | The image/container became healthy, but host TCP forwarding was refused in the Docker Desktop environment. Successful client connectivity remains unverified. |

## Safe Handling

- Keep all service ports on loopback/private networks until authentication, TLS and API authorization are complete.
- Never publish `.env` files, local data, generated build outputs, IDE workspace files or credentials.
- Before a GitHub push, inspect `git status` and staged filenames. A source scan is not a substitute for a dedicated secret scanner.

## Final Audit

The required final security audit is not complete. Resolve and retest the open risks above, then run the project’s full security test suite, dependency/static/container scans and deployment configuration review. No guarantee of security is made.
