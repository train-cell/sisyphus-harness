/**
 * Switches that were measured for one model (plan §4 rules 6 and 7, §10.2, D43), in the real program with the real kernel and store.
 * stands in: the replay server, for a real model, which would cost money; and the word of the gate (`support/changes.ts` says why).
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { MEASURED_FLAGS } from "../../src/parts/switches.ts";
import { KNOWN_FLAGS } from "../../src/work/flags.ts";
import { setupOfRun } from "../../src/work/story.ts";
import { Changes, MODEL, SWITCHES, switchesOf } from "../support/changes.ts";
import { Workshop } from "../support/workshop.ts";

let shop: Workshop;
let changes: Changes;
beforeAll(async () => {
  shop = await Workshop.open();
  changes = await Changes.in(shop);
});
beforeEach(() => shop.scene([says(text("Έτοιμο."))]));
afterEach(closeReplays);
afterAll(() => shop.close());

const DEFERRAL = "tools.deferral";

/** One task. With `tools.deferral` some tools stand on the shelf, and the model has only their names. */
async function run(...more: string[]) {
  const server = await shop.modelSays([says(text("Έτοιμο."))]);
  const done = await shop.cli(["run", "Τι κάνει το έργο;", "-m", "ask", "--json", ...more]);
  expect(done.exit, done.err).toBe(0);
  const { run_id } = done.json() as { run_id: string };
  const { contract } = await shop.at.system.call("run.get", { run_id });
  const setup = await setupOfRun(shop.at.system, run_id);
  const { runs } = await shop.at.system.call("ledger.observe", { limit: 50 });
  const [first] = server.player.requests;
  return {
    err: done.err,
    project: contract.project.project_id,
    isOnTheShelf: (setup?.on_the_shelf.length ?? 0) > 0,
    parts: setup?.parts ?? [],
    used: runs.find((one) => one.run_id === run_id)?.used,
    bytes: JSON.stringify(first?.request).length,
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

describe("switches that were measured for a model", () => {
  it("count from the next conversation on, stand in the record, and are shown to the person", async () => {
    const before = await run();
    expect([before.isOnTheShelf, before.parts]).toEqual([false, []]);
    const files = switchesOf({ [DEFERRAL]: true, "context.compaction": false });
    const sha256 = await changes.taught("lesson-a", SWITCHES, files);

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

  it("stay below the word of the person for this model, and above the one for every model", async () => {
    await set("context.compaction", "on");
    await set(DEFERRAL, "off", "--model", MODEL);
    const theirs = await run();
    expect(theirs.isOnTheShelf).toBe(false);
    expect(await listed(DEFERRAL)).toMatchObject({ measured: {} });
    // It was measured as no help for this model, so the row for all models does not switch it on.
    expect(await listed("context.compaction")).toMatchObject({
      value: true,
      measured: { [MODEL]: false },
    });
    await set("context.compaction", "off");
  });

  it("are taken back like every other change", async () => {
    await shop.cli(["flags", "set", DEFERRAL, "off", "--model", "another-model"]);
    const { items } = await shop.at.system.call("store.list_artifacts", { limit: 200 });
    expect(items.map(({ artifact_id }) => artifact_id)).toContain(SWITCHES);
    const other = switchesOf({ [DEFERRAL]: false });
    await changes.taught("lesson-b", SWITCHES, other);
    expect((await listed("context.compaction"))?.measured).toEqual({});
  });
});

/** A trial gives the program a folder with the parts, and the store is not looked at. */
function folderWith(texts: Readonly<Record<string, string>>): string {
  const folder = join(shop.at.home, `teile-${Math.random().toString(36).slice(2)}`);
  mkdirSync(join(folder, SWITCHES), { recursive: true });
  for (const [name, content] of Object.entries(texts))
    writeFileSync(join(folder, SWITCHES, name), content);
  return folder;
}

describe("in a trial", () => {
  const other = "shelved-model";
  beforeEach(() => shop.models({ model: other }));

  it("the folder decides", async () => {
    expect((await run("--parts", folderWith(switchesOf({ [DEFERRAL]: true })))).parts).toHaveLength(1);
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
    "tools.shortlist",
  ]);
  const known = new Map(KNOWN_FLAGS.map((flag) => [flag.flag_id, flag.off.kind]));
  for (const id of MEASURED_FLAGS) expect(known.get(id), id).toBe("switch");
});
