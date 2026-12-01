import { describe, expect, it } from "vitest";
import { parseServerConfig } from "../../apps/server/src/index";

describe("server configuration", () => {
  it("accepts safe local defaults", () => {
    expect(parseServerConfig({}).host).toBe("127.0.0.1");
  });

  it("rejects invalid ports and limits", () => {
    expect(() => parseServerConfig({ NEXUSDB_PORT: "70000" })).toThrow("Invalid server configuration");
    expect(() => parseServerConfig({ NEXUSDB_MAX_REQUEST_BYTES: "1" })).toThrow("Invalid server configuration");
  });

  it("requires a strong token in secure mode", () => {
    expect(() => parseServerConfig({ NEXUSDB_REQUIRE_AUTH: "true", NEXUSDB_AUTH_TOKEN: "short" })).toThrow("at least 16 characters");
  });

  it("rejects absolute and traversal data paths", () => {
    expect(() => parseServerConfig({ NEXUSDB_DATA_DIR: "../private" })).toThrow("Invalid server configuration");
    expect(() => parseServerConfig({ NEXUSDB_DATA_DIR: "/tmp/nexusdb" })).toThrow("Invalid server configuration");
  });

  it("allows approved container data directories", () => {
    expect(parseServerConfig({ NEXUSDB_DATA_DIR: "/app/data" }).dataDirectory).toBe("/app/data");
  });

  it("accepts a sufficiently strong secure token", () => {
    const config = parseServerConfig({ NEXUSDB_REQUIRE_AUTH: "true", NEXUSDB_AUTH_TOKEN: "0123456789abcdef" });
    expect(config.authRequired).toBe(true);
  });

  it("validates engine memory limit settings", () => {
    expect(() => parseServerConfig({ NEXUSDB_MAX_KEY_BYTES: "8" })).toThrow("Invalid server configuration");
    expect(() => parseServerConfig({ NEXUSDB_MAX_VALUE_BYTES: "20000000" })).toThrow("Invalid server configuration");
  });
});
