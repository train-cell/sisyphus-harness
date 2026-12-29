/**
 * Gate M2, clause 1 (plan §18, M2): every flag can be turned on and off in tests and is off at the beginning.
 *
 * One test goes through every flag of the program, in a fresh home with the real kernel: off at the start, switched on, seen as on by the
 * part that uses it, switched off again. The list of flags comes from the code in all three languages: every flag that a source file defines
 * or reads must be in `KNOWN_FLAGS`, or belong to a part that no command uses yet, or the test is red. A flag that gives away a right of the
 * owner is set by the owner's connection only.
 */
import { execFile } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { promisify } from "node:util";
import { ACP_FLAG } from "@harness/acp/flag";
import { DOCKER_FLAG, SSH_FLAG } from "@harness/backends";
import { NOTHING_ALLOWED } from "@harness/browser";
import { CONTEXT_FLAGS, type ContextFlag, ContextFlags } from "@harness/context";
import { isOn as doorIsOpen, GATEWAY_FLAGS } from "@harness/gateways";
import { WHATSAPP_FLAG } from "@harness/gateways/whatsapp";
import { HOOKS_FLAG, hooksAreOn } from "@harness/hooks";
import { ORCHESTRATION_FLAGS, REVIEW_FLAG, isOn as wayIsOn } from "@harness/orchestrator";
import { KernelError } from "@harness/protocol";
import { hasRecipes, RECIPES_FLAG } from "@harness/router";
import {
  FlagSet,
  learningIsOn,
  RECORD_FLAG,
  RUNTIME_FLAGS,
  type RuntimeFlag,
  screenMayBeRecorded,
} from "@harness/runtime";
import { OWN_TOOL_FLAGS, TOOL_FLAGS, toolSettings } from "@harness/tools";
import { afterAll, beforeAll, expect, it } from "vitest";
import { VOICE_FLAGS, type VoiceFlag, VoiceFlags } from "../../../voice/src/flags.ts";
import {
  NIGHT_DOLLARS,
  NIGHT_HOUR,
  NIGHT_MINUTES,
  nightDollars,
  nightHour,
  nightMinutes,
} from "../../src/daemon/night-settings.ts";
import { SKILLS_FLAG } from "../../src/parts/skill.ts";
import { TOOLPACKS_FLAG } from "../../src/parts/toolpacks.ts";
import { reviewIsOn } from "../../src/review/desk.ts";
import { MCP_SERVE_FLAG } from "../../src/serve/flag.ts";
import { mustServe } from "../../src/serve/tasks.ts";
import { RunBrowser } from "../../src/work/browser.ts";
import {
  EVOLVE_FLAGS,
  type FeatureFlag,
  isOn,
  KNOWN_FLAGS,
  storedFlags,
} from "../../src/work/flags.ts";
import { RunHosts } from "../../src/work/hosts.ts";
import { OwnTools } from "../../src/work/own-tools.ts";
import { mostRefusedCalls, REFUSED_CALLS } from "../../src/work/refused-calls.ts";
import { RunWeb } from "../../src/work/web.ts";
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
 * Parts that were finished before a command or a page used them. While nobody could use their flag, `flags` did not list it. As soon as
 * the sign of such a part stands in a surface, its flag has to be in the list, and this test is red until it is. `learn show` uses this one.
 */
const WITHOUT_A_SURFACE: Readonly<Record<string, { sign: RegExp; read: (rows: Rows) => boolean }>> =
  {
    "record.screen": { sign: /\bRecordings\b/, read: screenMayBeRecorded },
  };
const SURFACES = ["packages/cli/src", "packages/bff/src", "packages/gateways/src", "apps/web/src"];

