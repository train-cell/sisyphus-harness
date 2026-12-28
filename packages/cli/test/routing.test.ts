/** What the owner can set about the choice of a model, and what is said when a file or a limit is in the way (plan §8.2, §8.5, H8). */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { modelsIn } from "../src/models/settings.ts";
import { chooseForRun } from "../src/work/route.ts";
import { RULES_FILE, TRIAL_FILE } from "../src/work/rules-file.ts";
import { Workshop } from "./support/workshop.ts";

const NAME = "replay/replay-model";
const RULES = readFileSync(new URL("../../../defaults/router/rules.json", import.meta.url), "utf8");

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(async () => {
  shop.limits({});
  for (const name of [RULES_FILE, TRIAL_FILE])
    rmSync(join(shop.at.home, name), { recursive: true, force: true });
  await closeReplays();
});
afterAll(() => shop.close());

const put = (name: string, content: string) => writeFileSync(join(shop.at.home, name), content);
const routeOf = async () =>
  (await shop.at.system.call("route.list", { limit: 1 })).items[0]?.decision;

describe("the list of models for the choice", () => {
  const file = (routing: unknown, usual: string | null = "one/a") =>
    JSON.stringify({
      default: usual,
      providers: [
        {
          ...{ id: "one", dialect: "openai", base_url: "http://127.0.0.1:9/v1" },
          models: [{ id: "a" }, { id: "b" }],
        },
      ],
      routing,
    });

  it("is open to this computer only, unless its owner says otherwise", () => {
    expect(modelsIn(file({ models: ["one/a", "one/b"] })).routing).toEqual({
      models: ["one/a", "one/b"],
      local_only: true,
      prefer: "balanced",
      planner: null,
      reviewer: null,
      advisor: null,
    });
    expect(modelsIn(file({ models: ["one/a"], planner: "one/b" })).routing?.planner).toBe("one/b");
    expect(modelsIn(file(undefined)).routing).toBeNull();
  });

  it.each([
    [{ models: [] }, "routing: models has no model"],
    [{ models: ["one/a", "one/a"] }, "a model twice"],
    [{ models: ["one/b"] }, "has to have the default model too"],
    [{ models: ["one/a", "two/c"] }, '"two/c", which is not in the file'],
    [{ models: ["one/a", 7] }, '"7", which is not in the file'],
    [{ models: ["one/a"], local_only: "no" }, "local_only is true or false"],
    [{ models: ["one/a"], prefer: "φθηνά" }, "prefer is economy, balanced, thorough"],
    [{ models: ["one/a"], planner: "one/c" }, 'planner has "one/c", which is not in the file'],
    [{ models: ["one/a"], planner: 7 }, 'planner has "7"'],
    [{ models: ["one/a"], modles: [] }, "modles"],
    ["one/a", "routing"],
  ])("%j is refused with its reason", (routing, why) => {
    expect(() => modelsIn(file(routing))).toThrow(why);
  });

  it("needs a default model", () => {
    expect(() => modelsIn(file({ models: ["one/a"] }, null))).toThrow("the default model too");
  });
});

describe("the table of rules of the owner", () => {
  it("takes the place of the one of the program, and explain names its rule", async () => {
    await shop.scene([says(text("Ναι."))]);
    const table = JSON.parse(RULES);
    table.version = "mine-1";
    table.rules = [{ id: "mine", when: {}, floor: 0.9, why: "I want to be sure" }];
    put(RULES_FILE, JSON.stringify(table));
    const place = join(shop.at.home, "config/models.json");
    const file = JSON.parse(readFileSync(place, "utf8"));
    file.providers[0].models.push({ id: "larger", context_window: 128_000 });
    shop.models({ ...file, routing: { models: [NAME, "replay/larger"] } });
    expect((await shop.cli(["run", "Τι κάνει;"])).exit).toBe(0);
    const { out } = await shop.cli(["explain", "last"]);
    expect(out.replaceAll(/\s+/g, " ")).toContain("finishes 90 % of such tasks (rule mine)");
  });

  it("is used as a whole or not at all, and nothing is sent", async () => {
    const server = await shop.scene([says(text("Ναι."))]);
    put(RULES_FILE, RULES.replace('"floor": 0.85', '"floor": 0.2'));
    const done = await shop.cli(["run", "Τι κάνει;"]);
    expect([done.exit === 0, server.player.requests.length]).toEqual([false, 0]);
    expect(done.err).toContain(`${RULES_FILE}: risky: floor is a number from 0.5`);
  });
});

