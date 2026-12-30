/**
 * `evolve switches` (plan §10.2, §4 rule 7): a person asks which switches help a model. The arm is this program itself, made from the settings of the
 * person as the night makes its own, with a home and a kernel for each task; the engine, the arena, its graders and the kernel are the real ones.
 * `python/tests/harness_evolve/flaglab` has whole searches that end with a better set.
 * stands in: the model, which is outside of us. It answers every question right, so what each task usually needs is known after fifteen of them.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { BRAND } from "@harness/protocol";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { type Student, student } from "../support/student.ts";
import { Workshop } from "../support/workshop.ts";
import { pause, Terminal } from "../tui/support/pty.ts";
import { KEY } from "../tui/support/virtual.ts";

vi.setConfig({ testTimeout: 1_200_000, hookTimeout: 600_000 });
const ROOT = resolve(import.meta.dirname, "../../../..");
const RUN = BRAND.command;
/** One task may use so many tokens, and an answer of the played model needs 520. */
const [ONE, NEEDS] = [20_000, 520];
/** Five tasks, three times each. */
const USUAL = 15;
/** Enough for these, one that is cut off and room for the largest, and not for the nine sets that a search of one switch must have room for. */
const LITTLE = 50_000;
/** In the middle of this attempt the person stops the search. */
const CUT_OFF = 12;
/** On the screen a question counts only when it was there long enough to be read. */
const SETTLED_MS = 900;
const GREEK = { LANG: "el_GR.UTF-8" };

let shop: Workshop;
let model: Student;
let suite = "";

beforeAll(async () => {
  shop = await Workshop.open();
  await shop.scene([says(text("Έτοιμο."))]);
  suite = join(shop.root, "..", "ερωτήσεις");
  const right = execFileSync(
    join(ROOT, ".venv/bin/python"),
    ["-m", "tests.harness_evolve.flaglab.open_suite", suite, String(ONE)],
    { cwd: join(ROOT, "python"), encoding: "utf8" },
  ).trim();
  model = await student([], () => ({ text: `The limit stands there.\n${right}` }));
  worksWith({});
  expect((await shop.cli(["evolve", "on"])).exit).toBe(0);
});
afterAll(async () => {
  await closeReplays();
  await model.close();
  await shop.close();
});

/** The model of the person. `more` is about its provider. */
function worksWith(more: object, id = model.id): void {
  const provider = { id: "local", dialect: "openai", base_url: `${model.url}/v1`, ...more };
  const models = [{ id, context_window: 128_000 }];
  shop.models({ default: `local/${id}`, providers: [{ ...provider, models }] });
}
const inOne = (said: string) => said.replace(/\s+/g, " ");
const asked = (...more: string[]) => [
  ...["evolve", "switches", "--tasks", suite, "--only", "context.read_cache"],
  ...["--tokens", String(LITTLE), ...more],
];
/** The folders of the searches that have begun. */
function searches(): string[] {
  const trials = join(shop.at.home, "evals", "trials");
  return existsSync(trials) ? readdirSync(trials) : [];
}

