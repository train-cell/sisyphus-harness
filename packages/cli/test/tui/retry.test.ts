/** `/rewind` and `/retry` in the interface: the files as they were, and the same words once more. Real kernel, runs and files. */
import { existsSync, readFileSync } from "node:fs";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { down, many, twoModels } from "../support/two-models.ts";
import { bash, Workshop, writes } from "../support/workshop.ts";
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
  await one.desk.submit("/mode accept-edits");
  return one;
}
const ended = (one: Opened, count: number) =>
  until(() => one.desk.task === null && one.of("receipt").length === count);
const isThere = (name: string) => existsSync(shop.inProject(name));
const file = (name: string) => readFileSync(shop.inProject(name), "utf8");
/** What the model got the last time, without the words of the program itself. */
const asked = (server: Awaited<ReturnType<Workshop["scene"]>>) =>
  (server.player.requests.at(-1)?.request.messages ?? []).map((one) => one.text).join("\n");
const all = (one: Opened) => one.lines.join("\n");

describe("/rewind", () => {
  it("names the files first, and brings them back after a second word", async () => {
    await shop.scene([writes("b.txt", "νέο\n"), says(text("Το έγραψα."))]);
    const one = await fresh();
    await one.desk.submit("/rewind");
    expect(one.lines.at(-1)).toMatch(/no task/);
    await one.desk.submit("Γράψε το b.txt");
    await ended(one, 1);
    await one.desk.submit("/rewind");
    expect(all(one)).toContain("b.txt");
    expect(one.lines.at(-1)).toContain("/rewind --yes");
    expect(file("b.txt")).toBe("νέο\n");
    await one.desk.submit("/rewind --yes");
    expect(isThere("b.txt")).toBe(false);
    // Another one finds nothing more, and says so without a question.
    await one.desk.submit("/rewind");
    expect(one.of("page").at(-1)?.text).toMatch(/nothing to bring back/);
  });

  it("names the earlier task that changed files when the newest one changed none, and touches nothing by itself", async () => {
    await shop.scene([
      writes("c.txt", "ένα\n"),
      says(text("Το έγραψα.")),
      says(text("Μια απάντηση.")),
      says(text("Άλλη μία.")),
    ]);
    const one = await fresh();
    await one.desk.submit("Γράψε το c.txt");
    await ended(one, 1);
    const wrote = one.desk.view.runId ?? "";
    await one.desk.submit("Τι έκανες;");
    await ended(one, 2);
    await one.desk.submit("Και μετά;");
    await ended(one, 3);
    // Also a yes is only for the task on the screen: it brings nothing of an older one back.
    for (const typed of ["/rewind", "/rewind --yes"]) {
      await one.desk.submit(typed);
      expect(one.lines.at(-1), typed).toContain("Γράψε το c.txt");
      expect(file("c.txt")).toBe("ένα\n");
    }
    const [, offered = ""] = /\/rewind (\S+) names/.exec(one.lines.at(-1) ?? "") ?? [];
    expect(wrote).toContain(offered);
    await one.desk.submit(`/rewind ${offered}`);
    expect(one.lines.at(-2)).toMatch(/away {2}c\.txt/);
    expect(one.lines.at(-1)).toContain(`/rewind ${offered} --yes`);
    expect(isThere("c.txt")).toBe(true);
    await one.desk.submit(`/rewind ${offered} --yes`);
    expect(isThere("c.txt")).toBe(false);
  });

  it("says nothing of an earlier task when it has brought the files of this one back", async () => {
    await shop.scene([
      ...[writes("h.txt", "ένα\n"), says(text("Το πρώτο."))],
      ...[writes("i.txt", "δύο\n"), says(text("Το δεύτερο."))],
    ]);
    const one = await fresh();
    await one.desk.submit("Γράψε το h.txt");
    await ended(one, 1);
    await one.desk.submit("Γράψε το i.txt");
    await ended(one, 2);
    await one.desk.submit("/rewind --yes");
    expect([isThere("h.txt"), isThere("i.txt")]).toEqual([true, false]);
    expect(all(one)).not.toMatch(/names its files/);
  });

  it("offers no earlier task whose files are back already, and no rewind", async () => {
    await shop.scene([writes("c.txt", "ένα\n"), says(text("Το έγραψα.")), says(text("Ναι."))]);
    const one = await fresh();
    await one.desk.submit("Γράψε το c.txt");
    await ended(one, 1);
    await one.desk.submit("/rewind --yes");
    expect(isThere("c.txt")).toBe(false);
    await one.desk.submit("Είναι όλα όπως πριν;");
    await ended(one, 2);
    await one.desk.submit("/rewind");
    expect(one.of("page").at(-1)?.text).toMatch(/nothing to bring back/);
    expect(all(one)).not.toMatch(/names its files/);
  });

  it("names an earlier task by its first run when another model has gone on with it, so that all of it comes back", async () => {
    await twoModels(
      shop,
      [writes("f.txt", "ένα\n"), ...many(down(), 9)],
      [writes("g.txt", "δύο\n"), says(text("Έτοιμα.")), says(text("Τίποτα άλλο."))],
    );
    const one = await fresh();
    await one.desk.submit("/prefer economy");
    await one.desk.submit("Γράψε δύο αρχεία");
    await until(() => one.desk.task === null);
    expect(all(one)).toContain("goes on with");
    expect([isThere("f.txt"), isThere("g.txt")]).toEqual([true, true]);
    await one.desk.submit("Και μετά;");
    await until(() => one.desk.task === null);
    await one.desk.submit("/rewind");
    const [, offered = ""] = /\/rewind (\S+) names/.exec(one.lines.at(-1) ?? "") ?? [];
    await one.desk.submit(`/rewind ${offered} --yes`);
    expect([isThere("f.txt"), isThere("g.txt")]).toEqual([false, false]);
  });

  it("says the words again with which it was called: --turn is not lost on the way to the yes", async () => {
    await shop.scene([writes("d.txt", "ένα\n"), writes("e.txt", "δύο\n"), says(text("Έτοιμα."))]);
    const one = await fresh();
    await one.desk.submit("Γράψε δύο αρχεία");
    await ended(one, 1);
    await one.desk.submit("/rewind --turn 2");
    expect(one.lines.at(-1)).toContain("/rewind --turn 2 --yes");
    await one.desk.submit("/rewind --turn 2 --yes");
    expect([isThere("d.txt"), isThere("e.txt")]).toEqual([true, false]);
  });

  it("covers a task as a whole, also what a model did that another one has replaced", async () => {
    await twoModels(
      shop,
      // It is down for one request and the two repeats of it.
      [writes("b.txt", "δύο\n"), ...many(down(), 3)],
      [says(text("Το b.txt υπάρχει."))],
    );
    const one = await fresh();
    await one.desk.submit("/prefer economy");
    await one.desk.submit("Γράψε το b.txt");
    expect(all(one)).toContain("goes on with");
    expect(isThere("b.txt")).toBe(true);
    await one.desk.submit("/rewind --yes");
    expect(isThere("b.txt")).toBe(false);
  });
});