describe("rules on trial", () => {
  it("only look on: the record has what they would have chosen, and no request is made for them", async () => {
    const server = await shop.scene([says(text("Ναι."))]);
    put(TRIAL_FILE, RULES.replace('"version": "1"', '"version": "2"'));
    expect((await shop.cli(["run", "Τι κάνει;"])).exit).toBe(0);
    expect(server.player.requests).toHaveLength(1);
    const decision = await routeOf();
    expect(decision?.shadow_choice).toBe(decision?.selected);
  });

  it("that are wrong stop no task", async () => {
    await shop.scene([says(text("Ναι."))]);
    put(TRIAL_FILE, "{ όχι json");
    const done = await shop.cli(["run", "Τι κάνει;"]);
    expect([done.exit, done.err]).toEqual([
      0,
      expect.stringContaining(`the rules on trial are not used: ${TRIAL_FILE}`),
    ]);
    expect(await routeOf()).not.toHaveProperty("shadow_choice");
  });

  it("that nobody can read stop no task either", async () => {
    await shop.scene([says(text("Ναι."))]);
    mkdirSync(join(shop.at.home, TRIAL_FILE));
    const done = await shop.cli(["run", "Τι κάνει;"]);
    expect([done.exit, done.err]).toEqual([
      0,
      expect.stringContaining(`the rules on trial are not used: ${TRIAL_FILE} cannot be read`),
    ]);
    expect(done.err).not.toContain(shop.at.home);
  });
});

describe("work that stays on this computer", () => {
  const PRICE = {
    ...{ input_per_mtok: 3, cached_input_per_mtok: 0.3, output_per_mtok: 15 },
    as_of: "2026-12-01",
  };
  const far = {
    ...{ id: "far", dialect: "openai", base_url: "https://models.example/v1", secret: "far.key" },
    models: [{ id: "big", price: PRICE }],
  };

  it("is not sent away by a list with one model either, unless the person has named it", async () => {
    await shop.scene([says(text("Nobody should have asked me."))]);
    // No money is allowed, so nothing can be sent in either case.
    shop.models({ default: "far/big", providers: [far], routing: { models: ["far/big"] } });
    const stays = "it is not on this computer, and this work stays here";
    expect((await shop.cli(["run", "Τι κάνει;"])).err).toContain(stays);
    const named = await shop.cli(["run", "Τι κάνει;", "--model", "far/big"]);
    expect([named.exit, named.err]).toEqual([5, expect.not.stringContaining(stays)]);
  });

  it("stays here when its model is away, also when nobody knows how much that one reads", async () => {
    await shop.scene([says(text("Nobody should have asked me."))]);
    shop.limits({ day: { max_cost_usd: 5 } });
    const here = { id: "here", dialect: "openai", base_url: "http://127.0.0.1:9/v1" };
    const routing = { models: ["here/a", "far/big"], local_only: false };
    const large = { ...far, models: [{ id: "big", price: PRICE, context_window: 1_000_000 }] };
    const providers = [{ ...here, models: [{ id: "a" }] }, large];
    // Only the choice, so that nothing is sent whatever it is.
    const choice = chooseForRun({
      ...{ system: shop.at.system, appHome: shop.at.home, root: shop.root, changes: true },
      ...{ file: modelsIn(JSON.stringify({ default: "here/a", providers, routing })) },
      ...{ goal: "Διάβασε το. ".repeat(4_000), places: [], caps: {}, preference: "balanced" },
      ...{ localOnly: false, wordBytes: 0, note: () => undefined },
      signal: new AbortController().signal,
    });
    await expect(choice).rejects.toThrow("no reason to send the work to another computer");
  });
});

