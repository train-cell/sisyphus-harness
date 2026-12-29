/** A switch that the profile of a model holds back (plan §7.2, §8.1): the person reads which models get it, and why the others do not. */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CAREFUL, readFacts } from "@harness/router";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, replay, says, text } from "../../runtime/test/support/replay.ts";
import { flat } from "./support/team.ts";
import { Workshop } from "./support/workshop.ts";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(closeReplays);
afterAll(() => shop.close());

const SCRIPTS = "tools.code_mode";
interface Held {
  readonly model: string;
  readonly why: string;
}
interface Listed {
  readonly flag_id: string;
  readonly held_back?: readonly Held[];
}

/** Two models of one server. `allowed` is the one whose profile takes scripts. */
async function twoModels(allowed: string | null, version?: string) {
  await shop.scene([says(text("Έτοιμο."))]);
  const { server } = await replay("openai", [says(text("Έτοιμο.")), says(text("Έτοιμο."))]);
  const baseUrl = `${server.url}/v1`;
  const model = { context_window: 128_000, max_output_tokens: 4_096 };
  const models = ["first", "second"].map((id) => ({ id, ...model }));
  const provider = { id: "here", dialect: "openai", base_url: baseUrl, models };
  shop.models({ default: "here/first", providers: [provider] });
  const folder = join(shop.at.home, "profiles");
  mkdirSync(folder, { recursive: true });
  const facts = await readFacts(
    { provider: "here", baseUrl, modelId: allowed ?? "first" },
    AbortSignal.timeout(5_000),
  );
  const profile = {
    ...{ profile_id: "mine", model_id: allowed ?? "nobody", status: "unverified" },
    ...{ model_version: version ?? facts.version, updated_at: "2026-12-23T10:00:00Z" },
    settings: { ...CAREFUL, code_mode: true },
  };
  writeFileSync(join(folder, "a.json"), JSON.stringify(profile));
  return { server, version: facts.version };
}

const set = (...words: string[]) => shop.cli(["flags", "set", ...words]);
const listed = async (flag_id: string) =>
  ((await shop.cli(["flags", flag_id, "--json"])).json() as { flags: Listed[] }).flags.find(
    (one) => one.flag_id === flag_id,
  );

