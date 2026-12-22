import { describe, expect, it } from "vitest";
import { ContractError, type ErrorCode } from "../src/errors.ts";
import { MAX_DEPTH, parseStrict } from "../src/reader.ts";

const MAX = 1 << 20;

function codeOf(text: string): ErrorCode | undefined {
  try {
    parseStrict(text, MAX);
    return undefined;
  } catch (error) {
    if (error instanceof ContractError) return error.code;
    throw error;
  }
}

describe("strict reader", () => {
  it.each([
    ['{"a":1,"a":2}', "ERR_JSON_DUPLICATE_KEY"],
    ['{"a":NaN}', "ERR_JSON_NUMBER"],
    ["-Infinity", "ERR_JSON_NUMBER"],
    ["1e400", "ERR_JSON_NUMBER"],
    ["[1,]", "ERR_JSON_SYNTAX"],
    ["01", "ERR_JSON_SYNTAX"],
    ['"\\ud800"', "ERR_JSON_UNICODE"],
    ['"\\udc00"', "ERR_JSON_UNICODE"],
    ['"a\nb"', "ERR_JSON_SYNTAX"],
    ['{"a": 0.02, "b": 1.}', "ERR_JSON_SYNTAX"],
    ["1e999.5", "ERR_JSON_NUMBER"],
  ] as const)("refuses %s", (text, code) => {
    expect(codeOf(text)).toBe(code);
  });

  it("reports a cut number as syntax, also when its digits overflow a double", () => {
    const digits = "9".repeat(400);
    expect(codeOf(digits)).toBe("ERR_JSON_NUMBER");
    for (const end of [".", "e", "E+", ".5e-", ".e5"]) {
      expect(codeOf(`[${digits}${end}]`)).toBe("ERR_JSON_SYNTAX");
    }
  });

  // Kept out of the table: its text would become the test title, and a lone surrogate
  // cannot be written to the UTF-8 result file.
  it("refuses a raw lone surrogate", () => {
    expect(codeOf(`"${String.fromCharCode(0xd800)}"`)).toBe("ERR_JSON_UNICODE");
  });

  it("allows sixty-four levels and refuses sixty-five", () => {
    expect(codeOf("[".repeat(MAX_DEPTH) + "]".repeat(MAX_DEPTH))).toBeUndefined();
    expect(codeOf("[".repeat(MAX_DEPTH + 1) + "]".repeat(MAX_DEPTH + 1))).toBe("ERR_JSON_DEPTH");
  });

  it("checks the size before reading", () => {
    expect(() => parseStrict("[1,2,3]", 3)).toThrow(
      expect.objectContaining({ code: "ERR_JSON_SIZE" }),
    );
  });

  it("keeps a key named __proto__ as an ordinary key", () => {
    const value = parseStrict('{"__proto__": 1}', MAX) as Record<string, unknown>;
    expect(Object.hasOwn(value, "__proto__")).toBe(true);
    expect(Object.getPrototypeOf(value)).toBe(Object.prototype);
  });

  it("reads Greek, emoji and surrogate pairs", () => {
    expect(parseStrict('"ελληνικά 🙂 \\ud83d\\ude00"', MAX)).toBe("ελληνικά 🙂 😀");
  });
});