describe("the limits of the owner", () => {
  it.each([
    [{ day: { max_tokens: 500 } }, "day"],
    [{ month: { max_tokens: 500 } }, "month"],
    [{ turn: { max_tokens: 500 } }, "turn"],
  ])("%j end a task before anything is sent, and say which limit it was", async (limits, name) => {
    const server = await shop.scene([says(text("Ναι."))]);
    shop.limits(limits);
    const done = await shop.cli(["run", "Τι κάνει;"]);
    expect([done.exit, server.player.requests.length]).toEqual([5, 0]);
    expect(done.err).toContain(name);
    expect(done.err).toContain("config/limits.json");
  });

  it("of the guide are ones that the kernel takes", async () => {
    const guide = readFileSync(new URL("../../../docs/guides/CLI.md", import.meta.url), "utf8");
    const [, block = ""] = /^```json config\/limits\.json\n([\s\S]*?)^```$/m.exec(guide) ?? [];
    shop.limits(JSON.parse(block));
    const wish = { provider_id: "replay", tokens_high: 10, cost_usd_high: 4 };
    const { fits, limits } = await shop.at.system.call("guards.owner_budget", wish);
    expect(fits).toBe(true);
    const own = limits.filter(({ set_by }) => set_by === "owner").map(({ path }) => path);
    expect(own).toEqual(
      expect.arrayContaining(["/day/max_cost_usd", "/month/max_cost_usd", "/month/max_tokens"]),
    );
  });

  it("are no model of another computer: the work stays here, whatever the list allows", async () => {
    await shop.scene([says(text("Ναι.")), says(text("Και μετά."))]);
    const file = JSON.parse(readFileSync(join(shop.at.home, "config/models.json"), "utf8"));
    file.providers.push({
      ...{ id: "far", dialect: "openai", base_url: "https://models.example/v1", secret: "far.key" },
      models: [{ id: "big" }],
    });
    file.routing = { models: [NAME, "far/big"], local_only: false };
    shop.models(file);
    const staysHere = async (...words: string[]) => {
      expect((await shop.cli(["run", ...words])).exit).toBe(0);
      const { runs } = await shop.at.system.call("run.list", { limit: 1 });
      const { contract } = await shop.at.system.call("run.get", { run_id: runs[0]?.run_id ?? "" });
      expect(contract.privacy).toEqual({ local_only: true, allowed_providers: ["replay", "far"] });
      expect((await routeOf())?.refused?.[0]?.reasons).toContain(
        "it is not on this computer, and this work stays here",
      );
    };
    await staysHere("Τι κάνει;", "--local-only");
    // What the conversation holds stays here too, also when nobody says it again.
    await staysHere("Και μετά;", "--continue");
  });
});

describe("a task that costs far more than such tasks do", () => {
  const read = (prompt_tokens: number) => ({
    ...says(text("Ναι.")),
    usage: { dialect: "openai", prompt_tokens, completion_tokens: 10 },
  });

  it("is written down to be looked into, and the person hears of it", async () => {
    const usual = Array.from({ length: 10 }, () => read(6_000));
    await shop.scene([...usual, read(6_000), read(60_000), read(60_000)]);
    const done = async () => shop.cli(["run", "Εξήγησε τι κάνει το a.txt;", "--kind", "research"]);
    for (const _ of [...usual, null]) expect((await done()).err).not.toContain("as much");
    const large = await done();
    expect([large.exit, large.err]).toEqual([
      0,
      expect.stringMatching(/used 10\.0 times as much tokens as such tasks usually do/),
    ]);
    // A job of the clock that costs as much is written down as one of that job.
    vi.stubEnv("HARNESS_ORIGIN", "cron_run");
    expect((await done()).err).toContain("10.0 times as much");
    vi.unstubAllEnvs();
    const all = await shop.at.system.call("ledger.query_telemetry", {
      ...{ kind: "cost_spike", since_utc: new Date(0).toISOString(), limit: 10 },
    });
    expect(all.map(({ origin_id }) => origin_id).toSorted()).toEqual(["cron_run", "user"]);
  });
});
