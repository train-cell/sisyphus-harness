/** A join of a part into the folder of the lead, taken back by a rewind of the lead: the real kernel, its record and real files. */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it, onTestFinished } from "vitest";
import { JoinLog } from "../../src/interaction/join-log.ts";
import { applyRewind, planRewind } from "../../src/interaction/rewind.ts";
import { closePlaces, closeTasks, Place } from "../support/task.ts";

afterEach(closePlaces);
afterAll(closeTasks);

/** The record of the lead, as a rewind reads it. */
async function leadRecord(at: Place) {
  return [{ runId: at.runId, events: await at.events() }];
}

/** The copy in which the worker of a part has worked. */
function copyWith(files: Readonly<Record<string, string>>): string {
  const folder = mkdtempSync(join(tmpdir(), "harness-part-"));
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
  for (const [name, content] of Object.entries(files)) writeFileSync(join(folder, name), content);
  return folder;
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
    const part = copyWith({ "keep.md": "το μέρος\n", "made.md": "νέο\n" });
    const mark = await journal.beforeJoin(["keep.md", "made.md"], part);
    // The part comes into the folder: one file changes, one is made.
    writeFileSync(join(at.root, "keep.md"), "το μέρος\n");
    writeFileSync(join(at.root, "made.md"), "νέο\n");
    await mark.arrived();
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

  it("is taken back when the part has put a link in the place of a folder, and nothing behind the link changes", async () => {
    const at = await Place.make({ files: { "dir/x": "dir", "other/x": "other" } });
    await at.store.open();
    const part = copyWith({});
    mkdirSync(join(part, "other"));
    writeFileSync(join(part, "other", "x"), "other");
    symlinkSync("other", join(part, "dir"));
    const mark = await new JoinLog(at.store, at.root).beforeJoin(["dir", "dir/x"], part);
    rmSync(join(at.root, "dir"), { recursive: true });
    symlinkSync("other", join(at.root, "dir"));
    await mark.arrived();
    await mark.end();
    const target = { session: at.contract.session_id, run: at.runId };
    const plan = await planRewind(at.root, await leadRecord(at), target);
    const undo = await rewinding(at);
    const read = (handles: readonly string[]) => at.store.bytes(handles);
    const done = await applyRewind(at.root, plan, { record: undo.store, read }, "rewind-link");
    expect({ kept: done.kept, failed: done.failed }).toEqual({ kept: [], failed: [] });
    expect(readFileSync(join(at.root, "dir", "x"), "utf8")).toBe("dir");
    expect(readFileSync(join(at.root, "other", "x"), "utf8")).toBe("other");
  });

  it("keeps a change of a person made after the join, and names it", async () => {
    const at = await Place.make({ files: { "keep.md": "πριν\n" } });
    await at.store.open();
    const journal = new JoinLog(at.store, at.root);
    const mark = await journal.beforeJoin(["keep.md"], copyWith({ "keep.md": "το μέρος\n" }));
    writeFileSync(join(at.root, "keep.md"), "το μέρος\n");
    await mark.arrived();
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

  /** What a rewind of the lead makes of keep.md, when the join has no end: the state that a kill leaves behind. */
  async function rewoundWithoutEnd(at: Place): Promise<{ kept: string[]; now: string }> {
    const plan = await planRewind(at.root, await leadRecord(at), {
      session: at.contract.session_id,
      run: at.runId,
    });
    const undo = await rewinding(at);
    const read = (handles: readonly string[]) => at.store.bytes(handles);
    await applyRewind(at.root, plan, { record: undo.store, read }, "rewind-cut");
    const now = readFileSync(join(at.root, "keep.md"), "utf8");
    return { kept: plan.kept.map(({ path }) => path), now };
  }

  // The real kill of the lead is in the tests of the crew and of the command line (crew.test.ts, rewind-join.test.ts).
  it("without an end is taken back, also when nobody has looked at the folder after the part came in", async () => {
    const at = await Place.make({ files: { "keep.md": "πριν\n" } });
    await at.store.open();
    await new JoinLog(at.store, at.root).beforeJoin(
      ["keep.md"],
      copyWith({ "keep.md": "το μέρος\n" }),
    );
    writeFileSync(join(at.root, "keep.md"), "το μέρος\n");
    expect(await rewoundWithoutEnd(at)).toEqual({ kept: [], now: "πριν\n" });
  });

  it("without an end is taken back when the file is a mixture of two parts", async () => {
    const at = await Place.make({ files: { "keep.md": "πριν\n" } });
    await at.store.open();
    const mark = await new JoinLog(at.store, at.root).beforeJoin(
      ["keep.md"],
      copyWith({ "keep.md": "το μέρος\n" }),
    );
    writeFileSync(join(at.root, "keep.md"), "το μέρος\nκαι ένα άλλο\n");
    await mark.arrived();
    expect(await rewoundWithoutEnd(at)).toEqual({ kept: [], now: "πριν\n" });
  });

  it("that was cut off and is done again by whoever goes on is taken back whole", async () => {
    const at = await Place.make({ files: { "keep.md": "πριν\n" } });
    await at.store.open();
    const part = copyWith({ "keep.md": "το μέρος\n" });
    const journal = new JoinLog(at.store, at.root);
    // The first one was killed before the part came in. The next one does the whole join.
    await journal.beforeJoin(["keep.md"], part);
    const mark = await journal.beforeJoin(["keep.md"], part);
    writeFileSync(join(at.root, "keep.md"), "το μέρος\n");
    await mark.arrived();
    await mark.end();
    expect(await rewoundWithoutEnd(at)).toEqual({ kept: [], now: "πριν\n" });
  });

  it("without an end changes nothing when the part had not come in yet", async () => {
    const at = await Place.make({ files: { "keep.md": "πριν\n" } });
    await at.store.open();
    await new JoinLog(at.store, at.root).beforeJoin(
      ["keep.md"],
      copyWith({ "keep.md": "το μέρος\n" }),
    );
    expect(await rewoundWithoutEnd(at)).toEqual({ kept: [], now: "πριν\n" });
  });
});
