import { describe, expect, it } from "vitest";
import { admit } from "../src/schema/admit.ts";
import { toolOf } from "./support/world.ts";

describe("the definition of a tool before it is used", () => {
  it("refuses a wrong name, a missing source, an empty description and the name of a direct tool", () => {
    const code = (extra: object) => {
      try {
        admit(toolOf("ok", extra));
        return "admitted";
      } catch (error) {
        return (error as { code: string; message: string }).message;
      }
    };
    expect(code({})).toBe("admitted");
    expect(code({ name: "δοκιμή" })).toContain("no provider takes");
    expect(code({ name: "a".repeat(65) })).toContain("no provider takes");
    expect(code({ source: "" })).toContain("who made it");
    expect(code({ description: "  " })).toContain("no description");
    expect(code({ description: "x".repeat(9_000) })).toContain("too long");
    expect(code({ name: "read" })).toContain("name of a direct tool");
    expect(code({ limits: { timeoutMs: 0 } })).toContain("no usable limit timeoutMs");
  });
});
