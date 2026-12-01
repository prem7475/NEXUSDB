import { describe, expect, it } from "vitest";
import { RespParser, serializeResp } from "../../packages/protocol/src/index";

describe("RESP2 parser", () => {
  it("parses partial arrays and pipelined requests", () => {
    const parser = new RespParser();
    expect(parser.push(Buffer.from("*1\r\n$4\r\nPIN"))).toEqual([]);
    const requests = parser.push(Buffer.from("G\r\n*1\r\n$4\r\nPING\r\n"));
    expect(requests).toHaveLength(2);
  });

  it("serializes bulk strings and arrays", () => {
    expect(serializeResp(Buffer.from("hello")).toString("ascii")).toBe("$5\r\nhello\r\n");
    expect(serializeResp([Buffer.from("a"), 1]).toString("ascii")).toBe("*2\r\n$1\r\na\r\n:1\r\n");
  });

  it("parses a complete PING array", () => {
    const parser = new RespParser();
    expect(parser.push(Buffer.from("*1\r\n$4\r\nPING\r\n"))).toEqual([
      [Buffer.from("PING")],
    ]);
  });

  it("rejects oversized arrays and bulk declarations", () => {
    expect(() => new RespParser(16, 2).push(Buffer.from("*3\r\n$1\r\na\r\n"))).toThrow("maximum item count");
    expect(() => new RespParser(16).push(Buffer.from("$17\r\n"))).toThrow("exceeds maximum size");
    expect(() => new RespParser(4).push(Buffer.from("$5\r\nhello\r\n"))).toThrow("request too large");
  });

  it("rejects malformed and nested RESP frames", () => {
    expect(() => new RespParser().push(Buffer.from("$-2\r\n"))).toThrow("invalid bulk length");
    expect(() => new RespParser(1024, 1024, 1).push(Buffer.from("*1\r\n*1\r\n$1\r\na\r\n"))).toThrow("maximum nesting depth");
  });
});
