/** The forks of a conversation in `sessions tree` and `/tree` (extras §2). A fork is a conversation of its own, so both said that they go one way. The kernel, the runs and the forks are real; the model is played. */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { Workshop } from "./support/workshop.ts";
import { Opened } from "./tui/support/desk.ts";

let shop: Workshop;
const open: Opened[] = [];
beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(async () => {
  for (const { desk, kernel } of open.splice(0)) {
    await desk.close(5_000);
    await kernel.close();
  }
  await closeReplays();
});
afterAll(() => shop.close());

const newest = async () =>
  (await shop.at.system.call("ledger.session_list", { limit: 1 })).sessions[0]?.session_id ?? "";
const forked = async (run: string): Promise<string> => {
  const made = await shop.cli(["fork", run, "--turn", "1", "--json"]);
  expect(made.exit, made.err).toBe(0);
  return (made.json() as { session_id: string }).session_id;
};
const short = (session: string) => session.slice(0, 20);

describe("the tree of a conversation that was forked", () => {
  it("shows the one that it came from and the ones that came from it, from each of them", async () => {
    await shop.scene([says(text("Ένα.")), says(text("Δύο."))]);
    expect((await shop.cli(["run", "Πρώτο"])).exit).toBe(0);
    const first = await newest();
    const child = await forked("last");
    expect((await shop.cli(["run", "--session", child, "Αλλιώς"])).exit).toBe(0);
    const grandchild = await forked("last");
    expect((await shop.cli(["sessions", "name", first, "Η αρχή"])).exit).toBe(0);

    const lines = (here: string) => [
      "Forks, each below the conversation from which it began:",
      `  ${short(first)} "Η αρχή"${here === first ? " (this one)" : ""}`,
      `  └ after turn 1: ${short(child)}${here === child ? " (this one)" : ""}`,
      // The conversation that was forked has two turns, and the turn of a run is counted on in it.
      `    └ after turn 2: ${short(grandchild)}${here === grandchild ? " (this one)" : ""}`,
    ];
    for (const here of [first, child, grandchild]) {
      const shown = await shop.cli(["sessions", "tree", here]);
      expect(shown.out.split("\n").slice(0, 4), here).toEqual(lines(here));
      expect(shown.out).not.toContain("No place where it forked");
    }
    const { forks } = (await shop.cli(["sessions", "tree", first, "--json"])).json() as {
      forks: { session_id: string; parent_session_id: string | null }[];
    };
    expect(forks.map((one) => [one.session_id, one.parent_session_id])).toEqual([
      [first, null],
      [child, first],
      [grandchild, child],
    ]);
  });

  it("is in the terminal too, without a question that was asked beside the task", async () => {
    await shop.scene([says(text("Ένα.")), says(text("Παρένθεση."))]);
    const at = new Opened(shop, {});
    open.push(at);
    await at.desk.open(undefined);
    await at.desk.submit("Πρώτο");
    const first = at.desk.sessionId ?? "";
    await at.desk.submit("/aside Τι ώρα είναι;");
    expect(at.lines.at(-1)).toContain("page: aside:");
    await at.desk.submit("/tree");
    expect(at.lines.at(-1)).toContain("No place where it forked or went back");
    const { runs } = await shop.at.system.call("run.list", { session_id: first });
    const child = await forked(runs[0]?.run_id ?? "");
    await at.desk.submit("/tree");
    const shown = at.lines.join("\n");
    expect(shown).toContain(`  ${short(first)} (this one)`);
    expect(shown).toContain(`  └ after turn 1: ${short(child)}`);
  });
});
