/**
 * Gate M2, clause 1 (plan §18, M2): every flag can be turned on and off in tests and is off at the beginning.
 *
 * One test goes through every flag of the program, in a fresh home with the real kernel: off at the start, switched on, seen as on by the
 * part that uses it, switched off again. The list of flags comes from the code: every flag that a source file defines must be in
 * `KNOWN_FLAGS`, or belong to a part that no command uses yet, or the test is red. A flag that gives away a right of the owner is set by the owner's connection only.
 */
import { execFile } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { promisify } from "node:util";
import { CONTEXT_FLAGS, type ContextFlag, ContextFlags } from "@harness/context";
import { hooksAreOn } from "@harness/hooks";
import { ORCHESTRATION_FLAGS, isOn as wayIsOn } from "@harness/orchestrator";
import { KernelError } from "@harness/protocol";
import { hasRecipes } from "@harness/router";
import {
  FlagSet,
  learningIsOn,
  RUNTIME_FLAGS,
  type RuntimeFlag,
  screenMayBeRecorded,
} from "@harness/runtime";
import { toolSettings } from "@harness/tools";
import { afterAll, beforeAll, expect, it } from "vitest";
import { VoiceFlags } from "../../../voice/src/flags.ts";
import { reviewIsOn } from "../../src/review/desk.ts";
import { type FeatureFlag, KNOWN_FLAGS, storedFlags } from "../../src/work/flags.ts";
import { Workshop } from "../support/workshop.ts";

const run = promisify(execFile);
const ROOT = join(import.meta.dirname, "../../../..");
const PYTHON = join(ROOT, ".venv/bin/python");
/** A model with a row of its own in no test, so the row for every model is what it reads. */
const MODEL = "μοντέλο:7b";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
});
afterAll(() => shop.close());

type Rows = readonly FeatureFlag[];

/**
 * Parts that are finished and that no command and no page uses yet. Nobody could use their flag, so `flags` does not list it. As soon as
 * the sign of such a part stands in a surface, its flag has to be in the list, and this test is red until it is.
 */
