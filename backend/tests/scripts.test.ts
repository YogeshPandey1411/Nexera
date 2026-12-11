import { describe, expect, it } from "vitest";
// @ts-expect-error plain JS module
import { parseCliJson } from "../scripts/cli-json.mjs";

describe("parseCliJson (reads the Convex CLI output)", () => {
  it("parses clean JSON", () => expect(parseCliJson('{"a":1}\n')).toEqual({ a: 1 }));
  it("parses a JSON string value (report markdown)", () => expect(parseCliJson('"line1\\nline2"')).toBe("line1\nline2"));
  it("ignores log lines around the value", () => {
    expect(parseCliJson('[CONVEX] connected\n{\n  "strategy": "dense"\n}\n[done]')).toEqual({ strategy: "dense" });
  });
  it("returns null when there is nothing to parse", () => {
    expect(parseCliJson("")).toBeNull();
    expect(parseCliJson("no json here")).toBeNull();
  });
});
