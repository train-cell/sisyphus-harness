/** `/recap` and `/warnings` (plan M1.9, §14): a recap of the conversation beside the task in at most ten lines, and the warnings of this conversation once more. Real kernel and runs, and the model is played. */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import type { Conversations } from "../../src/show/standing.ts";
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
const paged = (one: Opened, title: string) =>
  one.of("page").findLast((page) => page.title === title);
const listed = async () =>
  ((await shop.cli(["sessions", "--json"])).json() as Conversations).sessions;

describe("/recap", () => {
  it("answers in at most ten lines, beside the task, and changes nothing in the conversation", async () => {
    const twelve = Array.from({ length: 12 }, (_, at) => `Γραμμή ${at + 1}.`).join("\n");
    const server = await shop.scene([says(text("Το πρώτο είναι το α.")), says(text(twelve))]);
    const one = await fresh();
    await one.desk.submit("Ποιο είναι το πρώτο;");
    await ended(one, 1);
    const here = one.desk.sessionId ?? "";
    await one.desk.submit("/recap");
    const page = paged(one, "recap");
    expect(page).toBeDefined();
    const shown = (page?.text ?? "").split("\n");
    expect(shown).toHaveLength(10);
    expect(shown.at(-1)).toBe("Γραμμή 10.");
    expect(asked(server, 1).words).toContain("at most 10 lines");
    expect(asked(server, 1).tools).toEqual([]);
    // It is neither the task on the screen nor a conversation of the list, and the next task goes on as before.
    expect([one.of("receipt").length, one.desk.sessionId]).toEqual([1, here]);
    expect((await listed()).map(({ session_id }) => session_id)).toEqual([here]);
  });

  it("needs a conversation first, and says so", async () => {
    await shop.scene([says(text("Ένα."))]);
    const one = await fresh();
    await one.desk.submit("/recap");
    expect(one.lines.at(-1)).toMatch(/no conversation|first task/);
    expect(one.of("page")).toHaveLength(0);
  });
});

describe("/warnings", () => {
  it("says when this conversation has no warning, and shows the warnings of it once more", async () => {
    await shop.scene([says(text("Ένα."))]);
    const one = await fresh();
    await one.desk.submit("/warnings");
    expect(one.lines.at(-1)).toContain("no warning");
    await one.desk.submit("Πες ένα");
    await ended(one, 1);
    // The played model has nothing more to say, so the question beside the task gets no answer: that is a warning.
    await one.desk.submit("/aside Τι;");
    await one.desk.submit("/warnings");
    const page = paged(one, "warnings");
    expect(page?.text).toContain("there is no answer");
    expect(one.desk.task).toBeNull();
  });
});
