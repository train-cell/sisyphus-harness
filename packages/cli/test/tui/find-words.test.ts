/** `/find WORDS` (plan M1.9): what `sessions find` finds, shown in the window. Real kernel and runs, and the model is played. */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { Workshop } from "../support/workshop.ts";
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

describe("/find", () => {
  it("shows the conversations that have the words, as a page of the window", async () => {
    await shop.scene([says(text("Η θύρα είναι η 4470."))]);
    const one = await fresh();
    await one.desk.submit("Ποια είναι η θύρα;");
    await until(() => one.desk.task === null && one.of("receipt").length === 1);
    await one.desk.submit("/find ΘΥΡΑ");
    const page = one.of("page").findLast((shown) => shown.title === "find");
    expect(page?.text).toContain("θύρα");
    expect(one.desk.task).toBeNull();
  });
});
