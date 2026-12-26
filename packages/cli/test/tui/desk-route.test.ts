/** The desk and the choice of a model: who does a task is said, another model can go on with it, and a waiting task is decided like any other. */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { type NamedServer, nameServer } from "../support/named-server.ts";
import { down, many, twoModels } from "../support/two-models.ts";
import { Workshop, writes } from "../support/workshop.ts";
import { Opened } from "./support/desk.ts";

const [SMALL, LARGE] = ["small/replay-model", "large/replay-model"];
let shop: Workshop;
const open: Opened[] = [];
const servers: NamedServer[] = [];
beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(async () => {
  for (const { desk, kernel } of open.splice(0)) {
    await desk.close(5_000);
    await kernel.close();
  }
  for (const server of servers.splice(0)) await server.close();
  await closeReplays();
});
afterAll(() => shop.close());

async function opened(): Promise<Opened> {
  const one = new Opened(shop);
  open.push(one);
  await one.desk.open();
  return one;
}
const runsOf = async (session_id: string | null) =>
  (await shop.at.system.call("run.list", { session_id: session_id ?? "", limit: 9 })).runs;
const routesOf = async (run_id = "") =>
  (await shop.at.system.call("route.list", { run_id, limit: 9 })).items.map(
    ({ decision }) => decision,
  );
const contractOf = async (run_id = "") =>
  (await shop.at.system.call("run.get", { run_id })).contract;

describe("a task that another model takes over", () => {
  const notice = `small/replay-model is overloaded. The work goes on with ${LARGE}`;

  it("is one task on the screen, and the next one gets all the limits again", async () => {
    await twoModels(
      shop,
      // It is down for one request and the two repeats of it.
      [writes("b.txt", "δύο\n"), ...many(down(), 3), says(text("Εδώ είμαι πάλι."))],
      [says(text("Το b.txt υπάρχει."))],
    );
    const at = await opened();
    await at.desk.submit("/prefer economy");
    await at.desk.submit("/mode accept-edits");
    await at.desk.submit("/budget --max-tokens 40000");
    await at.desk.submit("Γράψε το b.txt");
    const { lines } = at;
    expect(lines).toContainEqual(expect.stringMatching(new RegExp(`^note: ${SMALL}: .*At most`)));
    // The goal stands there once, then the end of the first run, who goes on, and the end of the task.
    const kept = lines.filter((line) => /^(goal|receipt|text)|goes on with/.test(line));
    expect(kept).toEqual([
      "goal: Γράψε το b.txt",
      "receipt: failed",
      `note: ${notice}`,
      "text: Το b.txt υπάρχει.",
      "receipt: succeeded",
    ]);
    expect(at.desk.place?.model).toBe(LARGE);

    await at.desk.submit("Και μετά;");
    const [last, second, first] = await runsOf(at.desk.sessionId);
    expect(second?.parent_run_id).toBe(first?.run_id);
    expect((await contractOf(second?.run_id)).caps.max_tokens).toBeLessThan(40_000);
    expect((await contractOf(last?.run_id)).caps.max_tokens).toBe(40_000);

    // Whoever opens the conversation again, or follows it from another place, sees the same.
    const later = await opened();
    await later.desk.goTo(at.desk.sessionId ?? "");
    expect(later.lines.filter((line) => line.includes("goes on with"))).toEqual([
      `note: ${notice}`,
    ]);
    expect(later.desk.caps.max_tokens).toBe(40_000);
    const beside = await opened();
    await beside.desk.follow(first?.run_id ?? "");
    expect(beside.lines.filter((line) => /^(goal|receipt)|goes on with/.test(line))).toEqual([
      "goal: Γράψε το b.txt",
      "receipt: failed",
      `note: ${notice}`,
      "receipt: succeeded",
    ]);
  });
});

describe("a task that waited", () => {
  it("is decided like any other, and the record says who does it and why", async () => {
    await twoModels(shop, [says(text("Ένα.")), says(text("Δύο."))], []);
    const at = await opened();
    await at.desk.submit("Πρώτο;");
    await at.desk.submit("/prefer thorough");
    await at.desk.queue("Δεύτερο;");
    expect(at.lines.at(-1)).toBe("receipt: succeeded");
    const [second, first] = await runsOf(at.desk.sessionId);
    const [before] = await routesOf(first?.run_id);
    const [route] = await routesOf(second?.run_id);
    expect([before?.preference, route?.preference]).toEqual(["balanced", "thorough"]);
    expect(route?.eligible).toHaveLength(2);
    expect(at.lines.filter((line) => line.startsWith(`note: ${SMALL}: `))).toHaveLength(2);
  });

  it("says which key is missing when its model needs one now", async () => {
    const replay = await shop.scene([says(text("Ένα.")), says(text("Κανείς δεν ρωτά."))]);
    const provider = { id: "here", dialect: "openai", base_url: `${replay.url}/v1` };
    const models = [{ id: "replay-model", context_window: 128_000 }];
    const file = { default: "here/replay-model", providers: [{ ...provider, models }] };
    shop.models(file);
    const at = await opened();
    await at.desk.submit("Πρώτο;");
    shop.models({ ...file, providers: [{ ...provider, models, secret: "no-such-key" }] });
    await at.desk.submit("/queue Δεύτερο;");
    expect(at.lines).toContainEqual(expect.stringContaining("key set no-such-key"));
    expect(replay.player.requests).toHaveLength(1);
  });

  it("waits on when its model is another version now, until the person has named it", async () => {
    const replay = await shop.scene([says(text("Ένα.")), says(text("Δύο."))]);
    const named = await nameServer(replay, "qwen3:8b");
    servers.push(named);
    const provider = { id: "here", dialect: "openai", base_url: `${named.url}/v1` };
    const model = { id: "qwen3:8b", context_window: 128_000 };
    shop.models({ default: "here/qwen3:8b", providers: [{ ...provider, models: [model] }] });
    const at = await opened();
    await at.desk.submit("Πρώτο;");
    named.digest = "b".repeat(64);
    await at.desk.submit("/queue Δεύτερο;");
    expect(at.lines.at(-1)).toMatch(/is another version now.*The message waits.*\/model here/);
    expect(replay.player.requests).toHaveLength(1);
    await at.desk.submit("/model here/qwen3:8b");
    await at.desk.submit("/next");
    expect(at.lines.at(-1)).toBe("receipt: succeeded");
    expect(replay.player.requests).toHaveLength(2);
  });
});

describe("/prefer", () => {
  it("says the way of the settings, takes another one, and refuses a word that means nothing", async () => {
    await twoModels(shop, [], [], { routing: { prefer: "economy" } });
    const at = await opened();
    await at.desk.submit("/prefer");
    await at.desk.submit("/prefer thorough");
    await at.desk.submit("/prefer cheap");
    expect(at.lines).toEqual([
      "note: the next tasks are done as cheaply as possible",
      "note: the next tasks are done with more checks",
      expect.stringContaining("economy, balanced, thorough"),
    ]);
    expect(at.desk.caps.max_tokens).toBeGreaterThan(1_000_000);
  });
});
