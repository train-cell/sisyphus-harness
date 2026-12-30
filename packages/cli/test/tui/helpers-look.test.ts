/**
 * `/helpers`: who works for the task on the screen, and the lines of one of them while the task goes on. The kernel, the desk and the runs are
 * real. stands in: the replay server, for a real model, which would cost money and could not be held at one word.
 */
import type { RunSummary } from "@harness/protocol";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  args,
  call,
  calls,
  closeReplays,
  says,
  text,
} from "../../../runtime/test/support/replay.ts";
import { shortId } from "../../src/runs.ts";
import { chosen } from "../../src/tui/helpers.ts";
import { partOf, runsIn, switchOff, switchOn } from "../support/team.ts";
import { Workshop, writes } from "../support/workshop.ts";
import { Opened, until } from "./support/desk.ts";

let shop: Workshop;
const open: Opened[] = [];
beforeAll(async () => {
  shop = await Workshop.open();
  await shop.scene([says(text("Έτοιμο."))]);
  expect((await shop.cli(["flags", "set", "tools.helper", "on"])).exit).toBe(0);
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

const QUESTION = "Τι γράφει το a.txt;";
const asks = calls(call("h1", "helper"), args({ question: QUESTION }));
const reads = calls(call("r1", "read"), args({ path: "a.txt" }));

/** A task whose helper has read a file and stops in the middle of its answer until `goOn` is called. */
async function held() {
  const gate = Promise.withResolvers<void>();
  await shop.scene(
    [asks, reads, says(text("Γράφει\n"), text("«ένα».", 1)), says(text("Εντάξει."))],
    { sleep: () => gate.promise },
  );
  const known = (await runsIn(shop)).length;
  const at = await opened();
  const task = at.desk.submit("Ρώτα κάποιον");
  const both = async () => expect(await runsIn(shop)).toHaveLength(known + 2);
  await vi.waitFor(both, { timeout: 30_000, interval: 20 });
  await at.desk.submit("/helpers 1");
  return { at, task, goOn: gate.resolve };
}
const linesOf = (at: Opened) =>
  (at.view.inside?.view.blocks ?? []).map((block) =>
    "text" in block
      ? `${block.kind}: ${block.text}`
      : block.kind === "call"
        ? `call: ${block.summary} ${block.state}`
        : block.kind,
  );

describe("/helpers", () => {
  it("lists who works for the task with what each does now, and shows the lines of one while the task goes on", async () => {
    const { at, task, goOn } = await held();
    await until(() => linesOf(at).some((line) => line.startsWith("text: Γράφει")));
    expect(at.view.inside?.name).toBe("helper 1");
    expect(linesOf(at)[0]).toBe(`person: ${QUESTION}`);
    expect(linesOf(at)).toContain("call: read a.txt done");

    await at.desk.submit("/helpers");
    const [helper] = (await runsIn(shop)).filter((run) => run.parent_run_id !== null);
    const page = at.of("page").at(-1)?.text ?? "";
    expect(page).toMatch(/^1\. works for [^:]+: writes\n {3}Τι γράφει το a\.txt;\n/u);
    expect(page).toContain(shortId(helper as { run_id: string }));

    goOn();
    await task;
    // It has come to its end before the eyes of the person, and the task went on without them.
    expect(linesOf(at).join("\n")).toContain("«ένα».");
    await until(() => linesOf(at).at(-1) === "receipt");
    expect(at.lines).toContain("text: Εντάξει.");
    expect(at.lines).toContain("receipt: succeeded");
    // None of its lines is in the conversation of the task.
    expect(at.lines.join("\n")).not.toContain("«ένα».");

    await at.desk.submit("/helpers off");
    expect(at.view.inside).toBeNull();
    await at.desk.submit("/helpers");
    expect(at.of("page").at(-1)?.text).toMatch(/^1\. done after /u);
  });

  it("goes back to the task when the person says something to it", async () => {
    const { at, task, goOn } = await held();
    expect(at.view.inside).not.toBeNull();
    await at.desk.submit("Και γρήγορα");
    expect(at.view.inside).toBeNull();
    goOn();
    await task;
    expect(at.lines).toContain("steer: Και γρήγορα");
  });

  it("says what is wrong with a number, and that nobody helps", async () => {
    await shop.scene([says(text("Μόνος μου."))]);
    const at = await opened();
    await at.desk.submit("/helpers");
    expect(at.lines.at(-1)).toContain("no task is on the screen");
    await at.desk.submit("Κάνε το");
    await at.desk.submit("/helpers");
    expect(at.lines.at(-1)).toContain("no other agent has worked for this task");
    await at.desk.submit("/helpers off");
    expect(at.lines.at(-1)).toContain("you look at the task itself already");
  });

  it("takes no helper when the beginning of an ID fits two of them", () => {
    const all = ["run-abcd00000001", "run-abcd00000002"].map(
      (run_id) => ({ run_id }) as RunSummary,
    );
    expect(() => chosen(all, "abcd")).toThrow("is the beginning of 2 helpers");
    expect(chosen(all, "abcd00000002")).toEqual({ name: "helper 2", run: all[1] });
    expect(chosen(all, "2").run).toBe(all[1]);
    expect(() => chosen(all, "ff")).toThrow('there is no helper "ff"');
  });

  it("lists whoever does a part of the task too", async () => {
    await shop.scene([
      partOf("part-1", writes("one/x.txt", "1\n")),
      partOf("part-2", writes("two/x.txt", "2\n")),
      partOf("part-1", says(text("Ένα."))),
      partOf("part-2", says(text("Δύο."))),
    ]);
    await switchOn(shop, "parallel");
    const at = await opened();
    await at.desk.submit("/mode accept-edits");
    await at.desk.submit("Κάνε αυτά:\n- one/x.txt: γράψε 1\n- two/x.txt: γράψε 2");
    await switchOff(shop, "parallel");
    await at.desk.submit("/helpers");
    const page = at.of("page").at(-1)?.text ?? "";
    expect(page.match(/^\d\. done after /gmu)).toHaveLength(2);
    for (const part of ["part-1", "part-2"]) expect(page).toContain(`Your part is ${part}`);
  });
});
