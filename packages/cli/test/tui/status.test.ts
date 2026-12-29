/** `/status`: where one is, what is allowed, what is left, on one page. Real kernel and runs, and the model is played. */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { VERSION } from "../../src/version.ts";
import { bash, Workshop } from "../support/workshop.ts";
import { Opened, until } from "./support/desk.ts";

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

async function fresh(): Promise<Opened> {
  const one = new Opened(shop);
  open.push(one);
  await one.desk.open();
  return one;
}
/** The newest page as one line of words. */
const paged = (one: Opened) => (one.of("page").at(-1)?.text ?? "").replace(/\s+/g, " ");

describe("/status", () => {
  it("says the project, the conversation, the model, the rights and what is left, before and after a task", async () => {
    await shop.scene([says(text("Ένα."))]);
    const one = await fresh();
    await one.desk.submit("/status");
    expect(paged(one)).toMatch(/conversation begins with its first task/);
    expect(paged(one)).toMatch(/model replay\/replay-model/);
    expect(paged(one)).toMatch(/may ask: it asks before each change/);
    expect(paged(one)).toContain(`version ${VERSION}`);
    await one.desk.submit("Πες ένα");
    await until(() => one.desk.task === null && one.of("receipt").length === 1);
    await one.desk.submit("/name Η δουλειά");
    await one.desk.submit("/mode plan");
    await one.desk.submit("/status");
    const now = paged(one);
    expect(now).toMatch(/conversation Η δουλειά · session-/u);
    expect(now).toMatch(/may plan: it reads and changes nothing/);
    // The task on the screen: what it has used and what it had left.
    expect(now).toMatch(/used .*turn 1 of 60/);
    expect(now).toMatch(/last ✓ succeeded/);
  });

  it("asks anew, so a question that has come meanwhile stands there, and signs of a terminal do not", async () => {
    await shop.scene([bash("touch \u001b[31mx")]);
    const one = await fresh();
    void shop.cli(["run", "Φτιάξε το x", "--wait-minutes", "5"]);
    const code = await shop.questionCode();
    await one.desk.submit("/status");
    expect(paged(one)).toContain(`/approve ${code}`);
    expect(one.of("page").at(-1)?.text ?? "").not.toContain("\u001b");
    await shop.at.owner.call("run.cancel", {
      run_id: (await shop.at.system.call("run.list", { limit: 1 })).runs[0]?.run_id ?? "",
      command_id: "status-test-ends-it",
    });
  });
});
