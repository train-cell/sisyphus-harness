/** `rewind` from the command line, over the real kernel and sandbox (plan H12, §7.6): the model changes files in a run, the person changes
 * one of them, and rewind brings back what the harness changed. The replay server stands in for the model. */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { bash, Workshop, writes } from "./support/workshop.ts";

let shop: Workshop;

beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(closeReplays);
afterAll(() => shop.close());

describe("rewind", () => {
  it("brings back what the model changed, keeps a change of the person and names it, and undoes its own rewind", async () => {
    await shop.scene([
      writes("n.txt", "ΜΟΝΤΕΛΟ\n", "c1"),
      writes("b.txt", "δύο\n", "c2"),
      says(text("Έγινε.")),
    ]);
    const made = await shop.cli(["run", "Γράψε τα", "-m", "accept-edits", "--json"]);
    expect(made.exit).toBe(0);
    const { run_id } = made.json() as { run_id: string };
    writeFileSync(shop.inProject("n.txt"), "ΑΝΘΡΩΠΟΣ\n");

    const back = await shop.cli(["rewind", run_id, "--yes", "--json"]);
    expect(back.exit).toBe(0);
    const done = back.json() as { rewind: string; removed: string[]; kept: { path: string }[] };
    expect(done.removed).toEqual(["b.txt"]);
    expect(done.kept.map((note) => note.path)).toEqual(["n.txt"]);
    expect(existsSync(shop.inProject("b.txt"))).toBe(false);
    expect(readFileSync(shop.inProject("n.txt"), "utf8")).toBe("ΑΝΘΡΩΠΟΣ\n");

    // The rewind is a change of its own: rewinding it brings the taken file back.
    const undone = await shop.cli(["rewind", done.rewind, "--yes", "--json"]);
    expect(undone.exit).toBe(0);
    expect(readFileSync(shop.inProject("b.txt"), "utf8")).toBe("δύο\n");
  });

  it("asks first, and without a person and without --yes it changes nothing", async () => {
    await shop.scene([writes("c.txt", "τρία\n", "c1"), says(text("Έγινε."))]);
    const { run_id } = (
      await shop.cli(["run", "Γράψε το c", "-m", "accept-edits", "--json"])
    ).json() as { run_id: string };
    const refused = await shop.cli(["rewind", run_id]);
    expect(refused.exit).toBe(3);
    expect(refused.err).toContain("nobody can be asked here");
    expect(readFileSync(shop.inProject("c.txt"), "utf8")).toBe("τρία\n");
  });

  it("is refused while a run of the project is open", async () => {
    await shop.scene([bash("touch hold", "c1"), says(text("Εντάξει."))]);
    const going = shop.cli([
      "run",
      "Άφησε ένα σημάδι",
      "-m",
      "accept-edits",
      "--wait-minutes",
      "5",
    ]);
    const code = await shop.questionCode();
    const [open] = (await shop.at.owner.call("run.list", { open: true, limit: 5 })).runs;
    const refused = await shop.cli(["rewind", open?.run_id ?? "", "--yes"]);
    expect(refused.exit).toBe(4);
    expect(refused.err).toContain("is open");
    expect((await shop.cli(["approve", code, "--yes"])).exit).toBe(0);
    expect((await going).exit).toBe(0);
  });

  it("waits for no run that works in another folder, as a try of a lesson does", async () => {
    await shop.scene([writes("d.txt", "τέσσερα\n", "c1"), says(text("Έγινε."))]);
    const made = await shop.cli(["run", "Γράψε το d", "-m", "accept-edits", "--json"]);
    const { run_id } = made.json() as { run_id: string };
    // What a try leaves whose program was killed: a run of this project that is open, in a copy of the project.
    const { contract } = await shop.at.system.call("run.get", { run_id });
    const copy = join(shop.at.home, "..", "αντίγραφο");
    mkdirSync(copy);
    const project_id = contract.project.project_id ?? null;
    const { session_id } = await shop.at.system.call("ledger.session_create", {
      ...{ surface: "eval", mode: "accept_edits", model_profile: "here/small", project_id },
    });
    const tried = { ...contract, run_id: `${run_id}-try`, session_id };
    await shop.at.system.call("run.submit", {
      contract: { ...tried, project: { ...contract.project, root: copy } },
      origin_id: "replay",
    });
    const back = await shop.cli(["rewind", run_id, "--yes"]);
    expect(back.exit, back.err).toBe(0);
    expect(existsSync(shop.inProject("d.txt"))).toBe(false);
    // The try has not been touched.
    const of = { run_id: tried.run_id };
    expect((await shop.at.system.call("run.get", of)).state).toBe("accepted");
    await shop.at.system.call("run.cancel", of);
  });

  it("says that nothing is to bring back when the run changed no file", async () => {
    await shop.scene([says(text("Ναι."))]);
    const { run_id } = (await shop.cli(["run", "Τι κάνει;", "--json"])).json() as {
      run_id: string;
    };
    const none = await shop.cli(["rewind", run_id, "--yes"]);
    expect(none.exit).toBe(0);
    expect(none.out).toContain("nothing to bring back");
  });

  it("the record of a rewind is a run with no tool and one check, the person's yes, and it has succeeded", async () => {
    await shop.scene([writes("r.txt", "μία\n", "c1"), says(text("Έγινε."))]);
    const made = await shop.cli(["run", "Γράψε το r", "-m", "accept-edits", "--json"]);
    expect(made.exit).toBe(0);
    const { run_id } = made.json() as { run_id: string };
    const back = await shop.cli(["rewind", run_id, "--yes", "--json"]);
    expect(back.exit).toBe(0);
    const { rewind } = back.json() as { rewind: string };
    const record = await shop.at.system.call("run.get", { run_id: rewind });
    expect(record.contract.tool_classes).toEqual([]);
    expect(record.contract.editable_scope).toEqual([]);
    expect(record.contract.acceptance_checks.map((check) => check.kind)).toEqual(["person"]);
    expect(record.receipt?.terminal_state).toBe("succeeded");
  });
});

describe("rewind of a session", () => {
  it("rewinds the newest run that changed the file, not the oldest one of the session", async () => {
    await shop.scene([bash("printf orig > f.txt", "c1"), says(text("Έγινε."))]);
    const first = await shop.cli(["run", "Γράψε το f", "-m", "accept-edits", "--json"]);
    expect(first.exit).toBe(0);
    const { run_id: firstRun } = first.json() as { run_id: string };
    const { contract } = await shop.at.system.call("run.get", { run_id: firstRun });
    const session_id: string = contract.session_id;
    await shop.modelSays([bash("printf A > f.txt", "c2"), says(text("Έγινε πάλι."))]);
    const second = await shop.cli([
      "run",
      "Άλλαξε το f",
      "--continue",
      "-m",
      "accept-edits",
      "--json",
    ]);
    expect(second.exit).toBe(0);
    expect(readFileSync(shop.inProject("f.txt"), "utf8")).toBe("A");

    const back = await shop.cli(["rewind", session_id, "--yes", "--json"]);
    expect(back.exit).toBe(0);
    // The newest run changed f from "orig" to "A": that change comes back, and the file says "orig".
    expect(readFileSync(shop.inProject("f.txt"), "utf8")).toBe("orig");
  });
});