const WITHOUT_A_SURFACE: Readonly<Record<string, { sign: RegExp; read: (rows: Rows) => boolean }>> =
  {
    "learning.corrections": {
      sign: /\bnew Learner\(/,
      read: (rows) => learningIsOn("corrections", MODEL, rows),
    },
    "learning.experience": {
      sign: /\bnew Learner\(/,
      read: (rows) => learningIsOn("experience", MODEL, rows),
    },
    "record.screen": { sign: /\bRecordings\b/, read: screenMayBeRecorded },
    "voice.hear": { sign: /@harness\/voice/, read: (rows) => new VoiceFlags(rows).isOn("hear") },
    "voice.speak": { sign: /@harness\/voice/, read: (rows) => new VoiceFlags(rows).isOn("speak") },
  };
const SURFACES = ["packages/cli/src", "packages/bff/src", "apps/web/src"];

/** The source files below these folders, without what is only there for tests. */
function sourcesIn(folders: readonly string[]): string[] {
  return folders.flatMap((folder) =>
    readdirSync(join(ROOT, folder), { recursive: true })
      .map((name) => join(ROOT, folder, String(name)))
      .filter((path) => /\.(tsx?|py)$/.test(path))
      .filter((path) => !/(^|\/)(node_modules|dist|tests?)\//.test(relative(ROOT, path))),
  );
}

/** Every flag that a source file defines, with its file. */
function flagsInCode(): Map<string, string> {
  const groups =
    "(?:context|evolve|hooks|learning|orchestration|record|router|runtime|tools|trust|voice)";
  const pattern = new RegExp(`(?:\\bflag_id:\\s*|Final = )"(${groups}\\.[a-z_.]+)"`, "g");
  const found = new Map<string, string>();
  for (const path of sourcesIn(["packages", "python"])) {
    for (const [, id = ""] of readFileSync(path, "utf8").matchAll(pattern))
      found.set(id, relative(ROOT, path));
  }
  return found;
}

/** How the part that uses a flag reads its value for one model, from the rows that the kernel stores. */
function readerOf(id: string): ((rows: readonly FeatureFlag[]) => boolean | number) | null {
  const pick = <T extends { flag_id: string }>(group: Record<string, T>): string | undefined =>
    Object.keys(group).find((key) => group[key]?.flag_id === id);
  if (id.startsWith("context.")) {
    const name = pick(CONTEXT_FLAGS) as ContextFlag;
    return (rows) => new ContextFlags(MODEL, rows).isOn(name);
  }
  if (id.startsWith("tools.")) {
    const field = {
      "tools.code_mode": "codeMode",
      "tools.deferral": "deferral",
      "tools.shortlist": "shortlist",
    } as const;
    const name = field[id as keyof typeof field];
    return (rows) => toolSettings(MODEL, rows)[name];
  }
  if (id.startsWith("orchestration.")) {
    const flag = Object.values(ORCHESTRATION_FLAGS).find((one) => one.flag_id === id);
    return (rows) => flag !== undefined && wayIsOn(flag, MODEL, rows);
  }
  if (id.startsWith("runtime.")) {
    const name = pick(RUNTIME_FLAGS) as RuntimeFlag;
    return (rows) => {
      const set = new FlagSet(MODEL, rows);
      return name === "check_repair" ? set.number(name) : set.isOn(name);
    };
  }
  if (id === "hooks.enabled") return (rows) => hooksAreOn(MODEL, rows);
  if (id === "router.recipes") return (rows) => hasRecipes(MODEL, rows);
  if (id === "trust.auto_review") return (rows) => reviewIsOn(rows);
  return null;
}

/** The engine reads its two switches in Python: the same function that its observer calls, over the real kernel. */
async function engineSees(id: string): Promise<boolean> {
  const script = [
    "import json, sys",
    "from pathlib import Path",
    "from harness_protocol.client import KernelClient",
    "from harness_evolve.switches import is_on",
    "with KernelClient.connect(Path(sys.argv[1]), 'system') as system:",
    "    print(json.dumps(is_on(system, sys.argv[2])))",
  ].join("\n");
  const { stdout } = await run(PYTHON, ["-c", script, shop.at.home, id], { cwd: ROOT });
  return JSON.parse(stdout) as boolean;
}

const off = (value: unknown): boolean => value === false || value === 0;

it("goes through every flag of the program, from off to on and off again, and every flag that the code defines is in the list", async () => {
  const problems: string[] = [];

  // The list is complete: a flag that is defined in the code and is not in `KNOWN_FLAGS` can be used by nobody to switch it.
  const known = new Set<string>(KNOWN_FLAGS.map(({ flag_id }) => flag_id));
  const inCode = flagsInCode();
  for (const [id, file] of inCode) {
    if (!known.has(id) && WITHOUT_A_SURFACE[id] === undefined)
      problems.push(`${id} is defined in ${file} and is not in KNOWN_FLAGS`);
  }
  for (const id of known) {
    if (!inCode.has(id)) problems.push(`${id} is in KNOWN_FLAGS, and no part defines it`);
  }

  const listed = (
    (await shop.cli(["flags", "--json"])).json() as { flags: { flag_id: string; value: unknown }[] }
  ).flags;
  for (const { flag_id, value } of listed) {
    if (!off(value)) problems.push(`${flag_id} is not off at the beginning`);
  }

  for (const { flag_id, off: offValue } of KNOWN_FLAGS) {
    const counted = offValue.kind === "number";
    const onWord = counted ? "2" : "on";
    const offWord = counted ? "0" : "off";
    const expectOn = counted ? 2 : true;
    const read = readerOf(flag_id);
    const seen = async () =>
      read === null ? engineSees(flag_id) : read(await storedFlags(shop.at.system));

    if (read !== null && !off(await seen()))
      problems.push(`${flag_id}: the part reads it on before any switch`);
    if (read === null && (await seen()))
      problems.push(`${flag_id}: the engine reads it on before any switch`);

    const turnedOn = await shop.cli(["flags", "set", flag_id, onWord]);
    if (turnedOn.exit !== 0) problems.push(`${flag_id}: could not be switched on: ${turnedOn.err}`);
    if (!((await seen()) === expectOn)) problems.push(`${flag_id}: the part does not see it on`);

    const turnedOff = await shop.cli(["flags", "set", flag_id, offWord]);
    if (turnedOff.exit !== 0)
      problems.push(`${flag_id}: could not be switched off: ${turnedOff.err}`);
    if (!off(await seen())) problems.push(`${flag_id}: the part does not see it off again`);
  }

  // The owner's switch: a connection that is not the owner's may not turn it on, and the owner's may.
  const refused = await shop.at.system
    .call("flags.set", {
      flag_id: "trust.auto_review",
      model_id: "*",
      value: { kind: "switch", value: true },
      default_value: { kind: "switch", value: false },
      proven_benefit: false,
    })
    .then(
      () => null,
      (error: unknown) => error,
    );
  const code = refused instanceof KernelError ? refused.code : String(refused);
  if (code !== "ERR_DENIED") problems.push(`the system connection set trust.auto_review: ${code}`);
  const owned = await shop.cli(["flags", "set", "trust.auto_review", "on"]);
  if (owned.exit !== 0)
    problems.push(`the owner could not switch trust.auto_review on: ${owned.err}`);
  const stored = await storedFlags(shop.at.system);
  if (
    !stored.some(
      (row) =>
        row.flag_id === "trust.auto_review" && row.model_id === "*" && row.value.value === true,
    )
  ) {
    problems.push("the owner's switch for trust.auto_review is not stored");
  }
  await shop.cli(["flags", "set", "trust.auto_review", "off"]);

  expect(problems, problems.join("\n")).toEqual([]);
}, 900_000);

it("lets the owner switch the flags of parts that no command uses yet, and wants them in the list as soon as one does", async () => {
  const surfaces = sourcesIn(SURFACES).map((path) => readFileSync(path, "utf8"));
  const known = new Set<string>(KNOWN_FLAGS.map(({ flag_id }) => flag_id));
  for (const [flag_id, { sign, read }] of Object.entries(WITHOUT_A_SURFACE)) {
    const isUsed = surfaces.some((text) => sign.test(text));
    expect(isUsed && !known.has(flag_id), `${flag_id} is used and is not in KNOWN_FLAGS`).toBe(
      false,
    );
    const set = (value: boolean) =>
      shop.at.owner.call("flags.set", {
        flag_id,
        model_id: "*",
        value: { kind: "switch", value },
        default_value: { kind: "switch", value: false },
        proven_benefit: false,
      });
    const seen: boolean[] = [read(await storedFlags(shop.at.system))];
    for (const value of [true, false]) {
      await set(value);
      seen.push(read(await storedFlags(shop.at.system)));
    }
    expect([flag_id, ...seen]).toEqual([flag_id, false, true, false]);
  }
}, 900_000);
