/** Plugin folders for the kit's tests: a skill with a lifecycle hook, which is the program that the cases run through. */
import { mkdirSync } from "node:fs";
import { writePlugin } from "./folder.ts";

/** The entry of the hook, which the kit always runs as entry.mjs: it refuses the inputs with the code that they name, and accepts the rest. */
export const HOOK = [
  "export async function run(input) {",
  '  if (input.bad) throw Object.assign(new Error("refused"), { code: input.bad });',
  "  return { accepted: input.id ?? null };",
  "}",
  "",
].join("\n");

/** Ten distinct refusals, one repeated input, and one accepted input. */
export const CODES = [
  "ERR_NAME",
  "ERR_LONG",
  "ERR_EMPTY",
  "ERR_SHAPE",
  "ERR_LANG",
  "ERR_TONE",
  "ERR_LINK",
  "ERR_TAG",
  "ERR_SIZE",
  "ERR_SPAM",
];

export function casesOf(codes: readonly string[] = CODES): string {
  return JSON.stringify({
    negative: [
      ...codes.map((code, index) => ({
        case_id: `n-${index + 1}`,
        input: { bad: code },
        refuse: code,
      })),
      { case_id: "n-repeat", input: { bad: codes[0] }, refuse: codes[0] },
    ],
    positive: [{ case_id: "p-1", input: { id: "ok" } }],
  });
}

/** A skill with a hook, its cases, and a text test that reads the skill. The folder passes every check. */
export function goodSkill(root: string, overrides: Record<string, unknown> = {}): string {
  mkdirSync(root, { recursive: true });
  return writePlugin(
    root,
    {
      "SKILL.md": "# Οδηγία\n\nΓράφε σύντομα και καθαρά.\n",
      "text-test.json": JSON.stringify({
        files: ["SKILL.md"],
        must_contain: ["Οδηγία"],
        must_not_contain: ["ΠΡΟΣΩΡΙΝΟ"],
      }),
      "entry.mjs": HOOK,
      "cases.json": casesOf(),
    },
    {
      organ_id: "good-skill",
      kind: "skill_hook",
      ring: "ring_2b",
      // The kit counts every text file of the folder, so the declared cost covers them all.
      prompt_cost_tokens: 1000,
      permissions: [{ permission: "process_exec", scopes: ["entry.mjs"] }],
      tests: [
        {
          test_id: "text-1",
          description: "Ελέγχει ότι η οδηγία έχει τα σωστά λόγια",
          command: ["organ-sdk", "text-test", "text-test.json"],
        },
      ],
      ...overrides,
    },
  );
}
