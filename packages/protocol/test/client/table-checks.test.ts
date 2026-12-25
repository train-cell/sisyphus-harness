import { describe, expect, it } from "vitest";
import { anyJson, num, oneOf } from "../../src/client/checks.ts";
import { ARENA_OUTCOMES, ARENA_PURPOSES } from "../../src/client/table/records.ts";
import { ContractError } from "../../src/errors.ts";

function refusedWith(check: () => unknown): string {
  try {
    check();
  } catch (error) {
    if (error instanceof ContractError) return error.code;
    throw error;
  }
  return "accepted";
}

describe("the checks of the method table", () => {
  it("accepts any JSON value and refuses what JSON cannot carry", () => {
    const accepts = [null, true, 0, -1.5, "ζ", [1, "a", null], { a: { b: [false] } }];
    for (const value of accepts) expect(anyJson(value, "")).toEqual(value);
    expect(refusedWith(() => anyJson(undefined, ""))).toBe("ERR_SCHEMA_REQUIRED");
    expect(refusedWith(() => anyJson(Number.NaN, ""))).toBe("ERR_SCHEMA_TYPE");
    expect(refusedWith(() => anyJson(Number.POSITIVE_INFINITY, ""))).toBe("ERR_SCHEMA_TYPE");
    expect(refusedWith(() => anyJson(new Date(0), ""))).toBe("ERR_SCHEMA_TYPE");
    expect(refusedWith(() => anyJson({ a: undefined }, ""))).toBe("ERR_SCHEMA_TYPE");
    expect(refusedWith(() => anyJson(() => 1, ""))).toBe("ERR_SCHEMA_TYPE");
  });

  it("refuses a nesting deeper than the limit, so a caller cannot exhaust the stack", () => {
    let deep: unknown = 1;
    for (let depth = 0; depth < 100; depth += 1) deep = [deep];
    expect(refusedWith(() => anyJson(deep, ""))).toBe("ERR_SCHEMA_RANGE");
  });

  it("refuses a number that is not finite, and a value outside an enumeration", () => {
    expect(num(2.5, "")).toBe(2.5);
    expect(refusedWith(() => num(Number.NaN, ""))).toBe("ERR_SCHEMA_TYPE");
    const outcome = oneOf<(typeof ARENA_OUTCOMES)[number]>(...ARENA_OUTCOMES);
    expect(outcome("solved", "")).toBe("solved");
    expect(refusedWith(() => outcome("passed", ""))).toBe("ERR_SCHEMA_ENUM");
    expect(ARENA_PURPOSES).toContain("baseline");
  });
});
