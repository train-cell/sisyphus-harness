/** What the person has done by hand after a task: neither `/rewind` nor `/retry` takes it back, and the screen names it. */
import { readFileSync, writeFileSync } from "node:fs";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { Workshop, writes } from "../support/workshop.ts";
import { Opened } from "./support/desk.ts";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(closeReplays);
afterAll(() => shop.close());

it.each(["/rewind --yes", "/retry --yes"])(
  "%s leaves a file that the person has changed since",
  async (words) => {
    await shop.scene([
      writes("b.txt", "του μοντέλου\n"),
      ...[says(text("Έγινε.")), says(text("Κανείς δεν ρωτά."))],
    ]);
    const one = new Opened(shop);
    try {
      await one.desk.open();
      await one.desk.submit("/mode accept-edits");
      await one.desk.submit("Γράψε το b.txt");
      writeFileSync(shop.inProject("b.txt"), "δικό μου\n");
      await one.desk.submit(words);
      expect(readFileSync(shop.inProject("b.txt"), "utf8")).toBe("δικό μου\n");
      const page = one.view.blocks.findLast((block) => block.kind === "page");
      expect(page).toMatchObject({ text: expect.stringContaining("b.txt") });
    } finally {
      await one.desk.close(5_000);
      await one.kernel.close();
    }
  },
);
