/**
 * The plugin's own cases (red first): `cases.json` holds the inputs the plugin must refuse, each with the code it must refuse it
 * with, and inputs it must accept. The kit runs them through the plugin's entry in the sandbox and judges the answers outside.
 * A case counts only when the empty program and a program that always throws a generic code do not refuse it the same way.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { type Check, type Conformance, checkPlugin, loadSource } from "../src/index.ts";
import { removeFolders, shortScratch, writePlugin } from "./support/folder.ts";
import { projectFolder } from "./support/kernel.ts";

afterAll(() => removeFolders());

const WAIT = 170_000;

/** A toolpack whose entry refuses the input `bad` with the code `refuse`, and accepts everything else. */
function program(): string {
  return [
    "export async function run(input) {",
    '  if (input.bad) throw Object.assign(new Error("refused"), { code: input.bad });',
    "  return { accepted: input.id ?? null };",
    "}",
    "",
  ].join("\n");
}

function cases(names: string[]): { negative: unknown[]; positive: unknown[] } {
  return {
    // The input is only the refusal code, so a repeated code is a repeated input.
    negative: names.map((code, index) => ({
      case_id: `n-${index + 1}`,
      input: { bad: code },
      refuse: code,
    })),
    positive: [{ case_id: "p-1", input: { id: "ok" } }],
  };
}

const TOOLPACK = {
  kind: "toolpack",
  ring: "ring_2b",
  permissions: [{ permission: "process_exec", scopes: ["entry.mjs"] }],
  prompt_cost_tokens: 200,
  // The schema needs one test. This text test reads organ.json, which every folder has, so it always passes.
  tests: [
    {
      test_id: "text-1",
      description: "Ελέγχει το μανιφέστο",
      command: ["organ-sdk", "text-test", "text-test.json"],
    },
  ],
};

const TEXT_TEST = JSON.stringify({ files: ["organ.json"], must_contain: ["organ_id"] });

const CODES = [
  "ERR_A",
  "ERR_B",
  "ERR_C",
  "ERR_D",
  "ERR_E",
  "ERR_F",
  "ERR_G",
  "ERR_H",
  "ERR_I",
  "ERR_J",
];

async function kit(root: string): Promise<Conformance> {
  const scratch = shortScratch();
  const conformance = await checkPlugin(loadSource(root), { scratch });
  // The kit keeps nothing: its own home, its copies and its candidates are gone when it returns.
  expect(readdirSync(scratch)).toEqual([]);
  return conformance;
}

function check(conformance: Conformance, id: string): Check {
  const found = conformance.checks.find((item) => item.id === id);
  if (found === undefined) throw new Error(`no check ${id}`);
  return found;
}

describe("the plugin's own cases", () => {
  it(
    "ten distinct refusals, each as stated, count ten; a repeated input counts once",
    async () => {
      const root = projectFolder();
      const data = cases([...CODES, "ERR_A"]);
      writePlugin(
        root,
        { "text-test.json": TEXT_TEST, "entry.mjs": program(), "cases.json": JSON.stringify(data) },
        TOOLPACK,
      );
      const conformance = await kit(root);
      expect(conformance.negative_total).toBe(10);
      expect(conformance.negative_refused).toBe(10);
      expect(check(conformance, "negative_battery").ok).toBe(true);
    },
    WAIT,
  );

  it(
    "a case that the empty program also refuses the same way counts for nothing",
    async () => {
      const root = projectFolder();
      writePlugin(
        root,
        {
          "entry.mjs": program(),
          "cases.json": JSON.stringify(cases([...CODES.slice(0, 9), "ERR_PLUGIN"])),
        },
        TOOLPACK,
      );
      const conformance = await kit(root);
      expect(conformance.negative_total).toBe(9);
      expect(check(conformance, "negative_minimum").ok).toBe(false);
    },
    WAIT,
  );

  it(
    "a case that a program always throwing ERR_PROBE refuses the same way counts for nothing",
    async () => {
      const root = projectFolder();
      writePlugin(
        root,
        {
          "entry.mjs": program(),
          "cases.json": JSON.stringify(cases([...CODES.slice(0, 9), "ERR_PROBE"])),
        },
        TOOLPACK,
      );
      const conformance = await kit(root);
      expect(conformance.negative_total).toBe(9);
    },
    WAIT,
  );

  it(
    "fewer than ten counted cases fail the minimum",
    async () => {
      const root = projectFolder();
      writePlugin(
        root,
        { "entry.mjs": program(), "cases.json": JSON.stringify(cases(CODES.slice(0, 4))) },
        TOOLPACK,
      );
      const conformance = await kit(root);
      expect(check(conformance, "negative_minimum").code).toBe("ERR_TOO_FEW_NEGATIVE");
    },
    WAIT,
  );

  it(
    "a case the plugin does not refuse as stated fails the battery and names the case",
    async () => {
      const root = projectFolder();
      const data = cases(CODES);
      data.negative.push({ case_id: "n-wrong", input: { id: 99 }, refuse: "ERR_Z" });
      writePlugin(
        root,
        { "text-test.json": TEXT_TEST, "entry.mjs": program(), "cases.json": JSON.stringify(data) },
        TOOLPACK,
      );
      const conformance = await kit(root);
      expect(check(conformance, "negative_battery").detail).toContain("n-wrong");
    },
    WAIT,
  );

  it(
    "a plugin that refuses everything fails the accepted-input check",
    async () => {
      const root = projectFolder();
      const refuseAll =
        'export async function run() { throw Object.assign(new Error("no"), { code: "ERR_NO" }); }\n';
      writePlugin(
        root,
        { "entry.mjs": refuseAll, "cases.json": JSON.stringify(cases(CODES)) },
        TOOLPACK,
      );
      const conformance = await kit(root);
      expect(check(conformance, "positive_accepted").ok).toBe(false);
    },
    WAIT,
  );

  it(
    "a plugin with an accepted input passes the accepted-input check",
    async () => {
      const root = projectFolder();
      writePlugin(
        root,
        { "entry.mjs": program(), "cases.json": JSON.stringify(cases(CODES)) },
        TOOLPACK,
      );
      const conformance = await kit(root);
      expect(check(conformance, "positive_accepted").ok).toBe(true);
      expect(readFileSync(join(root, "cases.json"), "utf8")).toContain("n-1");
    },
    WAIT,
  );
});
