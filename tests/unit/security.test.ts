import { describe, expect, it } from "vitest";
import { EngineAclPolicy } from "../../packages/security/src/index";

describe("engine ACL policy", () => {
  it("allows operator access only within configured DB and key scope", () => {
    const acl = new EngineAclPolicy({
      role: "operator",
      databases: new Set([0]),
      keyPrefixes: [Buffer.from("app:")],
      channels: [Buffer.from("events:")],
      deniedCommands: new Set(["FLUSHALL"]),
    });
    expect(acl.authorize("SET", [Buffer.from("app:key"), Buffer.from("v")], 0).allowed).toBe(true);
    expect(acl.authorize("SET", [Buffer.from("other:key"), Buffer.from("v")], 0).allowed).toBe(false);
    expect(acl.authorize("FLUSHALL", [], 0).allowed).toBe(false);
  });

  it("denies writes to read-only roles", () => {
    const acl = new EngineAclPolicy({
      role: "readonly",
      databases: new Set([0]),
      keyPrefixes: [],
      channels: [],
      deniedCommands: new Set(),
    });
    expect(acl.authorize("GET", [Buffer.from("key")], 0).allowed).toBe(true);
    expect(acl.authorize("SET", [Buffer.from("key"), Buffer.from("v")], 0).allowed).toBe(false);
  });

  it("enforces channel scope for pub/sub", () => {
    const acl = new EngineAclPolicy({
      role: "readwrite",
      databases: new Set([0]),
      keyPrefixes: [],
      channels: [Buffer.from("events:")],
      deniedCommands: new Set(),
    });
    expect(acl.authorize("PUBLISH", [Buffer.from("events:user"), Buffer.from("x")], 0).allowed).toBe(true);
    expect(acl.authorize("PUBLISH", [Buffer.from("private:user"), Buffer.from("x")], 0).allowed).toBe(false);
  });
});
