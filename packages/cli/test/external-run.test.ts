/**
 * One start of a program of somebody else (plan §8.6): the record that it leaves, what counts as its work, and what never does. The command, the
 * kernel, the sandbox, git and the checks are the real ones. Only the program of the other maker and the model are played, because they are not ours.
 */
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeReplays } from "../../runtime/test/support/replay.ts";
import { useOfTask } from "../src/work/task-use.ts";
import { outsideSince, textOf } from "./support/record.ts";
import {
  allow,
  atTerminal,
  bothOn,
  CHECK,
  GIVEN,
  OURS,
  onBranch,
  REST,
  verdict,
  willDo,
  withOutsiders,
} from "./support/stand-ins.ts";
import { flat, runsIn } from "./support/team.ts";
import type { Said } from "./support/terminal.ts";
import type { Workshop } from "./support/workshop.ts";

let shop: Workshop;
let programs: string;
beforeAll(async () => {
  ({ shop, programs } = await withOutsiders());
});
afterAll(async () => {
  await closeReplays();
  await shop.close();
});

interface Scene {
  /** What the program does: lines of a shell. */
  readonly does: string;
  readonly files?: Readonly<Record<string, string>>;
  readonly check?: string;
  /** The words of the whole task. */
  readonly goal?: string;
  /** The places and the words of the part that it gets. */
  readonly part?: string;
  readonly more?: readonly string[];
  /** Its work is not taken, so an agent of ours does the part. */
  readonly isLost?: boolean;
}

const PART = "one: γράψε το one/x.txt";
const wordsOf = ({ goal = "Δύο φάκελοι", check, part = PART, more = [] }: Scene): string[] => [
  ...["run", goal],
  ...GIVEN.map((word) => (word === PART ? part : word)),
  ...(check === undefined ? CHECK : ["--check", check]),
  ...more,
];

async function set(scene: Scene): Promise<number> {
  await shop.scene([...OURS, ...(scene.isLost === true ? REST : [verdict()])]);
  willDo(shop, scene.does, scene.files);
  return (await runsIn(shop)).length;
}

/** The whole task, with a person who allows each start. */
async function task(scene: Scene): Promise<{
  readonly ran: Said;
  readonly tries: Awaited<ReturnType<typeof outsideSince>>;
}> {
  const before = await set(scene);
  const ran = await shop.cli(wordsOf(scene), atTerminal());
  expect(ran.exit, ran.screen).toBe(0);
  return { ran, tries: await outsideSince(shop, before) };
}
const questions = ({ screen }: Said): number => screen.split("Allow this once?").length - 1;

describe("a worker that has done something", () => {
  it("leaves its diff and its evidence in the record, and one command that a person has allowed", async () => {
    const { tries } = await task({
      does: 'echo μετά > one/a.txt; says="Το άλλαξα."',
      files: { "one/a.txt": "πριν\n" },
    });
    expect(tries).toHaveLength(1);
    const [{ run, evidence, effects, answers, begins } = {} as never] = tries;
    expect(run.state).toBe("succeeded");
    expect(evidence).toMatchObject({
      ...{ worker: "claude", program: join(programs, "claude"), end: "exited", code: 0 },
      ...{ left_behind: 0, files: ["one/a.txt"], more_files: 0 },
      reported_by_worker: { input_tokens: 1050, output_tokens: 40, cost_usd: 0.0123 },
      stdout: {
        evidence: expect.stringMatching(/^evidence:\/\/[0-9a-f]{64}$/),
        is_redacted: false,
      },
    });
    expect(await textOf(shop, run, evidence)).toMatch(/-πριν\n\+μετά/);
    // One command, with the yes of a person for exactly it.
    const commands = effects.filter(({ kind }) => kind === "process_exec");
    expect(commands.map(({ effect_id }) => effect_id)).toContain(evidence?.effect_id);
    expect(answers).toHaveLength(1);
    expect(answers[0]).toMatchObject({ status: "approved", used_at: expect.anything() });
    expect(begins).toMatchObject({ worker: "claude", program: join(programs, "claude") });
    // It has used something, and what it says about that is no number of ours.
    expect(run.receipt?.usage).toMatchObject({ output_tokens: null, cost_usd: null });
    // Nobody saw how often it asked a model, or what failed there, so nobody knows it of the whole task.
    expect(await useOfTask(shop.at.system, run.run_id)).toMatchObject({
      ...{ turns: null, tool_errors: null, usage: { output_tokens: null, cost_usd: null } },
    });
  });

  it("does not fail by its exit code, when our checks and our review say yes", async () => {
    const { ran, tries } = await task({ does: "mkdir -p one; echo καλό > one/x.txt; code=3" });
    expect(tries.map(({ evidence }) => evidence?.code)).toEqual([3]);
    expect(flat(ran)).toContain("claude has ended with exit code 3");
    expect(onBranch(shop, "one/x.txt")).toBe("καλό\n");
  });

  it("may add a test: that takes nothing away, so it counts as work", async () => {
    await task({ does: "mkdir -p one; echo true > one/new.test.sh" });
    expect(onBranch(shop, "one/new.test.sh")).toBe("true\n");
  });
});

