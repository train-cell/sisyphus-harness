/**
 * Every example in the schemas folder, checked by the TypeScript validator and by the generated zod
 * schemas (ADR 0001). A good example validates and survives decode and encode unchanged.
 * A bad example is refused with the exact code and JSON pointer it names. The folder comes from
 * HARNESS_CONTRACTS_ROOT, or from schemas/ in the repository.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { canonicalJson } from "../src/canonical.ts";
import { type ContractTypes, contractSchemas } from "../src/contracts.generated.ts";
import { decode } from "../src/decode.ts";
import { ContractError } from "../src/errors.ts";
import { parseStrict } from "../src/reader.ts";
import { validate } from "../src/validate.ts";
import { exampleFiles } from "./support.ts";

/** The value of an example: its `value`, or the text read with the strict reader and the caller's limit. */
function exampleValue(data: Record<string, unknown>): unknown {
  if (typeof data.text === "string") {
    return typeof data.max_bytes === "number"
      ? parseStrict(data.text, data.max_bytes)
      : parseStrict(data.text);
  }
  return data.value;
}

describe("examples", () => {
  it("are present", () => {
    expect(exampleFiles().length).toBeGreaterThan(0);
  });

  it("have the expected outcome in the validator", () => {
    const failures: string[] = [];
    for (const file of exampleFiles()) {
      const data = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
      const kind = file.split("/").at(-2);
      const name = String(data.type);
      let outcome: { code: string; path: string } | undefined;
      try {
        const refused = validate(name, exampleValue(data));
        if (refused !== null) outcome = { code: refused.code, path: refused.path };
      } catch (error) {
        if (!(error instanceof ContractError)) throw error;
        outcome = { code: error.code, path: error.path };
      }
      if (kind === "good") {
        if (outcome !== undefined) failures.push(`${file}: refused ${JSON.stringify(outcome)}`);
      } else {
        const expect_ = data.expect as { code: string; path: string };
        const wanted = { code: expect_.code, path: expect_.path };
        if (JSON.stringify(outcome) !== JSON.stringify(wanted)) {
          failures.push(
            `${file}: got ${JSON.stringify(outcome)}, expected ${JSON.stringify(wanted)}`,
          );
        }
      }
    }
    expect(failures).toEqual([]);
  });

  it("good values decode to zod types and round trip unchanged", () => {
    const failures: string[] = [];
    for (const file of exampleFiles()) {
      const data = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
      if (file.split("/").at(-2) !== "good") continue;
      const name = String(data.type) as keyof ContractTypes;
      const value = exampleValue(data);
      try {
        const typed = decode(name, value);
        if (canonicalJson(typed) !== canonicalJson(value))
          failures.push(`${file}: round trip changed the value`);
      } catch (error) {
        failures.push(`${file}: ${String(error)}`);
      }
    }
    expect(failures).toEqual([]);
  });

  it("zod rejects every bad value that the validator refuses for a schema reason", () => {
    const failures: string[] = [];
    for (const file of exampleFiles()) {
      const data = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
      if (file.split("/").at(-2) !== "bad") continue;
      const expect_ = data.expect as { code: string };
      if (expect_.code === "ERR_SCHEMA_DEPTH" || !expect_.code.startsWith("ERR_SCHEMA_")) continue;
      const name = String(data.type) as keyof ContractTypes;
      const schema = contractSchemas[name];
      if (schema === undefined) continue;
      if (schema.safeParse(exampleValue(data)).success)
        failures.push(`${file}: zod accepted a bad value`);
    }
    expect(failures).toEqual([]);
  });
});
