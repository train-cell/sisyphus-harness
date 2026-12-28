/** `/details` as the person types it: what it is now, the level that it sets, and what it remembers in terminal.json (M1.9 f-terminal §7). The real desk, kernel and program. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { closeReplays } from "../../../runtime/test/support/replay.ts";
import { TERMINAL_FILE } from "../../src/tui/settings.ts";
import { Workshop } from "../support/workshop.ts";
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

async function fresh(): Promise<Opened> {
  const one = new Opened(shop);
  open.push(one);
  await one.desk.open();
  return one;
}
const remembered = () => JSON.parse(readFileSync(join(shop.at.home, TERMINAL_FILE), "utf8"));

describe("/details in the interface", () => {
  it("says what it is now, sets the level, and remembers it in terminal.json", async () => {
    const one = await fresh();
    await one.desk.submit("/details");
    expect(one.lines.join("\n")).toContain("details: less");
    await one.desk.submit("/details more");
    expect(one.view.details).toBe("more");
    expect(one.lines.join("\n")).toContain("the program remembers it in terminal.json");
    expect(remembered()).toMatchObject({ details: "more" });
    await one.desk.submit("/details less");
    expect(one.view.details).toBe("less");
    expect(remembered()).toMatchObject({ details: "less" });
  });

  it("refuses a word that is no level, and sets nothing", async () => {
    const one = await fresh();
    await one.desk.submit("/details more");
    await one.desk.submit("/details sometimes");
    expect(one.lines.join("\n")).toContain("/details takes more or less");
    expect(one.view.details).toBe("more");
    expect(remembered()).toMatchObject({ details: "more" });
  });
});