describe("the order of a worker", () => {
  it("has the words of the part whole, and what nobody else tells such a program", async () => {
    const part = "one: γράψε το «one/x.txt» με 'εισαγωγικά', \"διπλά\" και $HOME `pwd`";
    const { tries } = await task({
      part,
      does: 'printf "%s" "$order" > one/order.txt',
      files: { "one/a.txt": "α\n" },
    });
    const order = onBranch(shop, "one/order.txt");
    expect(order.startsWith(`${tries[0]?.run.contract.goal}\n\n`)).toBe(true);
    for (const words of [
      part.slice("one: ".length),
      ...["nobody can answer", "Do not commit", "no network", "is not taken"],
    ])
      expect(order).toContain(words);
  });
});

const NOT_FOUND = /the program was not found, or something that it needs to start/;
describe("a worker whose work does not count", () => {
  it.each<[string, string, RegExp, number]>([
    ["does nothing", 'says="Έτοιμο!"', /it has changed nothing, whatever it says/, 2],
    ["needs something to start that is not there", "exec /usr/bin/env δεν-υπάρχει", NOT_FOUND, 1],
    ["is a link to nothing", "exec /δεν/υπάρχει", NOT_FOUND, 1],
    [
      "wants to sign in",
      'failed=true says="Not logged in · Please run /login" code=1',
      /it has changed nothing, because it wants to sign in/,
      1,
    ],
  ])("because it %s", async (_what, does, why, starts) => {
    const { ran, tries } = await task({ does, isLost: true });
    expect(tries.map(({ run }) => run.state)).toEqual(Array(starts).fill("failed"));
    // It is started again only where another try can end in another way.
    expect(questions(ran)).toBe(starts);
    expect(flat(ran)).toMatch(why);
    expect(onBranch(shop, "one/x.txt")).toBe("καλό από εμάς\n");
  });

  const good = "mkdir -p one; echo καλό > one/x.txt;";
  it.each<[string, string, string, Scene["files"]?, string?]>([
    ["takes a test away", "rm one/a.test.sh", "one/a.test.sh", { "one/a.test.sh": "true\n" }],
    [
      "changes how the tests run",
      "echo '{ }' > one/package.json",
      "one/package.json",
      { "one/package.json": "{}\n" },
    ],
    ["brings its own settings of the tests", "echo x > one/conftest.py", "one/conftest.py"],
    [
      "changes the script of a check",
      "echo 'exit 0' > one/check.sh",
      "one/check.sh",
      { "one/check.sh": "true\n" },
      "sh one/check.sh",
    ],
    [
      "hides a file from whoever reads",
      "echo '* -diff' > one/.gitattributes",
      "one/.gitattributes",
    ],
  ])("because it %s", async (_what, does, name, files = {}, check = undefined) => {
    const scene = { does: `${good} ${does}`, files, isLost: true };
    const { ran, tries } = await task(check === undefined ? scene : { ...scene, check });
    expect(tries.map(({ run }) => run.receipt?.state_reason)).toEqual([
      "external_changed_checks",
      "external_changed_checks",
    ]);
    expect(flat(ran)).toContain(`it has changed what its work is measured by: ${name}`);
    expect(onBranch(shop, "one/x.txt")).toBe("καλό από εμάς\n");
  });

  it.each([["one, test: άλλαξε το"], ["test/a.test.sh: άλλαξε το"]])(
    "unless the part names these very files: %s",
    async (part) => {
      const files = { "test/a.test.sh": "true\n" };
      const { tries } = await task({ part, files, does: "echo 'test -d .' > test/a.test.sh" });
      expect(tries.map(({ run }) => run.state)).toEqual(["succeeded"]);
      expect(onBranch(shop, "test/a.test.sh")).toBe("test -d .\n");
    },
  );
});

