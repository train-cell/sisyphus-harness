/** Whether a run has changed its project (D219): what git says before and after it, with a real project. */
import { rmSync, writeFileSync } from "node:fs";
import { gitIn } from "@harness/context";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { OwnChange } from "../src/work/own-change.ts";
import { Workshop } from "./support/workshop.ts";

let shop: Workshop;
let base = "";
beforeAll(async () => {
  shop = await Workshop.open();
});
beforeEach(async () => {
  await shop.scene([says(text("Κανείς δεν ρωτά."))]);
  base = shop.git("rev-parse", "HEAD").trim();
});
afterEach(closeReplays);
afterAll(() => shop.close());

const change = (isTakenOver: boolean) => {
  const project = { project_id: "p", root: shop.root, display_name: "p" };
  const contract = { project, base_revision: base };
  return new OwnChange(contract, gitIn(shop.root), { isTakenOver });
};
const write = (name: string) => writeFileSync(shop.inProject(name), "νέο\n");
const commit = () => {
  shop.git("add", "--all");
  shop.git("commit", "--quiet", "-m", "own");
};

describe("the change of a run", () => {
  it("is there when it has a file or a commit more than before", async () => {
    write("mine.txt");
    const own = change(false);
    expect(await own.has()).toBe(false);
    await own.begins();
    expect(await own.has()).toBe(false);
    write("b.txt");
    expect(await own.has()).toBe(true);
    commit();
    const next = change(false);
    await next.begins();
    write("c.txt");
    commit();
    expect(await next.has()).toBe(true);
  });

  it("is all that is there now when somebody was at work on the run before", async () => {
    expect(await change(true).has()).toBe(false);
    write("b.txt");
    expect(await change(true).has()).toBe(true);
    commit();
    expect(await change(true).has()).toBe(true);
  });

  it("is possible where git cannot say it, once something could change", async () => {
    rmSync(shop.inProject(".git"), { recursive: true });
    const own = change(false);
    expect(await own.has()).toBe(false);
    await own.begins();
    expect(await own.has()).toBe(true);
  });
});
