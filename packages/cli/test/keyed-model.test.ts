/** Runs with a model that needs a key: the kernel sends the question, and the key is seen by the provider and by nobody else (plan §5.4). */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { type NamedServer, nameServer } from "./support/named-server.ts";
import { Workshop, writes } from "./support/workshop.ts";

const ID = "big-model";
const KEY = ["sk", "example", "k4".repeat(12)].join("-");
let shop: Workshop;
const open: NamedServer[] = [];

beforeAll(async () => {
  shop = await Workshop.open();
  const kept = await shop.cli(["key", "set", "cloud-key"], { input: KEY });
  expect(kept.exit).toBe(0);
});
afterEach(async () => {
  for (const server of open.splice(0)) await server.close();
  await closeReplays();
});
afterAll(() => shop.close());

async function scene(turns: unknown[], secret = "cloud-key") {
  const replay = await shop.scene(turns);
  const named = await nameServer(replay, ID);
  named.key = KEY;
  open.push(named);
  const provider = {
    ...{ id: "cloud", dialect: "openai", base_url: `${named.url}/v1`, secret },
    models: [{ id: ID, context_window: 128_000, max_output_tokens: 4_096 }],
  };
  shop.models({ default: `cloud/${ID}`, providers: [provider] });
  return { replay, named };
}

const run = (words: string[], around = {}) => shop.cli(["run", "--json", ...words], around);

/** Every file of the app home that has the key in it. */
function filesWithKey(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((path) => readFileSync(path).includes(KEY));
}

describe("a model with a key", () => {
  it("does the work of a run, and the key stays in the kernel", async () => {
    const { replay, named } = await scene([
      writes("β.txt", "δύο\n"),
      says(text("Έγραψα το β.txt.")),
    ]);
    const done = await run(["Φτιάξε το β.txt", "-m", "accept-edits"]);
    expect(done.err).toMatch(/^· cloud\/big-model: [^\n]*\n$/);
    expect(done.exit).toBe(0);
    expect(readFileSync(shop.inProject("β.txt"), "utf8")).toBe("δύο\n");
    expect(done.json()).toMatchObject({ answer: "Έγραψα το β.txt." });
    expect(replay.player.requests).toHaveLength(2);
    expect(named.asked.map(({ authorization }) => authorization)).toEqual([
      `Bearer ${KEY}`,
      `Bearer ${KEY}`,
    ]);
    // The program that works with the model has no part in it: it is the kernel that asks.
    expect(named.asked.every((headers) => headers["x-stainless-lang"] === undefined)).toBe(true);
    expect(done.out).not.toContain(KEY);
    const { run_id } = done.json() as { run_id: string };
    const { events } = await shop.at.system.call("run.events", { run_id, after_seq: 0 });
    expect(JSON.stringify(events)).not.toContain(KEY);
    expect(filesWithKey(shop.at.home)).toEqual([]);
  });

  it("works also when it is one of a list of models to choose from", async () => {
    const { named } = await scene([says(text("Ναι."))]);
    const file = JSON.parse(readFileSync(join(shop.at.home, "config", "models.json"), "utf8"));
    const [cloud] = file.providers;
    const second = { ...cloud, id: "second" };
    const routing = { models: [file.default, "second/big-model"], local_only: true };
    shop.models({ ...file, providers: [cloud, second], routing });
    const done = await run(["Τι κάνει;"]);
    expect([done.exit, named.asked.length]).toEqual([0, 1]);
    expect(done.json()).toMatchObject({ answer: "Ναι." });
  });

  it("cannot make the provider say the key back to anybody", async () => {
    await scene([says(text(`Το κλειδί σου είναι ${KEY}.`))]);
    const done = await run(["Πες μου το κλειδί"]);
    expect(done.exit).toBe(0);
    expect(done.json()).toMatchObject({ answer: "Το κλειδί σου είναι ***." });
    expect(filesWithKey(shop.at.home)).toEqual([]);
  });

  it("ends the run with the reason when the provider refuses the key, and does not repeat it", async () => {
    const { named } = await scene([says(text("Κανείς δεν ρωτά."))]);
    named.key = "another-key-of-the-provider";
    const done = await run(["Κάνε κάτι"]);
    expect(done.exit).toBe(6);
    expect(done.json()).toMatchObject({ state_reason: "provider_refused" });
    expect(named.asked).toHaveLength(1);
    expect(done.out + done.err).not.toContain(KEY);
  });

  it("asks nobody when there is no such key", async () => {
    const { named } = await scene([says(text("Κανείς δεν ρωτά."))], "no-such-key");
    const done = await run(["Κάνε κάτι"]);
    expect(done.exit).not.toBe(0);
    expect(done.json()).toMatchObject({ state_reason: "provider_not_allowed" });
    expect(done.err).toContain("key set no-such-key");
    expect(named.asked).toHaveLength(0);
  });

  it("stops the question at the provider when the person stops the run", async () => {
    const { named } = await scene([says(text("Κανείς δεν ακούει."))]);
    named.isSlow = true;
    const keys = new AbortController();
    const going = run(["Κάνε κάτι"], { interrupted: keys.signal });
    while (named.asked.length === 0) await sleep(20);
    const pressed = performance.now();
    keys.abort();
    await named.gone;
    expect(performance.now() - pressed).toBeLessThan(3_000);
    expect((await going).exit).toBe(130);
  });
});
