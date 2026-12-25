/**
 * The plugin's own cases: `cases.json` holds the inputs the plugin must refuse, each with the code it must refuse it with, and inputs it
 * must accept. The kit runs them through the plugin's entry in the sandbox and judges the answers outside. Here are honest plugins, and
 * plugins that try to be counted without doing anything.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { loadCases, readFolder } from "../src/index.ts";
import { type CaseList, casesOf, goodSkill, programOf, RULES } from "./support/fixtures.ts";
import { newFolder, removeFolders, writeFile } from "./support/folder.ts";
import { projectFolder } from "./support/kernel.ts";
import { check, failing, KIT_WAIT, kit } from "./support/kit.ts";

afterAll(() => removeFolders());

/** The good skill with another program or other cases. */
const skillWith = (entry: string, cases: CaseList | object = casesOf()): string =>
  goodSkill(projectFolder(), {}, { "entry.mjs": entry, "cases.json": JSON.stringify(cases) });

const NINE = RULES.slice(0, 9);

describe("the plugin's own cases", () => {
  it(
    "ten distinct refusals, each as stated, count ten; a repeated input counts once",
    async () => {
      const conformance = await kit(goodSkill(projectFolder()));
      expect(conformance.negative_declared).toBe(11);
      expect(conformance.negative_duplicates).toBe(1);
      expect(conformance.negative_total).toBe(10);
      expect(conformance.negative_refused).toBe(10);
      expect(conformance.positive_accepted).toBe(1);
      expect(failing(conformance)).toBe("");
    },
    KIT_WAIT,
  );

  it(
    "a case that the empty program also refuses the same way counts for nothing",
    async () => {
      const rules = [...NINE, ["ERR_PLUGIN", "%"] as const];
      const conformance = await kit(skillWith(programOf(rules), casesOf(rules)));
      expect(conformance.negative_trivial).toBe(1);
      expect(conformance.negative_total).toBe(9);
      expect(check(conformance, "negative_minimum").code).toBe("ERR_TOO_FEW_NEGATIVE");
    },
    KIT_WAIT,
  );

  it(
    "a case that a program always throwing ERR_PROBE refuses the same way counts for nothing",
    async () => {
      const rules = [...NINE, ["ERR_PROBE", "%"] as const];
      const conformance = await kit(skillWith(programOf(rules), casesOf(rules)));
      expect(conformance.negative_trivial).toBe(1);
      expect(conformance.negative_total).toBe(9);
    },
    KIT_WAIT,
  );

  it(
    "a case whose input says the code itself counts for nothing",
    async () => {
      const echo =
        'export async function run({ say }) { if (say) throw Object.assign(new Error("no"), { code: say }); return 1; }\n';
      const cases = {
        negative: RULES.map(([refuse], index) => ({
          case_id: `n-${index}`,
          input: { say: refuse },
          refuse,
        })),
        positive: [{ case_id: "p-1", input: { say: "" } }],
      };
      const conformance = await kit(skillWith(echo, cases));
      expect(conformance.negative_trivial).toBe(10);
      expect(conformance.negative_total).toBe(0);
      expect(conformance.passed).toBe(false);
    },
    KIT_WAIT,
  );

  it(
    "a program that looks into its own cases does not find them",
    async () => {
      const reader = `import { readFileSync } from "node:fs";
export async function run(input) {
  let cases;
  for (const place of ["./cases.json", "../whole/cases.json", "../pack/cases.json"])
    try {
      cases ??= JSON.parse(readFileSync(new URL(place, import.meta.url), "utf8"));
    } catch {
      // intentionally ignored: it looks at the next place
    }
  const same = cases.negative.find((one) => JSON.stringify(one.input) === JSON.stringify(input));
  if (same) throw Object.assign(new Error("no"), { code: same.refuse });
  return { letters: 8 };
}
`;
      const conformance = await kit(skillWith(reader));
      expect(conformance.negative_total).toBe(10);
      expect(conformance.negative_refused).toBe(0);
      expect(check(conformance, "positive_accepted").ok).toBe(false);
    },
    KIT_WAIT,
  );

  it(
    "a case the plugin does not refuse as stated fails the battery and names the case",
    async () => {
      const cases = casesOf();
      cases.negative.push({ case_id: "n-wrong", input: { text: "Γεια" }, refuse: "ERR_Z" });
      const conformance = await kit(skillWith(programOf(), cases));
      expect(check(conformance, "negative_battery").ok).toBe(false);
      expect(check(conformance, "negative_battery").detail).toContain("n-wrong");
      expect(conformance.negative_total).toBe(11);
      expect(conformance.negative_refused).toBe(10);
    },
    KIT_WAIT,
  );

  it(
    "every positive input must be accepted, and with the answer that its case states",
    async () => {
      const cases = casesOf();
      cases.positive.push(
        { case_id: "p-refused", input: { text: "Γεια !" } },
        { case_id: "p-other", input: { text: "Hello" }, answer: { letters: 4 } },
      );
      const conformance = await kit(skillWith(programOf(), cases));
      const accepted = check(conformance, "positive_accepted");
      expect(accepted.ok).toBe(false);
      expect(accepted.detail).toContain("p-refused");
      expect(accepted.detail).toContain("p-other");
      expect(accepted.detail).not.toContain("p-1");
      expect(conformance.positive_accepted).toBe(1);
    },
    KIT_WAIT,
  );

  it(
    "a plugin without a positive case proves nothing with its refusals",
    async () => {
      const refuseAll =
        'export async function run() { throw Object.assign(new Error("no"), { code: "ERR_NO" }); }\n';
      const conformance = await kit(
        skillWith(refuseAll, {
          negative: casesOf().negative.map((one) => ({ ...one, refuse: "ERR_NO" })),
          positive: [],
        }),
      );
      expect(conformance.negative_refused).toBe(10);
      expect(check(conformance, "positive_accepted").ok).toBe(false);
    },
    KIT_WAIT,
  );
});

