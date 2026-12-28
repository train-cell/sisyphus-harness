/** Esc before anything has come back (plan §7.6): the words stand in the line again, to be changed. Nothing is sent by itself. */
import { SessionTrees } from "@harness/runtime";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { Thinking } from "../support/two-models.ts";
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

/** A model that says nothing until the test lets it. */
async function opened(...turns: unknown[]) {
  const model = new Thinking();
  const server = await shop.scene(turns, { sleep: model.sleep });
  const at = new Opened(shop);
  open.push(at);
  await at.desk.open();
  const asked = (count: number) => until(() => server.player.requests.length === count);
  return { at, model, server, asked };
}
/** The model waits before these words. */
const late = (words: string) => text(words, 1);
const BACK = "your words stand in the line again";

describe("Esc before the first word of the model", () => {
  it("gives the words back to be changed, with the condition of the task, and sends nothing by itself", async () => {
    const { at, server, asked } = await opened(says(late("Ναι.")), says(late("Όχι.")));
    await at.desk.submit("/until a.txt υπάρχει");
    const works = at.desk.submit("Διόρθωσε το λάθς");
    await asked(1);
    expect(at.desk.stop()).toBe("stops");
    await works;
    expect(at.givenBack).toEqual(["Διόρθωσε το λάθς"]);
    expect(at.desk.choices.until).toBe("a.txt υπάρχει");
    expect(at.lines.join("\n")).toContain(BACK);
    expect(server.player.requests).toHaveLength(1);
    expect(at.desk.task).toBeNull();
  });

  it("gives none back when the model has begun to answer, or has used a tool", async () => {
    const { at, asked } = await opened(
      says(text("Ξεκινώ"), late(" τώρα.")),
      bash("cat a.txt"),
      says(late("Α.")),
    );
    const works = at.desk.submit("Πρώτο");
    await until(() => at.lines.includes("text: Ξεκινώ"));
    at.desk.stop();
    await works;
    const second = at.desk.submit("Δεύτερο");
    await asked(3);
    at.desk.stop();
    await second;
    expect(at.givenBack).toEqual([]);
    expect(at.lines.join("\n")).not.toContain(BACK);
  });

  it("gives none back that nobody has typed now, such as a task that waited", async () => {
    const { at, model, asked } = await opened(says(late("Ένα.")), says(late("Δύο.")));
    const works = at.desk.submit("Πρώτο");
    await asked(1);
    await at.desk.queue("Μετά");
    model.goOn();
    await asked(2);
    at.desk.stop();
    await works;
    expect(at.givenBack).toEqual([]);
  });

  it("sends the changed words as the next task of the same conversation", async () => {
    const { at, model, server, asked } = await opened(says(late("Ναι.")), says(late("Έγινε.")));
    const works = at.desk.submit("Διόρθωσε το λάθς");
    await asked(1);
    at.desk.stop();
    await works;
    const { sessionId } = at.desk;
    const again = at.desk.submit("Διόρθωσε το λάθος");
    await asked(2);
    // The first request that waits is the one that was stopped.
    model.goOn();
    model.goOn();
    await again;
    expect(at.desk.sessionId).toBe(sessionId);
    expect(at.lines).toContain("text: Έγινε.");
    const sent = JSON.stringify(server.player.requests[1]?.request);
    expect(sent).toContain("Διόρθωσε το λάθος");
    expect(sent).not.toContain("λάθς");
    // The context of the turn is kept under a number of its own, so the person can go back to it.
    expect(at.lines.join("\n")).not.toContain("cannot be gone back to");
  });

  it("goes on after the task before, however often words were taken back", async () => {
    const { at, model, server, asked } = await opened(
      says(text("Πρώτη απάντηση.")),
      says(late("Α.")),
      says(late("Β.")),
      says(late("Τέλος.")),
    );
    await at.desk.submit("Η πρώτη δουλειά");
    for (const [at_, words] of ["ένα λάθος", "άλλο λάθος"].entries()) {
      const works = at.desk.submit(words);
      await asked(2 + at_);
      at.desk.stop();
      await works;
    }
    const works = at.desk.submit("το σωστό");
    await asked(4);
    for (let times = 0; times < 3; times += 1) model.goOn();
    await works;
    const sent = JSON.stringify(server.player.requests[3]?.request);
    expect(
      ["Η πρώτη δουλειά", "Πρώτη απάντηση.", "το σωστό"].map((one) => sent.includes(one)),
    ).toEqual([true, true, true]);
    expect(sent).not.toMatch(/ένα λάθος|άλλο λάθος/);
    expect(at.lines.join("\n")).not.toContain("cannot be gone back to");
    // Nothing is gone from the record: what was taken back is a branch beside the way.
    const { nodes } = await new SessionTrees(shop.at.system).read(at.desk.sessionId ?? "");
    expect(nodes.filter(({ entry }) => entry.role === "user")).toHaveLength(4);
  });
});
