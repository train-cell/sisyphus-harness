/** A second name of a model in the interface: `/model NAME` takes it as `--model` does, and a gone one says what it was. */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { modelIn } from "../../src/work/route.ts";
import { Workshop } from "../support/workshop.ts";
import { Opened } from "./support/desk.ts";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(closeReplays);
afterAll(() => shop.close());

it("/model takes a second name, and of a gone model it says which one that was", async () => {
  const server = await shop.scene([says(text("Ένα."))]);
  for (const words of [
    ["fast", "replay/replay-model"],
    ["old", "replay/replay-model"],
  ])
    expect((await shop.cli(["models", "alias", ...words])).exit).toBe(0);
  const place = join(shop.at.home, "config", "aliases.json");
  writeFileSync(
    place,
    readFileSync(place, "utf8").replace(/("old"\s*:\s*")[^"]+/, "$1replay/gone"),
  );
  const one = new Opened(shop);
  try {
    await one.desk.open();
    await one.desk.submit("/model old");
    expect(one.lines.at(-1)).toContain("replay/gone");
    await one.desk.submit("/model fast");
    expect(one.lines.at(-1)).toContain("the next tasks here are for");
    await one.desk.submit("Πες ένα");
    expect(one.lines.at(-1)).toBe("receipt: succeeded");
    expect(server.player.requests).toHaveLength(1);
    const { runs } = await shop.at.system.call("run.list", { limit: 1 });
    const { items } = await shop.at.system.call("route.list", { run_id: runs[0]?.run_id ?? "" });
    expect(modelIn(items[0]?.decision)).toBe("replay/replay-model");
  } finally {
    await one.desk.close(5_000);
    await one.kernel.close();
  }
});
