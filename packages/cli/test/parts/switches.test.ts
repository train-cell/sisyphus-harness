/**
 * Switches that were measured for one model (plan §4 rules 6 and 7, §10.2, D43), in the real program with the real kernel and store.
 * stands in: the replay server, for a real model, which would cost money; and the word of the gate (`support/changes.ts` says why).
 */
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { MEASURED_FLAGS } from "../../src/parts/switches.ts";
import { KNOWN_FLAGS } from "../../src/work/flags.ts";
import { setupOfRun } from "../../src/work/story.ts";
import { Changes, MODEL, SWITCHES, switchesOf } from "../support/changes.ts";
import { heardOf } from "../support/heard.ts";
import { Workshop } from "../support/workshop.ts";

let shop: Workshop;
let changes: Changes;
beforeAll(async () => {
  shop = await Workshop.open({ keepsSecrets: true });
  changes = await Changes.in(shop);
  await shop.scene([says(text("Έτοιμο."))]);
});
afterEach(closeReplays);
afterAll(() => shop.close());

const DEFERRAL = "tools.deferral";
const COMPACTION = "context.compaction";

/** One task. With `tools.deferral` some tools stand on the shelf, and the model has only their names. */
async function run(...more: string[]) {
  const server = await shop.modelSays([says(text("Έτοιμο."))]);
  const done = await shop.cli(["run", "Τι κάνει το έργο;", "-m", "ask", "--json", ...more]);
  expect(done.exit, done.err).toBe(0);
  const { run_id } = done.json() as { run_id: string };
  const { contract } = await shop.at.system.call("run.get", { run_id });
  const setup = await setupOfRun(shop.at.system, run_id);
  const request = JSON.stringify(server.player.requests[0]?.request);
  return {
    err: done.err,
    project: contract.project.project_id,
    isOnTheShelf: (setup?.on_the_shelf.length ?? 0) > 0,
    parts: setup?.parts ?? [],
    used: await heardOf(shop.at.system, run_id),
    request,
    bytes: request.length,
  };
}

interface Listed {
  readonly flag_id: string;
  readonly value: unknown;
  readonly measured: Readonly<Record<string, boolean>>;
}
const listed = async (id: string) =>
  ((await shop.cli(["flags", "--json"])).json() as { flags: Listed[] }).flags.find(
    ({ flag_id }) => flag_id === id,
  );
const set = async (...words: string[]) => {
  const done = await shop.cli(["flags", "set", ...words]);
  expect(done.exit, done.err).toBe(0);
};

describe("a folder with parts, as a trial gives it", () => {
  const MINE = "shelved-model";
  /** The program of a trial does not look at the store. */
  function folderWith(texts: Readonly<Record<string, string>>): string {
    const folder = mkdtempSync(join(shop.at.home, "parts-"));
    mkdirSync(join(folder, SWITCHES));
    for (const [name, content] of Object.entries(texts))
      writeFileSync(join(folder, SWITCHES, name), content);
    return folder;
  }

  it("switches on what it says and nothing that only the person decides", async () => {
    const files = switchesOf({ [DEFERRAL]: true, "trust.auto_review": true });
    const done = await run("--parts", folderWith(files));
    expect(done.used?.flags.map(({ flag_id }) => flag_id)).toEqual([DEFERRAL]);
    expect(done.err).toContain("trust.auto_review");
    expect(done.parts.map(({ arm }) => arm)).toEqual(["trial"]);
  });

  it("gives the model the list of steps, so a trial of that switch tries something", async () => {
    const STEPS = "tools.steps";
    const has = (body: string) => body.includes('"steps"');
    const without = await run("--parts", folderWith(switchesOf({ [STEPS]: false })));
    expect(has(without.request)).toBe(false);
    const withIt = await run("--parts", folderWith(switchesOf({ [STEPS]: true })));
    expect(has(withIt.request)).toBe(true);
  });

  it.each([
    ["of another model", switchesOf({ [DEFERRAL]: true }, MINE)],
    [
      "with a word in place of a switch",
      {
        "flags.json": `{"model_id":"${MODEL}","switches":[{"flag_id":"tools.deferral","is_on":"ναι"}]}`,
      },
    ],
    [
      "with the same switch twice",
      {
        "flags.json": `{"model_id":"${MODEL}","switches":[{"flag_id":"tools.deferral","is_on":true},{"flag_id":"tools.deferral","is_on":false}]}`,
      },
    ],
    ["that is cut off", { "flags.json": `{"model_id":"${MODEL}","swi` }],
    ["without its file", { "other.json": "{}" }],
  ])("a file %s changes nothing, and the person hears it", async (_, files) => {
    const done = await run("--parts", folderWith(files));
    expect(done.used?.flags).toEqual([]);
    expect(done.err).toContain(`${SWITCHES} cannot be read`);
    expect(done.parts).toEqual([]);
  });
});