describe("/retry", () => {
  it("of the first task begins a conversation without it", async () => {
    const server = await shop.scene([says(text("Η κακή απάντηση.")), says(text("Η καλή."))]);
    const one = await fresh();
    await one.desk.submit("Τι είναι το πρώτο;");
    await ended(one, 1);
    await one.desk.submit("/retry");
    await until(() => one.desk.task === null && all(one).includes("Η καλή."));
    expect(asked(server).split("Τι είναι το πρώτο;")).toHaveLength(2);
    expect(asked(server)).not.toContain("Η κακή απάντηση.");
  });

  it("sends the same words from before that task: the first try is not in the conversation, and stays in the record", async () => {
    const server = await shop.scene([
      says(text("Πρώτα αυτό.")),
      says(text("Η κακή απάντηση.")),
      says(text("Η καλή απάντηση.")),
    ]);
    const one = await fresh();
    await one.desk.submit("Τι είναι το πρώτο;");
    await ended(one, 1);
    await one.desk.submit("Τι είναι το δεύτερο;");
    await ended(one, 2);
    const before = one.desk.sessionId ?? "";
    await one.desk.submit("/retry");
    await until(() => one.desk.task === null && all(one).includes("Η καλή απάντηση."));
    expect(asked(server)).toContain("Τι είναι το πρώτο;");
    expect(asked(server)).toContain("Πρώτα αυτό.");
    expect(asked(server).split("Τι είναι το δεύτερο;")).toHaveLength(2);
    expect(asked(server)).not.toContain("Η κακή απάντηση.");
    expect(one.desk.sessionId).not.toBe(before);
    expect(all(one)).toContain(`/session ${before.slice(0, 20)}`);
    const { runs } = await shop.at.system.call("run.list", { session_id: before, limit: 9 });
    expect(runs).toHaveLength(2);
  });

  it("asks before it brings files back, and then the task begins with them", async () => {
    await shop.scene([
      writes("b.txt", "λάθος\n"),
      says(text("Έγινε.")),
      writes("b.txt", "σωστό\n"),
      says(text("Τώρα έγινε σωστά.")),
    ]);
    const one = await fresh();
    await one.desk.submit("Γράψε το b.txt");
    await ended(one, 1);
    const before = one.desk.sessionId;
    await one.desk.submit("/retry");
    expect(all(one)).toContain("b.txt");
    expect(one.lines.at(-1)).toContain("/retry --yes");
    expect(one.lines.at(-1)).toContain("/retry --keep");
    expect([file("b.txt"), one.desk.sessionId]).toEqual(["λάθος\n", before]);
    await one.desk.submit("/retry --yes");
    await until(() => one.desk.task === null && all(one).includes("Τώρα έγινε σωστά."));
    expect(file("b.txt")).toBe("σωστό\n");
    // The second try has found no file of the first one: `write` makes only new ones.
    expect(one.of("call").at(-1)?.state).toBe("done");
    // What it has changed goes back to the beginning, and not to the first try.
    await one.desk.submit("/rewind --yes");
    expect(isThere("b.txt")).toBe(false);
  });

  it("with --keep the files stay as they are", async () => {
    await shop.scene([
      writes("b.txt", "ένα\n"),
      says(text("Έγινε.")),
      writes("c.txt", "δύο\n"),
      says(text("Και αυτό.")),
    ]);
    const one = await fresh();
    await one.desk.submit("Γράψε");
    await ended(one, 1);
    await one.desk.submit("/retry --keep");
    await until(() => one.desk.task === null && all(one).includes("Και αυτό."));
    expect([file("b.txt"), file("c.txt")]).toEqual(["ένα\n", "δύο\n"]);
  });

  it("is nothing before the first task, and never while one works", async () => {
    await shop.scene([bash("touch x"), says(text("Τέλος."))]);
    const one = await fresh();
    await one.desk.submit("/retry");
    expect(one.lines.at(-1)).toMatch(/no task/);
    const task = one.desk.submit("Φτιάξε το x");
    await one.asks();
    for (const words of ["/retry --keep", "/rewind --yes"]) {
      await one.desk.submit(words);
      expect(one.lines.at(-1)).toContain("/stop");
    }
    await one.desk.submit("/retry --both");
    expect(one.lines.at(-1)).toContain("--both");
    one.answers(false);
    await task;
    expect(isThere("x")).toBe(false);
  });
});
