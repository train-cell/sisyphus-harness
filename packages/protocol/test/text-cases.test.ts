/**
 * The shared text cases of schemas/text-cases.json: the canonical text or the error code of one JSON text.
 * The Rust and Python tests read the same file.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { ContractError, canonicalJson, parseStrict } from "../src/index.ts";

interface TextCase {
  why: string;
  text: string;
  canonical?: string;
  code?: string;
}

const FILE = resolve(dirname(fileURLToPath(import.meta.url)), "../../../schemas/text-cases.json");

function outcome(text: string): string {
  try {
    return canonicalJson(parseStrict(text));
  } catch (error) {
    if (error instanceof ContractError) return error.code;
    throw error;
  }
}

it("every text case has its canonical text or code", () => {
  const cases = JSON.parse(readFileSync(FILE, "utf8")) as TextCase[];
  expect(cases.length).toBeGreaterThanOrEqual(50);
  const failures = cases
    .filter((one) => outcome(one.text) !== (one.canonical ?? one.code))
    .map((one) => `${one.why}: ${one.text.slice(0, 60)} gave ${outcome(one.text).slice(0, 60)}`);
  expect(failures).toEqual([]);
});
