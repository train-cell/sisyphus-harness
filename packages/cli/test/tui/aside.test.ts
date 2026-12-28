/** `/aside`: a question beside the task. It reads the conversation and leaves nothing in it. Real kernel and runs, and the model is played. */
import { existsSync } from "node:fs";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import type { Conversations } from "../../src/show/standing.ts";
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
const ended = (one: Opened, count: number) =>
  until(() => one.desk.task === null && one.of("receipt").length === count);
type Scene = Awaited<ReturnType<Workshop["scene"]>>;
const asked = ({ player }: Scene, at: number) => {
  const request = player.requests.at(at)?.request;
  return {
    words: (request?.messages ?? []).map((one) => one.text).join("\n"),
    tools: request?.tools ?? [],
  };
};
const paged = (one: Opened) => one.of("page").at(-1);
const listed = async () =>
  ((await shop.cli(["sessions", "--json"])).json() as Conversations).sessions;

describe("/aside", () => {
  it("is answered out of the conversation without a tool, and the conversation goes on without it", async () => {
    const server = await shop.scene([
      says(text("Το πρώτο είναι το α.")),
      says(text("Στο πλάι: ναι.")),
      says(text("Το δεύτερο είναι το β.")),
      says(text("Στο πλάι: τίποτα.")),
      says(text("Το τρίτο είναι το γ.")),
    ]);
    const one = await fresh();
    await one.desk.submit("Ποιο είναι το πρώτο;");
    await ended(one, 1);
    const here = one.desk.sessionId ?? "";
    await one.desk.submit("/aside Ήταν όντως το α;");
    expect(paged(one)).toMatchObject({ title: "aside: Ήταν όντως το α;" });
    expect(paged(one)?.text).toContain("Στο πλάι: ναι.");
    expect(asked(server, 1).words).toContain("Το πρώτο είναι το α.");
    expect(asked(server, 1).tools).toEqual([]);
    // It is neither the task on the screen nor a conversation of the list.
    expect([one.of("receipt").length, one.desk.sessionId]).toEqual([1, here]);
    expect(one.lines.filter((line) => line.includes("At most"))).toHaveLength(1);
    expect((await listed()).map(({ session_id }) => session_id)).toEqual([here]);
    const { out } = await shop.cli(["sessions", "export", "last"]);
    expect(out).toContain("Ποιο είναι το πρώτο;");
    expect(out).not.toContain("όντως");
    await one.desk.submit("Ποιο είναι το δεύτερο;");
    await ended(one, 2);
    expect(asked(server, 2).words).not.toContain("Στο πλάι");
    expect(asked(server, 2).words).not.toContain("όντως");
    // The last conversation of the project is still this one.
    await one.desk.submit("/aside Και μετά;");
    const next = await shop.cli(["run", "--continue", "Ποιο είναι το τρίτο;", "--json"]);
    expect(next.exit, next.err).toBe(0);
    const { runs } = await shop.at.system.call("run.list", { session_id: here, limit: 9 });
    expect(runs.map(({ goal }) => goal)).toEqual([
      "Ποιο είναι το τρίτο;",
      "Ποιο είναι το δεύτερο;",
      "Ποιο είναι το πρώτο;",
    ]);
  });

  it("is answered while a task works or asks, and the task goes on as if nobody had asked", async () => {
    const server = await shop.scene([
      bash("touch x"),
      says(text("Γιατί το ζήτησες.")),
      says(text("Έγινε.")),
    ]);
    const one = await fresh();
    const task = one.desk.submit("Φτιάξε το x");
    await one.asks();
    await one.desk.submit("/aside Γιατί το κάνεις;");
    expect(paged(one)?.text).toContain("Γιατί το ζήτησες.");
    expect(existsSync(shop.inProject("x"))).toBe(false);
    one.answers(true);
    await task;
    expect(existsSync(shop.inProject("x"))).toBe(true);
    expect(one.of("receipt")).toHaveLength(1);
    expect(asked(server, 2).words).not.toContain("Γιατί το κάνεις;");
  });

  it("needs a conversation and words, and says why there is no answer", async () => {
    await shop.scene([says(text("Ένα."))]);
    const one = await fresh();
    await one.desk.submit("/aside Τι;");
    expect(one.lines.at(-1)).toMatch(/no conversation|first task/);
    await one.desk.submit("Πες ένα");
    await ended(one, 1);
    await one.desk.submit("/aside");
    expect(one.lines.at(-1)).toContain("/aside WORDS");
    // The played model has nothing more to say, and its server refuses.
    await one.desk.submit("/aside Τι;");
    expect(one.of("page").some(({ title }) => title.startsWith("aside"))).toBe(false);
    expect(one.of("note").at(-1)).toMatchObject({
      ...{ tone: "warn", text: expect.stringMatching(/there is no answer/) },
    });
    expect(one.desk.task).toBeNull();
  });
});
