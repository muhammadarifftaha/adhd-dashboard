import { Writable } from "node:stream";

import pino from "pino";
import { describe, expect, it } from "vitest";

import { logger, logSerializers } from "@/lib/logger";

// A pino logger writing JSON lines into memory, so we can inspect what is logged.
function capture(options: pino.LoggerOptions = {}) {
  const lines: Record<string, unknown>[] = [];
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      lines.push(JSON.parse(chunk.toString()));
      callback();
    },
  });
  return { log: pino(options, stream), lines };
}

describe("logger error serialization", () => {
  it("(the bug) pino logs an Error under a non-`err` key as an empty object", () => {
    const { log, lines } = capture();
    log.error({ error: new Error("smtp down") }, "Failed");
    expect(lines[0].error).toEqual({});
  });

  it("keeps the message, type and stack for an Error logged as `error`", () => {
    const { log, lines } = capture({ serializers: logSerializers });
    log.error({ error: new Error("API key is invalid") }, "Failed to deliver reminder");

    expect(lines[0].error).toMatchObject({ type: "Error", message: "API key is invalid" });
    expect((lines[0].error as { stack?: string }).stack).toContain("API key is invalid");
  });

  it("still serializes an Error logged as `err`", () => {
    const { log, lines } = capture({ serializers: logSerializers });
    log.error({ err: new TypeError("bad input") }, "Failed");
    expect(lines[0].err).toMatchObject({ type: "TypeError", message: "bad input" });
  });

  it("passes non-Error values through unchanged", () => {
    const { log, lines } = capture({ serializers: logSerializers });
    log.error({ error: "plain text reason" }, "Failed");
    log.error({ error: { code: 42 } }, "Failed");
    expect(lines[0].error).toBe("plain text reason");
    expect(lines[1].error).toEqual({ code: 42 });
  });

  it("is actually wired into the app logger", () => {
    const serializers = (logger as unknown as Record<symbol, Record<string, unknown>>)[
      pino.symbols.serializersSym
    ];
    expect(Object.keys(serializers)).toEqual(expect.arrayContaining(["err", "error"]));
  });
});
