/**
 * An end condition from the message line (plan §7.6, §14): it is about the next task alone, and the screen says what was measured. The first
 * part reads the desk without drawing it, the second one is the whole program in a pseudo terminal.
 */
import { existsSync } from "node:fs";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { twoModels } from "../support/two-models.ts";
import { Workshop, writes } from "../support/workshop.ts";
import { Opened } from "./support/desk.ts";
import { pause, Terminal } from "./support/pty.ts";
import { KEY } from "./support/virtual.ts";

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

async function opened(): Promise<Opened> {
  const one = new Opened(shop);
  open.push(one);
  await one.desk.open();
  return one;
}
const contractsOf = async (session_id: string | null) => {
  const wanted = { session_id: session_id ?? "", limit: 9 };
  const { runs } = await shop.at.system.call("run.list", wanted);
  const of = async (run_id: string) =>
    (await shop.at.system.call("run.get", { run_id })).contract.acceptance_checks;
  return Promise.all(runs.map(({ run_id }) => of(run_id)));
};

describe("/until", () => {
  it("is the condition of the next task, whose missing file goes back to the model", async () => {
    const done = says(text("Έτοιμο."));
    const { small } = await twoModels(shop, [done, writes("οδηγός.md", "x\n"), done], []);
    const at = await opened();
    await at.desk.submit("/mode accept-edits");
    await at.desk.submit("/until οδηγός.md υπάρχει");
    expect(at.lines.at(-1)).toBe(
      "note: the next task that you begin here is done when: οδηγός.md υπάρχει",
    );
    await at.desk.submit("Γράψε έναν οδηγό");
    expect(at.lines.at(-1)).toBe("receipt: succeeded");
    expect(small.player.requests).toHaveLength(3);
    const [checks] = await contractsOf(at.desk.sessionId);
    expect(checks).toMatchObject([{ kind: "file", target: "οδηγός.md", required: true }]);
    // The condition has done its work.
    await at.desk.submit("/until");
    expect(at.lines.at(-1)).toContain("the next task has no condition of its own");
  });

  it("stays with the words when nothing could begin, and can be taken back", async () => {
    await twoModels(shop, [], []);
    const at = await opened();
    await at.desk.submit("/until α.md υπάρχει");
    await at.desk.submit("/mode plan");
    await at.desk.submit("Σκέψου");
    expect(at.lines.at(-1)).toContain("a plan changes nothing");
    expect(at.givenBack).toEqual(["Σκέψου"]);
    expect(at.desk.choices.until).toBe("α.md υπάρχει");
    await at.desk.submit("/until off");
    expect(at.desk.choices.until).toBeNull();
    await at.desk.submit(`/until ${"α".repeat(4_001)}`);
    expect(at.lines.at(-1)).toContain("/until has at most 4000 letters");
    expect(at.desk.choices.until).toBeNull();
  });
});

describe("/until on a real terminal", () => {
  it("is typed, holds the task until it is met, and its receipt says what was measured", async () => {
    const done = says(text("Έτοιμο."));
    const { small } = await twoModels(shop, [done, writes("οδηγός.md", "x\n"), done], []);
    const at = new Terminal(shop);
    try {
      await at.sees("no run yet");
      at.type("/mode accept-edits", KEY.enter);
      await at.sees("the mode of the next task is accept-edits");
      at.type("/until οδηγός.md υπάρχει", KEY.enter);
      await at.sees("the next task that you begin here is done when: οδηγός.md υπάρχει");
      await pause(300);
      at.type("Γράψε έναν οδηγό", KEY.enter);
      await at.sees("succeeded", 30_000);
      expect(existsSync(shop.inProject("οδηγός.md")), at.text).toBe(true);
      expect(small.player.requests).toHaveLength(3);
      const { runs } = await shop.at.system.call("run.list", { limit: 1 });
      const { run_id = "" } = runs[0] ?? {};
      const { contract } = await shop.at.system.call("run.get", { run_id });
      expect(contract.acceptance_checks).toMatchObject([{ kind: "file", target: "οδηγός.md" }]);
    } finally {
      await at.close();
    }
  });
});