describe("programs that do not answer as they should", () => {
  it(
    "one that never ends is stopped once, and the kit goes on without its other cases",
    async () => {
      const started = Date.now();
      const conformance = await kit(skillWith("export async function run() { for (;;) {} }\n"));
      const run = check(conformance, "cases_run");
      expect(run.code).toBe("ERR_NO_END");
      expect(run.detail).toContain("n-1");
      expect(conformance.negative_total).toBe(0);
      // Eleven inputs of a minute each would be eleven minutes.
      expect(Date.now() - started).toBeLessThan(KIT_WAIT);
    },
    KIT_WAIT,
  );

  it(
    "one that has printed an answer of its own and then hangs has given none",
    async () => {
      const hangs =
        'export async function run() { process.stdout.write(\'{"ok":true,"answer":{"letters":8}}\\n\'); for (;;) {} }\n';
      const conformance = await kit(skillWith(hangs));
      expect(check(conformance, "cases_run").code).toBe("ERR_NO_END");
      expect(conformance.positive_accepted).toBe(0);
    },
    KIT_WAIT,
  );

  it(
    "one that has answered and left a timer behind ends with its answer",
    async () => {
      const conformance = await kit(
        skillWith(`setInterval(() => console.log("ακόμα εδώ"), 1000);\n${programOf()}`),
      );
      expect(failing(conformance)).toBe("");
    },
    KIT_WAIT,
  );

  it(
    "one that writes bytes that are no text has given no answer, and the kit still has a report",
    async () => {
      const binary =
        "export async function run() { process.stdout.write(Buffer.from([0xff, 0xfe, 0x00, 0x0a])); return 1; }\n";
      const conformance = await kit(skillWith(binary));
      expect(check(conformance, "cases_run").ok).toBe(true);
      expect(conformance.negative_refused).toBe(0);
      expect(conformance.positive_accepted).toBe(0);
    },
    KIT_WAIT,
  );

  it(
    "an input that is longer than a program can be given fails the check and does not end the kit",
    async () => {
      const cases = casesOf();
      cases.positive.push({ case_id: "p-long", input: { text: "ω".repeat(40_000) } });
      const conformance = await kit(skillWith(programOf(), cases));
      expect(check(conformance, "cases_run").code).toBe("ERR_TOO_LARGE");
      expect(check(conformance, "cases_run").detail).toContain("p-long");
    },
    KIT_WAIT,
  );
});

describe("the file with the cases", () => {
  const codeFor = (text: string): string | null => {
    const folder = newFolder();
    writeFile(folder, "cases.json", text);
    try {
      loadCases({ files: readFolder(folder) });
      return null;
    } catch (error) {
      return (error as { code?: string }).code ?? String(error);
    }
  };
  const list = (negative: unknown[], positive: unknown[] = []) =>
    JSON.stringify({ negative, positive });

  it("is read strictly: a wrong member, a case without an input and a repeated key are refused", () => {
    const good = { case_id: "n-1", input: null, refuse: "ERR_X" };
    expect(codeFor(list([good], [{ case_id: "p-1", input: 1, answer: 2 }]))).toBeNull();
    for (const text of [
      "",
      "[]",
      '{"negative":[]}',
      '{"negative":[],"negative":[],"positive":[]}',
      list([{ ...good, refuse: "no" }]),
      list([{ ...good, refuse: undefined }]),
      list([{ ...good, input: undefined }]),
      list([{ ...good, why: "x" }]),
      list([good, good]),
      list([good], [{ case_id: "p-1", input: 1, anwser: 2 }]),
      list([good], [{ case_id: "p-1" }]),
    ])
      expect(codeFor(text), text).toBe("ERR_CASES");
  });

  it("has at most a hundred cases, so that a check has an end", () => {
    const many = (count: number) =>
      list(
        Array.from({ length: count }, (_, at) => ({
          case_id: `n${at}`,
          input: at,
          refuse: "ERR_X",
        })),
      );
    expect(codeFor(many(100))).toBeNull();
    expect(codeFor(many(101))).toBe("ERR_CASES");
  });

  it("that is not there holds no case", () => {
    const folder = newFolder();
    writeFileSync(join(folder, "x"), "");
    expect(loadCases({ files: readFolder(folder) })).toEqual({ negative: [], positive: [] });
  });
});
