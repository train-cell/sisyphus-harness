/** The conformance kit on a real kernel of its own: a good skill with a hook passes every check, and the kit names what fails. */

import { afterAll, describe, expect, it } from "vitest";
import { loadSource } from "../src/index.ts";
import { casesOf, goodSkill, programOf, RULES } from "./support/fixtures.ts";
import { removeFolders, writePlugin } from "./support/folder.ts";
import { projectFolder } from "./support/kernel.ts";
import { check, failing, kit, KIT_WAIT as WAIT } from "./support/kit.ts";

afterAll(() => removeFolders());

describe("conformance kit on its own kernel", () => {
  it(
    "a good skill with a hook passes every check",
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
    },
    WAIT,
  );

  it(
    "a plugin with Greek names and Greek answers passes every check",
    async () => {
      const root = goodSkill(
        projectFolder(),
        {},
        {
          "entry.mjs": `import { μήκος } from "./βοήθεια/μήκος.mjs";
const RULES = ${JSON.stringify(RULES)};
export async function run({ text }) {
  const rule = RULES.find(([, sign]) => text.includes(sign));
  if (rule) throw Object.assign(new Error("δεν γίνεται"), { code: rule[0] });
  return { "γράμματα": μήκος(text), "λόγος": "Ωραίος!" };
}
`,
          "βοήθεια/μήκος.mjs": "export const μήκος = (λόγια) => [...λόγια].length;\n",
          "βοήθεια/Οδηγίες.md": "# Οδηγίες\n\nΔιάβασέ με.\n",
          "cases.json": JSON.stringify({
            ...casesOf(),
            positive: [
              {
                case_id: "καλή-1",
                input: { text: "Γεια σου" },
                answer: { λόγος: "Ωραίος!", γράμματα: 8 },
              },
            ],
          }),
        },
      );
      expect(failing(await kit(root))).toBe("");
    },
    WAIT,
  );

  it(
    "the folder is only read: programs run in copies, also those of a plugin that may write",
    async () => {
      const root = goodSkill(
        projectFolder(),
        {
          permissions: [
            { permission: "process_exec", scopes: ["entry.mjs"] },
            { permission: "fs_write", scopes: ["."] },
          ],
        },
        {
          "entry.mjs": `import { writeFileSync } from "node:fs";\n${programOf().replace(
            "  const rule",
            '  writeFileSync("SEEN.txt", text);\n  const rule',
          )}`,
        },
      );
      const before = loadSource(root).pin;
      expect(failing(await kit(root))).toBe("");
      expect(loadSource(root).pin).toBe(before);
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
      expect(check(conformance, "negative_minimum").code).toBe("ERR_TOO_FEW_NEGATIVE");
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
      expect(check(conformance, "prompt_cost").code).toBe("ERR_PROMPT_BUDGET");
      expect(conformance.prompt_tokens).toBeGreaterThan(1);
      expect(check(conformance, "prompt_cost").detail).toContain(`${conformance.prompt_tokens}`);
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
