import { describe, expect, it } from "vitest";
import { formatCliReply, parseCliArguments } from "../../apps/cli/src/index";

describe("NexusDB CLI", () => {
  it("parses secure connection options and command arguments", () => {
    const options = parseCliArguments(["--host","127.0.0.1","--port","6380","--json","GET","product"]);
    expect(options.host).toBe("127.0.0.1");
    expect(options.port).toBe(6380);
    expect(options.json).toBe(true);
    expect(options.command).toEqual(["GET","product"]);
  });

  it("rejects invalid port and timeout", () => {
    expect(() => parseCliArguments(["--port","70000","PING"])).toThrow("invalid --port");
    expect(() => parseCliArguments(["--timeout","1","PING"])).toThrow("invalid --timeout");
  });

  it("formats binary, null and arrays without leaking objects", () => {
    expect(formatCliReply(Buffer.from("tea"), { json: false, raw: false })).toBe("tea");
    expect(formatCliReply(null, { json: false, raw: false })).toBe("(nil)");
    expect(formatCliReply([Buffer.from("a"), 1], { json: true, raw: false })).toBe('["a",1]');
  });
});