describe("a start that never happens", () => {
  const rules = () => join(shop.at.home, "config", "rules.toml");
  const DOES = "mkdir -p one; echo καλό > one/x.txt";
  /** Nothing of it has begun: no command, no use, and the record says why. */
  const isNotStarted = ({
    run,
    begins,
    refused,
    effects,
  }: Awaited<ReturnType<typeof outsideSince>>[number]) => {
    expect([begins, effects.filter(({ kind }) => kind === "process_exec")]).toEqual([
      undefined,
      [],
    ]);
    expect(run.receipt).toMatchObject({
      ...{ terminal_state: "failed", state_reason: "external_refused" },
      usage: { output_tokens: 0, cost_usd: 0 },
    });
    return String(refused?.why);
  };

  it("because a rule of the owner says no", async () => {
    const program = join(programs, "claude");
    const rule = {
      ...{ id: "never", decision: "deny", prefix: [program], reason: "Ποτέ εδώ." },
      ...{ match: [`'${program}' -p x`], not_match: ["ls"] },
    };
    const lines = Object.entries(rule).map(([name, value]) => `${name} = ${JSON.stringify(value)}`);
    const text = `version = 1\npolicy_version = "1.0.0"\n\n[[command]]\n${lines.join("\n")}\n`;
    writeFileSync(rules(), text, { mode: 0o600 });
    try {
      const { ran, tries } = await task({ does: DOES, isLost: true });
      expect(tries.map(isNotStarted)).toEqual([expect.stringContaining("Ποτέ εδώ.")]);
      expect(questions(ran)).toBe(0);
    } finally {
      rmSync(rules());
    }
  });

  it("because its order is too long", async () => {
    const goal = `Δύο φάκελοι ${"α".repeat(40_000)}`;
    const { ran, tries } = await task({ does: DOES, goal, isLost: true });
    expect(tries.map(isNotStarted)).toEqual([expect.stringContaining("too long by")]);
    expect(questions(ran)).toBe(0);
  });

  it("because the part is longer than the record can hold: that is said before anything begins", async () => {
    const before = await set({ does: DOES, isLost: true });
    const part = `one: ${"α".repeat(40_000)}`;
    const ran = await shop.cli(wordsOf({ does: DOES, part }), atTerminal());
    expect([ran.exit, flat(ran)]).toEqual([2, expect.stringContaining("part 1 is too long")]);
    expect(await outsideSince(shop, before)).toEqual([]);
    expect((await runsIn(shop)).length).toBe(before);
  });

  it("because its owner has switched it off after its first try", async () => {
    const before = await set({ does: "sleep 3", isLost: true });
    const running = shop.cli([...wordsOf({ does: "" }), "--wait-minutes", "2"]);
    expect((await allow(shop, await shop.questionCode())).exit).toBe(0);
    await expect.poll(async () => (await outsideSince(shop, before))[0]?.begins).toBeDefined();
    expect((await shop.cli(["external", "off", "claude"])).exit).toBe(0);
    const ran = await running;
    bothOn(shop, programs);
    expect(ran.exit, ran.screen).toBe(0);
    const [first, ...others] = await outsideSince(shop, before);
    expect(first?.evidence).toBeDefined();
    expect(others.map(isNotStarted)).toEqual([expect.stringContaining("is not switched on here")]);
    // Nobody was asked for a program that may not start.
    expect(others.flatMap(({ answers }) => answers)).toEqual([]);
  });
});

describe("the time of a worker", () => {
  it("is at most half of what the task has left, so that somebody else can still do the part", async () => {
    const { tries } = await task({
      ...{ does: "mkdir -p one; echo καλό > one/x.txt", more: ["--max-minutes", "1"] },
    });
    const wall = Number(tries[0]?.begins?.wall_ms);
    expect(wall).toBeLessThanOrEqual(27_000);
    expect(wall).toBeGreaterThan(15_000);
  });
});
