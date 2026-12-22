/** The four functions of the decision record, called as it writes them (ADR 0001, "Interfaces"). */
import { describe, expect, it } from "vitest";
import { ContractError, canonicalJson, decode, parseStrict, validate } from "../src/index.ts";

const NOTICE = { jsonrpc: "2.0", method: "run.event", params: {} };
const DIGEST = "0".repeat(64);

/** What a caller sees: the code and path of a refusal, or null. */
function refusal(name: string, value: unknown): { code: string; path: string } | null {
  const error = validate(name, value);
  return error === null ? null : { code: error.code, path: error.path };
}

function codeOf(call: () => unknown): string {
  try {
    call();
  } catch (error) {
    if (error instanceof ContractError) return error.code;
    throw error;
  }
  return "no error";
}

class Note {
  text = "x";
}

describe("interface of the decision record", () => {
  it("reads, checks, decodes and writes", () => {
    const value = parseStrict(
      `{"path":"σημειώσεις/a b.md","sha256":"${DIGEST}","bytes":12.0,"executable":false}`,
    );
    expect(validate("ArtifactFile", value)).toBeNull();
    const file = decode("ArtifactFile", value);
    expect(file.bytes).toBe(12);
    expect(canonicalJson(file)).toBe(canonicalJson(value));
  });

  it("returns the first error and does not throw it", () => {
    const error = validate("ArtifactFile", {});
    expect(error).toBeInstanceOf(ContractError);
    expect(refusal("ArtifactFile", {})).toEqual({ code: "ERR_SCHEMA_REQUIRED", path: "" });
    expect(refusal("NoSuchType", {})).toEqual({ code: "ERR_UNKNOWN_TYPE", path: "" });
    expect(codeOf(() => decode("ArtifactFile", {}))).toBe("ERR_SCHEMA_REQUIRED");
  });

  it("reads a prompt of a million Greek letters without a size argument", () => {
    const text = JSON.stringify("ω".repeat(1_000_000));
    expect(parseStrict(text)).toHaveLength(1_000_000);
    expect(codeOf(() => parseStrict(" ".repeat((4 << 20) + 1)))).toBe("ERR_JSON_SIZE");
  });
});

describe("a value that JSON cannot hold", () => {
  it.each([
    ["NaN", Number.NaN],
    ["Infinity", Number.POSITIVE_INFINITY],
    ["undefined", undefined],
    ["a function", () => 1],
    ["a big integer", 1n],
    ["a date", new Date(0)],
    ["a map", new Map([["a", 1]])],
    ["bytes", new Uint8Array(2)],
    ["a class instance", new Note()],
  ])("is refused by the validator: %s", (_name, value) => {
    const wrong = { code: "ERR_SCHEMA_TYPE", path: "/params/x/0" };
    expect(refusal("RpcNotification", { ...NOTICE, params: { x: [value] } })).toEqual(wrong);
    expect(refusal("BudgetCaps", { max_cost_usd: value })).toEqual({
      code: "ERR_SCHEMA_TYPE",
      path: "/max_cost_usd",
    });
    expect(() => canonicalJson([value])).toThrow(ContractError);
  });

  it("is refused as a hole in a list", () => {
    const holes: unknown[] = [];
    holes[1] = "a";
    expect(refusal("RpcNotification", { ...NOTICE, params: { x: holes } })).toEqual({
      code: "ERR_SCHEMA_TYPE",
      path: "/params/x/0",
    });
    expect(() => canonicalJson(holes)).toThrow(ContractError);
  });

  // The names of these cases may not hold the surrogate: the result file is UTF-8.
  it("is refused as text with half a surrogate pair, in a value and in a key", () => {
    const half = `α${String.fromCharCode(0xd83d)}`;
    expect(refusal("Scope", half)).toEqual({ code: "ERR_JSON_UNICODE", path: "" });
    const free = { ...NOTICE, params: { x: { [half]: 1 } } };
    expect(refusal("RpcNotification", free)).toEqual({
      code: "ERR_JSON_UNICODE",
      path: "/params/x",
    });
    expect(codeOf(() => canonicalJson(half))).toBe("ERR_JSON_UNICODE");
    expect(codeOf(() => canonicalJson({ [half]: 1 }))).toBe("ERR_JSON_UNICODE");
  });
});
