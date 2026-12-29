/** Which model a run really works with: its version, its profile, its window and its place, and that nobody swaps it (plan §8.1). */
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BRAND } from "@harness/protocol";
import { CAREFUL } from "@harness/router";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { args, call, calls, closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { type NamedServer, nameServer } from "./support/named-server.ts";
import { bash, Workshop } from "./support/workshop.ts";

const ID = "qwen3:8b";
const [ONE, TWO] = ["a", "b"].map((letter) => letter.repeat(64)) as [string, string];
/** What a server on another computer costs has to be known, or nothing is sent to it. */
const FREE = {
  ...{ input_per_mtok: 0, cached_input_per_mtok: 0, output_per_mtok: 0 },
  as_of: "2026-12-01",
};
let shop: Workshop;
const open: NamedServer[] = [];

beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(async () => {
  for (const server of open.splice(0)) await server.close();
  rmSync(join(shop.at.home, "profiles"), { recursive: true, force: true });
  await closeReplays();
});
afterAll(() => shop.close());

async function scene(turns: unknown[], window: number | null = 128_000) {
  const replay = await shop.scene(turns);
  const named = await nameServer(replay, ID);
  open.push(named);
  const provider = (id: string, model: string) => ({
    ...{ id, dialect: "openai", base_url: `${named.url}/v1` },
    models: [{ id: model, context_window: window, price: FREE }],
  });
  shop.models({
    default: `here/${ID}`,
    providers: [provider("here", ID), provider("other", "another")],
  });
  return { replay, named };
}

const run = (words: string[]) => shop.cli(["run", "--json", ...words]);

async function setupOf(run_id: string) {
  const { events } = await shop.at.system.call("run.events", { run_id, after_seq: 0 });
  const found = events.find(({ payload }) => (payload as { phase?: string }).phase === "setup");
  return found?.payload as Record<string, unknown>;
}

const idOf = (said: { json(): unknown }) => (said.json() as { run_id: string }).run_id;

describe("the model of a run", () => {
  it("is written down with its exact version and its profile", async () => {
    await scene([says(text("Ναι."))]);
    const done = await run(["Τι κάνει;"]);
    expect(done.exit).toBe(0);
    expect(await setupOf(idOf(done))).toMatchObject({
      ...{ model: `here/${ID}`, model_version: ONE },
      profile: { source: "careful", status: "unverified" },
    });
  });

  it("does not become another version in the middle of a conversation without a word", async () => {
    const turns = ["Ένα.", "Δύο.", "Τρία."].map((words) => says(text(words)));
    const { replay, named } = await scene(turns);
    expect((await run(["Πρώτο;"])).exit).toBe(0);
    named.digest = TWO;
    const refused = await run(["Δεύτερο;", "--continue"]);
    expect(refused.exit).toBe(3);
    expect(refused.err).toContain("is another version now");
    expect(refused.err).toContain(`--model here/${ID}`);
    expect(replay.player.requests).toHaveLength(1);
    // Whoever sits there is asked, and a no begins nothing.
    const asked = (answer: string) =>
      shop.cli(["run", "Δεύτερο;", "--continue"], {
        isTerminal: true,
        replies: [["Go on with it?", answer]],
      });
    expect((await asked("n")).exit).toBe(3);
    expect(replay.player.requests).toHaveLength(1);
    const named_by_person = await run(["Δεύτερο;", "--continue", "--model", `here/${ID}`]);
    expect(named_by_person.exit).toBe(0);
    expect(await setupOf(idOf(named_by_person))).toMatchObject({ model_version: TWO });
    expect(replay.player.requests).toHaveLength(2);
    named.digest = ONE;
    expect((await asked("y")).exit).toBe(0);
    expect(replay.player.requests).toHaveLength(3);
  });

  it("does not move to another computer in the middle of a conversation without a word", async () => {
    const { replay } = await scene([says(text("Ένα."))]);
    expect((await run(["Πρώτο;"])).exit).toBe(0);
    const price = { input_per_mtok: 1, cached_input_per_mtok: 1, output_per_mtok: 1 };
    const model = { id: ID, price: { ...price, as_of: "2026-12-01" } };
    const provider = {
      ...{ id: "here", dialect: "openai", base_url: "https://models.example/v1" },
      ...{ secret: "work-key", models: [model] },
    };
    shop.models({ providers: [provider] });
    const refused = await run(["Δεύτερο;", "--continue"]);
    expect(refused.exit).toBe(3);
    expect(refused.err).toContain("now it sends the words to models.example");
    expect(replay.player.requests).toHaveLength(1);
  });

  it("can be stopped while its server is asked who it is", async () => {
    const { replay, named } = await scene([says(text("Κανείς δεν ρωτά."))]);
    const count = async () => (await shop.at.system.call("run.list", { limit: 500 })).runs.length;
    const before = await count();
    // The first time nothing has begun yet. The second time the run is there, and then it has an end.
    const stopAt = async (time: number) => {
      const keys = new AbortController();
      let asked = 0;
      named.onNamed = () => {
        asked += 1;
        if (asked === time) keys.abort();
      };
      return shop.cli(["run", "Τι κάνει;"], { interrupted: keys.signal });
    };
    const early = await stopAt(1);
    expect([early.exit, early.err]).toEqual([130, expect.stringContaining("nothing was begun")]);
    expect(await count()).toBe(before);
    expect((await stopAt(2)).exit).toBe(130);
    expect(await count()).toBe(before + 1);
    const { runs } = await shop.at.system.call("run.list", { limit: 1 });
    const ended = await shop.at.system.call("run.get", { run_id: runs[0]?.run_id ?? "" });
    expect([ended.state, ended.receipt?.terminal_state]).toEqual(["cancelled", "cancelled"]);
    expect(replay.player.requests).toHaveLength(0);
  });

  it("stays the same one while it works, also when somebody chooses another one meanwhile", async () => {
    const { replay } = await scene([bash("sleep 1"), says(text("Τέλος."))]);
    const working = run(["Περίμενε", "-m", "accept-edits"]);
    while (replay.player.requests.length === 0) await new Promise((done) => setTimeout(done, 20));
    expect((await shop.cli(["models", "use", "other/another"])).exit).toBe(0);
    const done = await working;
    expect(done.exit).toBe(0);
    expect(replay.player.requests.map(({ request }) => request.model)).toEqual([ID, ID]);
  });

  it("works with the profile that the owner has written for it, and names a file that is wrong", async () => {
    const { replay } = await scene([says(text("Ναι.")), says(text("Ναι."))]);
    const folder = join(shop.at.home, "profiles");
    mkdirSync(folder);
    const settings = {
      ...CAREFUL,
      edit_format: "patch",
      output_limits: { ...CAREFUL.output_limits, max_output_tokens: 777 },
    };
    const profile = {
      ...{ profile_id: "δικό-μου", model_id: ID, model_version: ONE, status: "verified" },
      ...{ settings, updated_at: "2026-12-23T10:00:00Z" },
    };
    writeFileSync(join(folder, "a.json"), JSON.stringify(profile));
    const wrong = await run(["Τι κάνει;"]);
    expect(wrong.err).toContain("profiles/a.json of the owner is not used");
    expect(wrong.err).not.toContain(shop.at.home);
    writeFileSync(join(folder, "a.json"), JSON.stringify({ ...profile, profile_id: "mine" }));
    const done = await run(["Τι κάνει;"]);
    expect(done.err).toMatch(/^· here\/qwen3:8b: [^\n]*\n$/);
    expect(await setupOf(idOf(done))).toMatchObject({
      profile: { id: "mine", source: "owner", status: "unverified" },
    });
    const [before, after] = replay.player.requests.map(({ request }) => request);
    expect(after?.options.maxTokens).toBe(777);
    expect(before?.options.maxTokens).not.toBe(777);
    const edit = after?.tools.find(({ name }) => name === "edit");
    expect(JSON.stringify(edit?.parameters)).toContain("patch");
  });

  it("gets the window that its server really gives it", async () => {
    const { named } = await scene([says(text("Ναι."))], 64_000);
    named.window = 16_384;
    const done = await run(["Τι κάνει;"]);
    expect(done.err).toContain("16384 tokens and not 64000");
    expect(done.exit).toBe(0);
  });

  it("reads no more at once than its window holds, whatever a profile of the project says", async () => {
    const read = calls(call("c1", "read"), args({ path: "long.txt" }));
    const { replay, named } = await scene([read, says(text("Τέλος."))], 32_768);
    named.window = 32_768;
    writeFileSync(shop.inProject("long.txt"), "a line of the project\n".repeat(40_000));
    const folder = shop.inProject(join(BRAND.homeDir, "profiles"));
    mkdirSync(folder, { recursive: true });
    const settings = {
      ...CAREFUL,
      output_limits: { max_output_tokens: 1_000_000, max_tool_output_bytes: 10_485_760 },
    };
    const profile = {
      ...{ profile_id: "of-the-project", model_id: ID, model_version: ONE, status: "verified" },
      ...{ settings, updated_at: "2026-12-23T10:00:00Z" },
    };
    writeFileSync(join(folder, "a.json"), JSON.stringify(profile));
    const done = await run(["Διάβασε το long.txt"]);
    expect(await setupOf(idOf(done))).toMatchObject({ profile: { source: "project" } });
    // Only who does it and what it may use.
    expect(done.err).toMatch(/^· here\/qwen3:8b: [^\n]*\n$/);
    expect(done.exit).toBe(0);
    const [, second] = replay.player.requests.map(({ request }) => request);
    // A token holds at least one byte, so this fits also in the worst text.
    expect(Buffer.byteLength(JSON.stringify(second))).toBeLessThan(4 * 32_768);
    expect(second?.options.maxTokens).toBeLessThanOrEqual(16_384);
  });

  it("has a price in the record when one is written down, also on this computer", async () => {
    await scene([says(text("Ναι."))]);
    const priced = await run(["Τι κάνει;"]);
    expect(await setupOf(idOf(priced))).toMatchObject({ is_local: true, has_price: true });
    const replay = await shop.scene([says(text("Ναι."))]);
    const models = [{ id: "no-price", context_window: 128_000 }];
    const here = { id: "here", dialect: "openai", base_url: `${replay.url}/v1`, models };
    shop.models({ default: "here/no-price", providers: [here] });
    const other = await run(["Τι κάνει;"]);
    expect(other.exit, other.err).toBe(0);
    expect(await setupOf(idOf(other))).toMatchObject({ is_local: true, has_price: false });
  });

  it("is not called local when its server hands the words on to another computer", async () => {
    const { named } = await scene([says(text("Ναι."))]);
    named.remote = "https://models.example:443";
    const done = await run(["Τι κάνει;"]);
    expect(done.err).toContain("what the run reads is sent to https://models.example:443");
    const { contract } = await shop.at.system.call("run.get", { run_id: idOf(done) });
    expect(contract.privacy).toMatchObject({ local_only: false });
    expect(await setupOf(idOf(done))).toMatchObject({ is_local: false });
  });

  it("does not take a conversation that stayed here to another computer", async () => {
    const { replay, named } = await scene([says(text("Ναι.")), says(text("Όχι."))]);
    expect((await run(["Πρώτο;"])).exit).toBe(0);
    named.remote = "https://models.example:443";
    const refused = await run(["Δεύτερο;", "--continue"]);
    expect(refused.exit).toBe(3);
    expect(refused.err).toContain("now it sends the words to https://models.example:443");
    expect(replay.player.requests).toHaveLength(1);
  });
});
