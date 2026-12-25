/** A task that several agents do, on the screen: each message of a conversation is planned while the flag is on, and an agent asks with its name. */
import { readFileSync, writeFileSync } from "node:fs";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { partOf, runsIn, switchOff, switchOn } from "../support/team.ts";
import { twoModels } from "../support/two-models.ts";
import { Workshop, writes } from "../support/workshop.ts";
import { Opened } from "./support/desk.ts";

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
const words = (said: string) => says(text(said));
const GOOD = words('Το διάβασα.\n{"verdict": "good", "findings": []}');
const isGood = (line: string) => line.includes("plans and reviews, and small/replay-model does");

describe("a conversation while the planned way is on", () => {
  it("has a planner for each message, says who does what, and is still one conversation", async () => {
    await twoModels(
      shop,
      [
        ...[writes("α.txt", "πρώτο\n"), words("Έγραψα το πρώτο.")],
        ...[writes("β.txt", "δεύτερο\n"), words("Έγραψα το δεύτερο."), words("Μόνος μου.")],
      ],
      [words("Γράψε το α."), GOOD, words("Γράψε το β."), GOOD],
    );
    await switchOn(shop, "planned");
    const at = await opened();
    await at.desk.submit("/mode accept-edits");
    await at.desk.submit("Γράψε το πρώτο");
    await at.desk.submit("Και το δεύτερο");
    const { lines } = at;
    expect(lines.filter((line) => line.startsWith("receipt"))).toEqual([
      "receipt: succeeded",
      "receipt: succeeded",
    ]);
    expect(lines.filter(isGood)).toHaveLength(2);
    expect(lines).toContain("text: Έγραψα το δεύτερο.");
    expect(readFileSync(shop.inProject("β.txt"), "utf8")).toBe("δεύτερο\n");
    const { sessions } = await shop.at.system.call("ledger.session_list", { limit: 9 });
    expect(sessions).toHaveLength(1);

    // Once it is off, the next message is for one agent again.
    await switchOff(shop, "planned");
    await at.desk.submit("Τελείωσες;");
    expect(at.lines.at(-1)).toBe("receipt: succeeded");
    expect(at.lines.filter(isGood)).toHaveLength(2);
    expect((await runsIn(shop)).at(-1)?.parent_run_id).toBeNull();
  });
});

describe("a task in parts on the screen", () => {
  it("asks with the name of the agent, one question after the other", async () => {
    await shop.scene([
      partOf("part-1", writes("one/x.txt", "1\n")),
      partOf("part-2", writes("two/x.txt", "2\n")),
      partOf("part-1", words("Ένα.")),
      partOf("part-2", words("Δύο.")),
    ]);
    await switchOn(shop, "parallel");
    writeFileSync(shop.inProject("a.txt"), "ένα\n");
    const at = await opened();
    const task = at.desk.submit("Κάνε αυτά:\n- one/x.txt: γράψε 1\n- two/x.txt: γράψε 2");
    const first = await at.asks();
    at.answers(true);
    const second = await at.asks();
    at.answers(true);
    await task;
    expect([first, second].map((rows) => /part-[12]/.exec(rows)?.[0]).sort()).toEqual([
      "part-1",
      "part-2",
    ]);
    expect(at.asked).toHaveLength(2);
    expect(at.lines).toContain("receipt: succeeded");
    const all = at.lines.join("\n");
    expect(all).toContain("because the task lists 2 parts with places of their own");
    expect(all).toContain("part-1 is done, and its work is taken");
    expect(all).toContain("Ένα.");
  });
});
