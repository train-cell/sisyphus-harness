/** The conformance kit on a real kernel of its own: a good skill with a hook passes every check, and the kit names what fails. */

import { readdirSync } from "node:fs";
import { afterAll, describe, expect, it } from "vitest";
import { type Check, type Conformance, checkPlugin, loadSource, receiptOf } from "../src/index.ts";
import { goodSkill } from "./support/fixtures.ts";
import { removeFolders, shortScratch, writePlugin } from "./support/folder.ts";
import { projectFolder } from "./support/kernel.ts";

afterAll(() => removeFolders());

const WAIT = 170_000;

async function kit(root: string): Promise<Conformance> {
  const scratch = shortScratch();
  const conformance = await checkPlugin(loadSource(root), { scratch });
  // The kit keeps nothing: its kernel home and its copies are gone when it returns.
  expect(readdirSync(scratch)).toEqual([]);
  return conformance;
}

function failing(conformance: Conformance): string {
  return conformance.checks
    .filter((item: Check) => !item.ok)
    .map((item: Check) => `${item.id}|${item.code}|${item.detail}`)
    .join("\n");
}

describe("conformance kit on its own kernel", () => {
  it(
    "a good skill with a hook passes every check and makes a receipt the contract accepts",
    async () => {
      const root = goodSkill(projectFolder());
      const conformance = await kit(root);
      expect(failing(conformance)).toBe("");
      expect(conformance.passed).toBe(true);
      expect(conformance.negative_total).toBe(10);
      expect(conformance.negative_refused).toBe(10);
      expect(conformance.negative_duplicates).toBe(1);
      expect(conformance.positive_accepted).toBe(1);
      expect(conformance.prompt_tokens).toBeGreaterThan(0);
      expect(receiptOf(conformance).passed).toBe(true);
    },
    WAIT,
  );

  it(
    "a text-only skill has no program to run its cases, so it cannot pass",
    async () => {
      const root = projectFolder();
      writePlugin(
        root,
        { "SKILL.md": "# Οδηγία\n\nΓράφε σύντομα.\n" },
        { prompt_cost_tokens: 300 },
      );
      const conformance = await kit(root);
      expect(conformance.passed).toBe(false);
      expect(conformance.checks.find((item) => item.id === "negative_minimum")?.code).toBe(
        "ERR_TOO_FEW_NEGATIVE",
      );
    },
    WAIT,
  );

  it(
    "a prompt that costs more than it declares fails the prompt check, with the measured count",
    async () => {
      const root = projectFolder();
      writePlugin(
        root,
        { "SKILL.md": "# Οδηγία\n\nΓράφε σύντομα και καθαρά.\n" },
        { prompt_cost_tokens: 1 },
      );
      const conformance = await kit(root);
      const cost = conformance.checks.find((item) => item.id === "prompt_cost");
      expect(cost?.ok).toBe(false);
      expect(cost?.code).toBe("ERR_PROMPT_BUDGET");
    },
    WAIT,
  );

  it("a plugin with a secret is refused at load, so no check runs on it", () => {
    const root = projectFolder();
    writePlugin(root, { "SKILL.md": `api_key = "${"k".repeat(24)}"\n` });
    try {
      loadSource(root);
      throw new Error("the plugin loaded");
    } catch (error) {
      expect((error as { code?: string }).code).toBe("ERR_SECRET");
    }
  });
});
