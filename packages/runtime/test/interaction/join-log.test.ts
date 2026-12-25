/** A join of a part into the folder of the lead, taken back by a rewind of the lead: the real kernel, its record and real files. */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { JoinLog } from "../../src/interaction/join-log.ts";
import { applyRewind, planRewind } from "../../src/interaction/rewind.ts";
import { closePlaces, closeTasks, Place } from "../support/task.ts";

afterEach(closePlaces);
afterAll(closeTasks);

/** The record of the lead, as a rewind reads it. */
async function leadRecord(at: Place) {
  return [{ runId: at.runId, events: await at.events() }];
}

/** A run of the same session, whose record holds what the rewind writes. Its content is kept in the record of the lead. */
async function rewinding(at: Place): Promise<Place> {
  const undo = await Place.make({
    contract: { session_id: at.contract.session_id, project: at.contract.project },
  });
  await undo.store.open();
  return undo;
}

describe("a join of a part into the folder of the lead", () => {
  it("is taken back by a rewind of the lead: the files are as they were before the join", async () => {
    const at = await Place.make({ files: { "keep.md": "πριν\n", "gone.md": "θα μείνει\n" } });
    await at.store.open();
    const journal = new JoinLog(at.store, at.root);
    const mark = await journal.before(["keep.md", "made.md"]);
    // The part comes into the folder: one file changes, one is made.
    writeFileSync(join(at.root, "keep.md"), "το μέρος\n");
    writeFileSync(join(at.root, "made.md"), "νέο\n");
    await mark.begin();
    await mark.end();
    const plan = await planRewind(at.root, await leadRecord(at), {
      session: at.contract.session_id,
      run: at.runId,
    });
    expect(plan.kept).toEqual([]);
    expect(plan.unknown).toEqual([]);
    expect(plan.actions.map(({ path }) => path).sort()).toEqual(["keep.md", "made.md"]);
    const undo = await rewinding(at);
    const done = await applyRewind(
      at.root,
      plan,
      { record: undo.store, read: (handles) => at.store.bytes(handles) },
      "rewind-join",
    );
    expect(done.failed).toEqual([]);
    expect(readFileSync(join(at.root, "keep.md"), "utf8")).toBe("πριν\n");
    expect(existsSync(join(at.root, "made.md"))).toBe(false);
    expect(readFileSync(join(at.root, "gone.md"), "utf8")).toBe("θα μείνει\n");
  });

  it("keeps a change of a person made after the join, and names it", async () => {
    const at = await Place.make({ files: { "keep.md": "πριν\n" } });
    await at.store.open();
    const journal = new JoinLog(at.store, at.root);
    const mark = await journal.before(["keep.md"]);
    writeFileSync(join(at.root, "keep.md"), "το μέρος\n");
    await mark.begin();
    await mark.end();
    // A person changes the file after the join, and before the rewind.
    writeFileSync(join(at.root, "keep.md"), "ο άνθρωπος\n");
    const plan = await planRewind(at.root, await leadRecord(at), {
      session: at.contract.session_id,
      run: at.runId,
    });
    expect(plan.actions).toEqual([]);
    expect(plan.kept.map(({ path }) => path)).toEqual(["keep.md"]);
    expect(readFileSync(join(at.root, "keep.md"), "utf8")).toBe("ο άνθρωπος\n");
  });

  it("with its begin and no end, as a kill leaves it, is taken back as well", async () => {
    // Stands in: nothing is killed here. The record of a join that has no end is the state that a kill leaves behind, and
    // the real kill of the lead is in the command line's test (rewind-join.test.ts).
    const at = await Place.make({ files: { "keep.md": "πριν\n" } });
    await at.store.open();
    const journal = new JoinLog(at.store, at.root);
    const mark = await journal.before(["keep.md"]);
    writeFileSync(join(at.root, "keep.md"), "το μέρος\n");
    await mark.begin();
    const plan = await planRewind(at.root, await leadRecord(at), {
      session: at.contract.session_id,
      run: at.runId,
    });
    expect(plan.actions.map(({ path }) => path)).toEqual(["keep.md"]);
    const undo = await rewinding(at);
    await applyRewind(
      at.root,
      plan,
      { record: undo.store, read: (handles) => at.store.bytes(handles) },
      "rewind-cut",
    );
    expect(readFileSync(join(at.root, "keep.md"), "utf8")).toBe("πριν\n");
  });
});