describe("switches that were measured for a model and are in use", () => {
  let before: Awaited<ReturnType<typeof run>>;
  let sha256: string;
  beforeAll(async () => {
    before = await run();
    const files = switchesOf({ [DEFERRAL]: true, [COMPACTION]: false });
    sha256 = await changes.tried("cand-switches", SWITCHES, files);
  });

  it("count in the next conversation, stand in its record, and are shown to the person", async () => {
    expect([before.isOnTheShelf, before.parts]).toEqual([false, []]);
    const after = await run();
    expect(after.isOnTheShelf).toBe(true);
    expect(after.bytes).toBeLessThan(before.bytes);
    expect(after.parts).toEqual([{ id: SWITCHES, sha256, arm: "live" }]);
    expect(after.used?.flags.map(({ flag_id }) => flag_id)).toEqual([DEFERRAL]);
    expect(after.used?.parts).toEqual([{ part_id: SWITCHES, tokens: 0 }]);
    expect(await listed(DEFERRAL)).toMatchObject({ value: false, measured: { [MODEL]: true } });
    const shown = (await shop.cli(["flags"], { columns: 200 })).out;
    expect(shown).toMatch(new RegExp(`on +for ${MODEL} +measured`));
  });

  it("stay above the row for every model and below the one of the person for this model", async () => {
    await set(COMPACTION, "on");
    // It was measured as no help for this model, so the word for all models does not switch it on.
    expect((await run()).used?.flags.map(({ flag_id }) => flag_id)).toEqual([DEFERRAL]);
    expect(await listed(COMPACTION)).toMatchObject({ value: true, measured: { [MODEL]: false } });
    await set(COMPACTION, "off");

    await set(DEFERRAL, "off", "--model", MODEL);
    expect((await run()).isOnTheShelf).toBe(false);
    expect(await listed(DEFERRAL)).toMatchObject({ measured: {} });
  });

  it("are gone after one undo", async () => {
    await set(DEFERRAL, "on", "--model", "another-model");
    expect((await listed(COMPACTION))?.measured).toEqual({ [MODEL]: false });
    const undone = await shop.cli(["undo", "cand-switches", "--yes"]);
    expect(undone.exit, undone.err).toBe(0);
    expect((await listed(COMPACTION))?.measured).toEqual({});
    expect((await run()).parts.filter(({ sha256: live }) => live !== null)).toEqual([]);
  });

  it("are only noted while they are watched, and change nothing", async () => {
    await shop.modelSays([says(text("Έτοιμο."))]);
    const files = switchesOf({ "context.read_cache": true });
    await changes.watched("cand-watched", SWITCHES, files, before.project);
    const seen = await run();
    expect(seen.used?.flags).toEqual([]);
    const story = await changes.story("cand-watched");
    expect([story.watched.choices, story.watched.different, story.watched.errors]).toEqual([
      1, 1, 0,
    ]);
  });
});

it("a measurement decides about exactly these switches, and each of them is one of the program", () => {
  expect([...MEASURED_FLAGS].sort()).toEqual([
    "context.background_compaction",
    "context.compaction",
    "context.evidence_lines",
    "context.follow_up_rules",
    "context.model_summary",
    "context.output_filters",
    "context.read_cache",
    "context.triggered_rules",
    "router.recipes",
    "runtime.input_check",
    "skills.fitting",
    "tools.code_mode",
    "tools.deferral",
    "tools.long_commands",
    "tools.shortlist",
    "tools.steps",
  ]);
  const known = new Map(KNOWN_FLAGS.map((flag) => [flag.flag_id, flag.off.kind]));
  for (const id of MEASURED_FLAGS) expect(known.get(id), id).toBe("switch");
});
