import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { canonicalJson, canonicalSha256 } from "../src/canonical.ts";

describe("canonical JSON", () => {
  it.each([
    [1, "1"],
    [-0, "0"],
    [0.1, "0.1"],
    [1e21, "1e+21"],
    [1e20, "100000000000000000000"],
    [1.5e-7, "1.5e-7"],
    [0.000001, "0.000001"],
    [123.456, "123.456"],
  ] as const)("writes %s as %s", (value, text) => {
    expect(canonicalJson(value)).toBe(text);
  });

  it("sorts keys by code point and escapes like JSON.stringify", () => {
    expect(canonicalJson({ b: [1, "x\u0001"], a: null })).toBe('{"a":null,"b":[1,"x\\u0001"]}');
    expect(canonicalJson({ "😀": 1, "\uffff": 2 })).toBe('{"\uffff":2,"😀":1}');
  });

  it("takes the digest over the canonical bytes", () => {
    const value = { k: [1, 2.5, "ελ"] };
    const expected = createHash("sha256").update(canonicalJson(value), "utf8").digest("hex");
    expect(canonicalSha256(value)).toBe(expected);
  });
});
