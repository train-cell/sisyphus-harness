/**
 * The eight templates. Each one passes every check of the kit on its own kernel, with 11 counted refusals and 2 accepted inputs, and
 * its declared prompt cost is the one that the kernel measured.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { checkPlugin, loadSource } from "../src/index.ts";
import { removeFolders, shortScratch } from "./support/folder.ts";

const TEMPLATES = fileURLToPath(new URL("../../../templates/organs/", import.meta.url));
const DIRS = [
  "skill_hook_template",
  "tokenizer_template",
  "toolpack_template",
  "automation_template",
  "gateway_template",
  "backend_template",
  "surface_template",
  "memory_context_template",
];
const WAIT = 170_000;

afterAll(() => removeFolders());

describe("templates", () => {
  it.each(DIRS)(
    "%s passes every check of the kit",
    async (dir) => {
      const folder = join(TEMPLATES, dir);
      const conformance = await checkPlugin(loadSource(folder), { scratch: shortScratch() });
      const failed = conformance.checks
        .filter((item) => !item.ok)
        .map((item) => `${item.id}|${item.code}|${item.detail}`)
        .join("\n");
      expect(failed).toBe("");
      expect(conformance.passed).toBe(true);
      expect(conformance.negative_total).toBe(11);
      expect(conformance.negative_refused).toBe(11);
      expect(conformance.positive_accepted).toBe(2);
      const declared = (
        JSON.parse(readFileSync(join(folder, "organ.json"), "utf8")) as {
          prompt_cost_tokens: number;
        }
      ).prompt_cost_tokens;
      expect(`measured ${conformance.prompt_tokens}, declared ${declared}`).toBe(
        `measured ${conformance.prompt_tokens}, declared ${conformance.prompt_tokens}`,
      );
    },
    WAIT,
  );
});