describe("before anything begins", () => {
  it("shows the model, the most that it may use and what comes of it, and does nothing without a yes", async () => {
    const no = await shop.cli(asked(), {
      ...{ isTerminal: true, replies: [["Begin the search now?", "n"]] },
    });
    expect(no.exit, no.out + no.err).toBe(3);
    const shown = inOne(no.screen);
    for (const said of [
      "Which switches help local/tiny:1b",
      "That is at most 50,000 tokens and 480 minutes, and it is set aside",
      "it goes through a trial, and then you say yes to it",
    ])
      expect(shown).toContain(said);
    const nobody = await shop.cli(asked("--look"), { env: { ...shop.env, ...GREEK } });
    expect(nobody.exit).toBe(3);
    const greek = inOne(nobody.out + nobody.err);
    expect(greek).toContain("Ποιοι διακόπτες βοηθούν το local/tiny:1b");
    expect(greek).toContain("50.000 tokens και 480 λεπτά");
    expect(greek).toContain("δεν προτείνει τίποτα");
    expect(greek).not.toContain("μετά λες το ναι");
    expect([model.answers, searches()]).toEqual([0, []]);
  });

  it("says what is missing, and asks no model", async () => {
    const wrong = await shop.cli(asked("--minutes", "0", "--yes"));
    expect([wrong.exit, wrong.err]).toEqual([
      2,
      expect.stringContaining("--minutes takes a number"),
    ]);
    await shop.cli(["evolve", "off"]);
    const off = await shop.cli(asked("--yes"));
    expect([off.exit, off.err]).toEqual([4, expect.stringContaining(`${RUN} evolve on`)]);
    expect((await shop.cli(["evolve", "on"])).exit).toBe(0);

    worksWith({}, "another:1b");
    const other = await shop.cli(asked("--yes"));
    expect([other.exit, other.err]).toEqual([
      6,
      expect.stringContaining("does not know this model"),
    ]);
    worksWith({ base_url: "http://127.0.0.1:9/v1" });
    const away = await shop.cli(asked("--yes"), { env: { ...shop.env, ...GREEK } });
    expect([away.exit, inOne(away.err)]).toEqual([6, expect.stringContaining("δεν απαντά")]);
    // Not on this computer: nothing goes there, not even the question who is there, before the person has named a sum.
    worksWith({ base_url: "https://models.invalid/v1" });
    const paid = await shop.cli(asked("--yes"));
    expect([paid.exit, inOne(paid.err)]).toEqual([5, expect.stringContaining("--max-cost USD")]);
    worksWith({});
    expect([model.answers, searches()]).toEqual([0, []]);
  });
});

it("tries it on the tasks, can be stopped, and goes on where it was", async () => {
  // A switch that the person has set for this model is theirs, and one for every model stands in no attempt but where the search wants it.
  await shop.cli(["flags", "set", "context.read_cache", "on"]);
  let goesOn = () => {};
  const held = new Promise<void>((done) => {
    goesOn = done;
  });
  model.before = async (count) => (count === CUT_OFF ? held : undefined);
  const at = new Terminal(shop, { words: asked(), columns: 60, rows: 40, env: GREEK });
  try {
    await at.sees("Να ξεκινήσει τώρα η αναζήτηση;", 240_000);
    await pause(SETTLED_MS);
    at.type("ναι", KEY.enter);
    await at.sees(/έγιναν 10 προσπάθειες/, 600_000);
    await expect.poll(() => model.answers, { timeout: 600_000 }).toBe(CUT_OFF);
    at.type(KEY.ctrlC);
    const { code } = await at.ended;
    expect(code, at.screen.raw).toBe(130);
    expect(inOne(at.screen.raw)).toContain("η ίδια εντολή συνεχίζει από εκεί που έμεινε");
  } finally {
    goesOn();
    await at.close();
  }

  const done = await shop.cli(asked("--yes"));
  expect(done.exit, done.out + done.err).toBe(0);
  expect(done.out).toContain("Switches of tiny:1b");
  expect(done.out).toMatch(/● context\.read_cache +- +no room in the budget/);
  // Nobody knows what the one that was cut off has used, so it counts as the most that it could use.
  const used = (USUAL * NEEDS + ONE).toLocaleString("en-US");
  expect(done.out).toContain(`${USUAL + 1} attempts, ${used} tokens`);
  expect(done.out).toContain("nothing is proposed");
  // It is made again, and no other.
  expect(model.answers).toBe(USUAL + 1);
  expect(searches()).toHaveLength(1);
  expect((await shop.cli(["evolve"])).out).toContain("No change is on its way.");
});

it("is not begun again on the same day, and the answer says why", async () => {
  const before = model.answers;
  const again = await shop.cli(asked("--yes"));
  expect([again.exit, again.out], again.err).toEqual([
    6,
    expect.stringContaining("this part had a trial in the last 24 hours"),
  ]);
  expect(model.answers).toBe(before);
});

it("says that it could not begin, when there is no room for one attempt", async () => {
  // Another model has another day.
  const other = await student([], () => ({ text: "Nobody asks." }), "other:1b");
  try {
    worksWith({ base_url: `${other.url}/v1` }, other.id);
    const none = await shop.cli(asked("--tokens", "1000", "--yes"));
    expect([none.exit, none.out], none.err).toEqual([6, expect.stringContaining("0 attempts")]);
    expect(other.answers).toBe(0);
    // The file of the arm belongs to one search and goes with it.
    const files = readdirSync(join(shop.at.home, "evals"));
    expect(files.filter((name) => name.startsWith("lab-"))).toEqual([]);
  } finally {
    await other.close();
  }
});
