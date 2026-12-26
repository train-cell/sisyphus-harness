/** Plugin folders for the tests of the kit: programs that look at a text, and the cases that say what they must refuse. */
import { mkdirSync } from "node:fs";
import { writePlugin } from "./folder.ts";

/** Ten codes, each for a text that has another sign in it. The input never names the code: a program has to look at the text. */
export const RULES: readonly (readonly [code: string, sign: string])[] = [
  ["ERR_NAME", "@"],
  ["ERR_LONG", "~"],
  ["ERR_EMPTY", "_"],
  ["ERR_SHAPE", "{"],
  ["ERR_LANG", "ß"],
  ["ERR_TONE", "!"],
  ["ERR_LINK", ":"],
  ["ERR_TAG", "<"],
  ["ERR_SIZE", "+"],
  ["ERR_SPAM", "$"],
];
export type Rules = typeof RULES;

/** The program of a plugin, which refuses a text by these rules and answers any other with its number of letters. */
export function programOf(rules: Rules = RULES): string {
  return [
    `const RULES = ${JSON.stringify(rules)};`,
    "export async function run({ text }) {",
    "  const rule = RULES.find(([, sign]) => text.includes(sign));",
    '  if (rule !== undefined) throw Object.assign(new Error("refused"), { code: rule[0] });',
    "  return { letters: [...text].length };",
    "}",
    "",
  ].join("\n");
}

export interface CaseList {
  readonly negative: { case_id: string; input: unknown; refuse: string }[];
  readonly positive: { case_id: string; input: unknown; answer?: unknown }[];
}

/** One refusal for each rule, and one text that is accepted. */
export function casesOf(rules: Rules = RULES): CaseList {
  return {
    negative: rules.map(([refuse, sign], index) => ({
      case_id: `n-${index + 1}`,
      input: { text: `Γεια ${sign}` },
      refuse,
    })),
    positive: [{ case_id: "p-1", input: { text: "Γεια σου" }, answer: { letters: 8 } }],
  };
}

/** A skill with a program, its cases, and a text test that reads the skill. The folder passes every check. */
export function goodSkill(
  root: string,
  overrides: Record<string, unknown> = {},
  files: Record<string, string> = {},
): string {
  mkdirSync(root, { recursive: true });
  const cases = casesOf();
  const [first] = cases.negative;
  return writePlugin(
    root,
    {
      "SKILL.md": "# Οδηγία\n\nΓράφε σύντομα και καθαρά.\n",
      "text-test.json": JSON.stringify({
        files: ["SKILL.md"],
        must_contain: ["Οδηγία"],
        must_not_contain: ["ΠΡΟΣΩΡΙΝΟ"],
      }),
      "entry.mjs": programOf(),
      "cases.json": JSON.stringify({
        ...cases,
        // The same input under another name is no other case.
        negative: [...cases.negative, { ...first, case_id: "n-repeat" }],
      }),
      ...files,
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