/** The source files below these folders, without what is only there for tests. */
function sourcesIn(folders: readonly string[]): string[] {
  return folders.flatMap((folder) =>
    readdirSync(join(ROOT, folder), { recursive: true })
      .map((name) => join(ROOT, folder, String(name)))
      .filter((path) => /\.(tsx?|py|rs)$/.test(path))
      .filter((path) => !/(^|\/)(node_modules|dist|tests?)\//.test(relative(ROOT, path))),
  );
}

/** A name that is written as the `flag_id` of something: so TypeScript defines its flags, and it is the same in the other languages. */
const GIVEN = /\bflag_id["']?\s*[:=]\s*["'`]([a-z][a-z0-9_.]*)["'`]/g;
/** What the functions of Rust and Python that read a flag are asked for: the name itself, or the constant that holds it. */
const ASKED = /\b(?:enabled|flags::get|is_on)\(\s*[^,()]+,\s*(?:"([^"]+)"|([A-Z][A-Z0-9_]*))/g;
/** A constant with a name that has a dot in it, and is not the name of a file. */
const CONSTANT =
  /\b([A-Z][A-Z0-9_]*)\b[^=\n]*=\s*"((?![^"]*\.json")[a-z][a-z0-9_]*(?:\.[a-z0-9_]+)+)"/g;
/** A file that reads the rows of the kernel itself. The constants in it are the names that it looks for. */
const READS_ROWS = /\bcall\(\s*"flags\.(?:get|list)"/;

/** The list that is compared with the code. What stands only there is defined by no part. */
const LIST = "packages/cli/src/work/flags.ts";

/**
 * Every flag that a source file defines or reads, with its file. Nothing here knows the groups of the flags, so a new group is found like the
 * others. A constant that nobody finds stands here with its own name, which is in no list, and so the test is red.
 */
function flagsInCode(): Map<string, string> {
  const files = sourcesIn(["packages", "apps", "python", "crates"]).map((path) => {
    const text = readFileSync(path, "utf8");
    const constants = new Map([...text.matchAll(CONSTANT)].map(([, name, id]) => [name, id]));
    return { path: relative(ROOT, path), text, constants };
  });
  const elsewhere = new Map(files.flatMap(({ constants }) => [...constants]));

  const found = new Map<string, string>();
  for (const { path, text, constants } of files) {
    if (path === LIST) continue;
    const names = [
      ...[...text.matchAll(GIVEN)].map(([, id]) => id),
      ...[...text.matchAll(ASKED)].map(
        ([, id, name]) => id ?? constants.get(name) ?? elsewhere.get(name) ?? name,
      ),
      ...(READS_ROWS.test(text) ? constants.values() : []),
    ];
    for (const id of names) if (id !== undefined) found.set(id, path);
  }
  return found;
}

type Seen = boolean | number;
/** Asks the part that a flag belongs to, with its own function. */
type Reader = () => Promise<Seen>;

/** The reader of a part that gets the rows which the kernel stores. */
const fromRows =
  (read: (rows: Rows) => Seen): Reader =>
  async () =>
    read(await storedFlags(shop.at.system));

/** What stands for every model. */
const valueIn = (rows: Rows, flag_id: string) => rows.find((row) => row.flag_id === flag_id)?.value;

/** The readers of one part, for every flag in its own table. */
const readersOf = <Name extends string>(
  flags: Readonly<Record<Name, { readonly flag_id: string }>>,
  reader: (name: Name) => Reader,
): [string, Reader][] =>
  (Object.keys(flags) as Name[]).map((name) => [flags[name].flag_id, reader(name)]);

const TOOL_FIELDS = {
  code_mode: "codeMode",
  deferral: "deferral",
  long_commands: "longCommands",
  shortlist: "shortlist",
} as const satisfies Record<keyof typeof TOOL_FLAGS, string>;

/** How the part that uses a flag reads it, by the name of the flag. A flag without a reader here is red. */
const READERS: ReadonlyMap<string, Reader> = new Map<string, Reader>([
  ...readersOf(CONTEXT_FLAGS, (name: ContextFlag) =>
    fromRows((rows) => new ContextFlags(MODEL, rows).isOn(name)),
  ),
  ...readersOf(TOOL_FLAGS, (name) =>
    fromRows((rows) => toolSettings(MODEL, rows)[TOOL_FIELDS[name]]),
  ),
  ...readersOf(OWN_TOOL_FLAGS, (name) =>
    fromRows((flags) =>
      new OwnTools({
        appHome: shop.at.home,
        ...{ modelId: MODEL, isLocal: true, flags },
        system: shop.at.system,
        // stands in: the agents that a run can ask. Nobody is asked here, and they need a run.
        helpers: {
          ask: () => Promise.reject(new Error("nobody asks here")),
          begin: () => Promise.reject(new Error("nobody asks here")),
        },
        // stands in: the record of a run. Nobody writes a step here.
        steps: { read: async () => [], write: async () => undefined },
        // stands in: the person. Nobody is asked here, and a question needs a run.
        asker: { ask: () => Promise.reject(new Error("nobody asks here")) },
        // stands in: the calendar that a run can propose a job to. Nobody proposes one here, and it needs a run.
        calendar: { propose: () => Promise.reject(new Error("nobody proposes here")) },
        browser: new RunBrowser({
          ...{ folder: shop.at.home, allowed: NOTHING_ALLOWED, system: shop.at.system },
          projectId: "none",
        }),
        web: new RunWeb({ allowed: NOTHING_ALLOWED, service: null, hosts: new RunHosts() }),
      }).tools.some((tool) => tool.name === name),
    ),
  ),
  ...readersOf(ORCHESTRATION_FLAGS, (name) =>
    fromRows((rows) => wayIsOn(ORCHESTRATION_FLAGS[name], MODEL, rows)),
  ),
  ...readersOf(RUNTIME_FLAGS, (name: RuntimeFlag) =>
    fromRows((rows) => {
      const set = new FlagSet(MODEL, rows);
      return name === "check_repair" ? set.number(name) : set.isOn(name);
    }),
  ),
  // The doors ask the kernel themselves, once for each request.
  ...readersOf(GATEWAY_FLAGS, (name) => () => doorIsOpen(shop.at.system, GATEWAY_FLAGS[name])),
  ...readersOf({ whatsapp: WHATSAPP_FLAG }, () => () => doorIsOpen(shop.at.system, WHATSAPP_FLAG)),
  ...readersOf(VOICE_FLAGS, (name: VoiceFlag) =>
    fromRows((rows) => new VoiceFlags(rows).isOn(name)),
  ),
  [NIGHT_HOUR.flag_id, fromRows((rows) => nightHour(valueIn(rows, NIGHT_HOUR.flag_id)))],
  [NIGHT_MINUTES.flag_id, fromRows((rows) => nightMinutes(valueIn(rows, NIGHT_MINUTES.flag_id)))],
  // Two parts read the amount, and they have to see the same: the program that makes the arms, and the engine that adds up what was spent.
  [
    NIGHT_DOLLARS.flag_id,
    async () => {
      const here = nightDollars(valueIn(await storedFlags(shop.at.system), NIGHT_DOLLARS.flag_id));
      const there = await engineSees(NIGHT_DOLLARS.flag_id, "number_of");
      // No number is NaN, so two answers are never on and never off.
      return here === there ? here : Number.NaN;
    },
  ],
  [REFUSED_CALLS.flag_id, fromRows(mostRefusedCalls)],
  [ACP_FLAG.flag_id, fromRows((rows) => isOn(ACP_FLAG.flag_id, MODEL, rows))],
  // `mcp serve` begins with this question to the kernel, and does nothing after a no.
  [
    MCP_SERVE_FLAG.flag_id,
    () =>
      mustServe(shop.at.system).then(
        () => true,
        (error: unknown) => {
          if (String(error).includes(MCP_SERVE_FLAG.flag_id)) return false;
          throw error;
        },
      ),
  ],
  [HOOKS_FLAG.flag_id, fromRows((rows) => hooksAreOn(MODEL, rows))],
  [RECIPES_FLAG.flag_id, fromRows((rows) => hasRecipes(MODEL, rows))],
  [REVIEW_FLAG.flag_id, fromRows(reviewIsOn)],
  [RECORD_FLAG.flag_id, fromRows(screenMayBeRecorded)],
  ["learning.corrections", fromRows((rows) => learningIsOn("corrections", MODEL, rows))],
  ["learning.experience", fromRows((rows) => learningIsOn("experience", MODEL, rows))],
  [DOCKER_FLAG.flag_id, fromRows((rows) => isOn(DOCKER_FLAG.flag_id, MODEL, rows))],
  [SSH_FLAG.flag_id, fromRows((rows) => isOn(SSH_FLAG.flag_id, MODEL, rows))],
  [SKILLS_FLAG.flag_id, fromRows((rows) => isOn(SKILLS_FLAG.flag_id, MODEL, rows))],
  [TOOLPACKS_FLAG.flag_id, fromRows((rows) => isOn(TOOLPACKS_FLAG.flag_id, MODEL, rows))],
  ...EVOLVE_FLAGS.map(({ flag_id }): [string, Reader] => [flag_id, () => engineSees(flag_id)]),
]);

/** What the engine reads in Python: the same functions that it calls itself, over the real kernel. */
async function engineSees(id: string, by = "is_on"): Promise<Seen> {
  const script = [
    "import json, sys",
    "from pathlib import Path",
    "from harness_protocol.client import KernelClient",
    `from harness_evolve.switches import ${by} as read`,
    "with KernelClient.connect(Path(sys.argv[1]), 'system') as system:",
    "    print(json.dumps(read(system, sys.argv[2])))",
  ].join("\n");
  const { stdout } = await run(PYTHON, ["-c", script, shop.at.home, id], { cwd: ROOT });
  return JSON.parse(stdout) as Seen;
}

/** The ones that are not 0 when nothing is set: numbers of the person for the nightly work, whose steps have switches of their own, and one for every run. */
const OTHER_NUMBERS: Readonly<Record<string, string>> = {
  [NIGHT_HOUR.flag_id]: "5",
  [NIGHT_MINUTES.flag_id]: "60",
  [REFUSED_CALLS.flag_id]: "7",
};
const offOf = (flag_id: string): unknown =>
  flag_id in OTHER_NUMBERS
    ? KNOWN_FLAGS.find((one) => one.flag_id === flag_id)?.off.value
    : undefined;
const off = (value: unknown, begins: unknown = undefined): boolean =>
  begins === undefined ? value === false || value === 0 : value === begins;

it("goes through every flag of the program, from off to on and off again, and every flag that the code defines is in the list", async () => {
  const problems: string[] = [];

  // The list is complete: a flag that is defined in the code and is not in `KNOWN_FLAGS` can be used by nobody to switch it.
  const known = new Set<string>(KNOWN_FLAGS.map(({ flag_id }) => flag_id));
  const inCode = flagsInCode();
  for (const [id, file] of inCode) {
    if (!known.has(id) && WITHOUT_A_SURFACE[id] === undefined)
      problems.push(`${id} is a flag in ${file} and is not in KNOWN_FLAGS`);
  }
  for (const id of known) {
    if (!inCode.has(id)) problems.push(`${id} is in KNOWN_FLAGS, and no part defines it`);
  }

  const listed = (
    (await shop.cli(["flags", "--json"])).json() as { flags: { flag_id: string; value: unknown }[] }
  ).flags;
  for (const { flag_id, value } of listed) {
    if (!off(value, offOf(flag_id))) problems.push(`${flag_id} is not off at the beginning`);
  }

  for (const { flag_id, off: offValue } of KNOWN_FLAGS) {
    const counted = offValue.kind === "number";
    const begins = offOf(flag_id);
    const onWord = OTHER_NUMBERS[flag_id] ?? (counted ? "2" : "on");
    const offWord = counted ? String(begins ?? 0) : "off";
    const expectOn = counted ? Number(onWord) : true;
    const seen = READERS.get(flag_id);
    if (seen === undefined) {
      problems.push(`${flag_id}: this test does not know which part reads it`);
      continue;
    }

    if (!off(await seen(), begins))
      problems.push(`${flag_id}: the part reads it on before any switch`);

    const turnedOn = await shop.cli(["flags", "set", flag_id, onWord]);
    if (turnedOn.exit !== 0) problems.push(`${flag_id}: could not be switched on: ${turnedOn.err}`);
    if (!((await seen()) === expectOn)) problems.push(`${flag_id}: the part does not see it on`);

    const turnedOff = await shop.cli(["flags", "set", flag_id, offWord]);
    if (turnedOff.exit !== 0)
      problems.push(`${flag_id}: could not be switched off: ${turnedOff.err}`);
    if (!off(await seen(), begins)) problems.push(`${flag_id}: the part does not see it off again`);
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