describe("a switch that a profile holds back", () => {
  it("says which models get it and why the others do not, and a run agrees", async () => {
    const { server } = await twoModels("second");
    const done = await set(SCRIPTS, "on");
    expect(done.exit, flat(done)).toBe(0);
    expect(done.out).toContain("here/second gets it");
    expect(done.out).toMatch(/here\/first does not get it: nobody has measured it/u);
    expect(done.out).toContain('"code_mode": true');
    expect(done.out).not.toContain("is on for every model");
    for (const [name, has] of [
      ["here/first", false],
      ["here/second", true],
    ] as const) {
      const before = server.player.requests.length;
      expect((await shop.cli(["run", "Κοίτα", "--model", name])).exit).toBe(0);
      const tools = server.player.requests[before]?.request.tools.map((tool) => tool.name) ?? [];
      expect([name, tools.includes("code")]).toEqual([name, has]);
    }
    expect((await set(SCRIPTS, "off")).out).toContain(`${SCRIPTS} is off for every model`);
  });

  it("stands in the list as long as the switch is on, and names each model in --json", async () => {
    await twoModels("second");
    expect((await listed(SCRIPTS))?.held_back).toEqual([]);
    const now = (await set(SCRIPTS, "on", "--json")).json() as {
      held_back: Held[];
      value: unknown;
    };
    expect(now.held_back.map(({ model }) => model)).toEqual(["here/first"]);
    expect((await listed(SCRIPTS))?.held_back?.map(({ model }) => model)).toEqual(["here/first"]);
    const words = await shop.cli(["flags", SCRIPTS]);
    expect(words.out).toMatch(/not for here\/first/u);
    expect(words.out).not.toMatch(/not for here\/second/u);
    await set(SCRIPTS, "off");
  });

  it("is said for one model, too, and says when the profile belongs to another version of it", async () => {
    const { version } = await twoModels("first", "another-version");
    await set(SCRIPTS, "on");
    const done = await set(SCRIPTS, "on", "--model", "first");
    expect(done.out).toContain("belongs to another version");
    expect(done.out).toContain(version);
    expect(done.out).not.toContain("second");
    await set(SCRIPTS, "off");
    expect((await listed(SCRIPTS))?.held_back?.map(({ model }) => model)).toEqual(["here/first"]);
    await set(SCRIPTS, "off", "--model", "first");
  });

  it("takes a model by the name that every other command takes, and says when no model has the name", async () => {
    await twoModels("second");
    // A line of its own stays, so this is a switch that no other test here looks at.
    const id = "tools.note";
    const lines = async () => {
      const { flags } = (await shop.cli(["flags", id, "--json"])).json() as {
        flags: { models: Record<string, unknown> }[];
      };
      return flags[0]?.models;
    };
    const whole = await set(id, "on", "--model", "here/first");
    expect(whole.out).toContain(`✓ ${id} is on for first, from the next run on`);
    expect(whole.err).toBe("");
    expect(await lines()).toEqual({ first: true });
    await set(id, "off", "--model", "first");
    expect(await lines()).toEqual({ first: false });
    // A model can come later, so the line is kept; but nobody takes it for one that works.
    const unknown = await set(id, "on", "--model", "MODEL");
    expect(unknown.exit).toBe(0);
    expect(unknown.err).toContain('no model that is set up has the name "MODEL"');
    expect(unknown.err).toContain("here/first, here/second");
    await set(id, "off", "--model", "MODEL");
  });

  it("says that a line counts at every provider that has a model of this name", async () => {
    const limits = { context_window: 128_000, max_output_tokens: 4_096 };
    const at = (id: string, ...names: string[]) => ({
      ...{ id, dialect: "openai", base_url: "http://127.0.0.1:9/v1" },
      models: names.map((name) => ({ id: name, ...limits })),
    });
    shop.models({
      default: "near/same",
      providers: [at("near", "same", "other"), at("far", "same")],
    });
    const both = await set("tools.note", "on", "--model", "near/same");
    expect(both.exit, flat(both)).toBe(0);
    expect(both.out).toContain("It counts for each of them: near/same, far/same");
    const alone = await set("tools.note", "on", "--model", "near/other");
    expect(alone.out).toContain("is on for other, from the next run on");
    expect(alone.out).not.toContain("It counts for each of them");
    for (const name of ["same", "other"]) await set("tools.note", "off", "--model", name);
  });

  it("names a model that keeps a line of its own, for every switch", async () => {
    await twoModels("second");
    await set(SCRIPTS, "off", "--model", "second");
    const done = await set(SCRIPTS, "on");
    expect(done.out).toContain("second keeps its own line: off");
    expect(done.out).not.toContain("here/second gets it");
    await set("tools.steps", "off", "--model", "first");
    const steps = await set("tools.steps", "on");
    expect(steps.out).toContain("first keeps its own line: off");
    for (const [name, model] of [
      [SCRIPTS, "first"],
      [SCRIPTS, "second"],
      ["tools.steps", "first"],
    ] as const)
      await set(name, "on", "--model", model);
    expect((await set(SCRIPTS, "on")).out).not.toContain("keeps its own line");
    for (const name of [SCRIPTS, "tools.steps"]) await set(name, "off");
  });

  it("does not take a silent server for one that has another version", async () => {
    const { server } = await twoModels("second", "said-when-it-answers");
    await server.close();
    const done = await set(SCRIPTS, "on", "--model", "second");
    expect(done.exit, flat(done)).toBe(0);
    expect(done.out).toMatch(/here\/second does not get it: its server does not answer now/u);
    await set(SCRIPTS, "off", "--model", "second");
  });

  it("says nothing of it for a switch that no profile holds back", async () => {
    await twoModels(null);
    const done = await set("tools.steps", "on");
    expect(done.out.trim()).toBe("✓ tools.steps is on for every model, from the next run on");
    expect((await listed("tools.steps"))?.held_back).toEqual([]);
    await set("tools.steps", "off");
  });
});
