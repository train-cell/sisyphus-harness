/** Who does a task, from the list of the owner to the record: the choice, an outage, a model that is stuck, and a model that is away (plan §8.2, H8). */
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { defaultRules } from "@harness/router";
import type { ReplayServer } from "@harness/testkit";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { saidIn } from "../../runtime/test/support/kernel-run.ts";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { readModels } from "../src/models/settings.ts";
import { chooseForRun, modelIn, type RouteWish } from "../src/work/route.ts";
import { cutOff } from "./support/cut-off.ts";
import { type Choices, down, many, twoModels } from "./support/two-models.ts";
import { bash, Workshop, writes } from "./support/workshop.ts";

const PRICE = {
  ...{ input_per_mtok: 3, cached_input_per_mtok: 0.3, output_per_mtok: 15 },
  as_of: "2026-12-01",
};
let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(async () => {
  shop.limits({});
  await closeReplays();
});
afterAll(() => shop.close());

const two = (first: unknown[], second: unknown[], choices?: Choices) =>
  twoModels(shop, first, second, choices);
const run = (...words: string[]) => shop.cli(["run", ...words]);
/** The second model, or the one at this place, costs money from now on. */
function costs(place = 1): void {
  const file = JSON.parse(readFileSync(`${shop.at.home}/config/models.json`, "utf8"));
  file.providers[place].models[0].price = PRICE;
  shop.models(file);
}
/** With a person who says yes to the check. */
const runWithYes = (...words: string[]) =>
  shop.cli(["run", ...words], { isTerminal: true, replies: [["Allow this once?", "y"]] });
const asked = ({ player }: ReplayServer) => player.requests.length;
interface Told {
  readonly run_id: string;
  readonly routes: {
    readonly decision: { readonly eligible: object[]; readonly selected: string };
  }[];
  readonly next_run_id: string | null;
}
const told = async (...words: string[]) =>
  (await shop.cli(["inspect", ...words, "--json"])).json() as Told;

describe("the choice before a task", () => {
  it("is said with its reason and its limits, and explain reads it from the record", async () => {
    const { small, large } = await two([says(text("Ναι."))], []);
    const done = await run("Διόρθωσε το a.txt", "--prefer", "economy");
    expect([done.exit, asked(small), asked(large)]).toEqual([0, 1, 0]);
    expect(done.err).toMatch(
      /^· small\/replay-model: it is the one that you use, and no model has proven yet .* At most 200,000 tokens/,
    );
    const why = await shop.cli(["explain", "last"]);
    for (const part of [
      "small/replay-model: it is the one that you use",
      "the task was seen as: bug fix, in Greek, economy",
      "it could also have been large/replay-model",
      "nothing left this computer",
      "1 request counted against your limits",
    ])
      expect(why.out).toContain(part);
    // What is said is read and not worked out again.
    shop.models({ default: null });
    expect((await shop.cli(["explain", "last"])).out).toBe(why.out);
  });

  it("obeys a named model, and says a wrong word before anything begins", async () => {
    const { small, large } = await two([], [says(text("Ναι."))]);
    const done = await run("Τι κάνει;", "--model", "large/replay-model");
    expect([done.exit, asked(small), asked(large)]).toEqual([0, 0, 1]);
    expect(done.err).toContain("large/replay-model: you have chosen it");
    for (const words of [
      ["--prefer", "cheap"],
      ["--kind", "magic"],
    ]) {
      const wrong = await run("Τι κάνει;", ...words);
      expect([wrong.exit, wrong.err]).toEqual([2, expect.stringContaining(words[1] ?? "")]);
    }
    expect(asked(large)).toBe(1);
  });

  it("widens the checks for a thorough task, and gives no other right", async () => {
    await two([writes("b.txt", "δύο\n"), says(text("Έγινε."))], []);
    writeFileSync(shop.inProject("Makefile"), "test:\n\ttest -f b.txt\n");
    const words = ["Γράψε το b.txt", "-m", "accept-edits", "--check", "test -s b.txt"];
    const done = await runWithYes(...words, "--prefer", "thorough", "--json");
    const { run_id, checks } = done.json() as { run_id: string; checks: { check_id: string }[] };
    expect([done.exit, checks.map(({ check_id }) => check_id)]).toEqual([0, ["named-1", "tests"]]);
    const { contract } = await shop.at.system.call("run.get", { run_id });
    expect(contract).toMatchObject({ mode: "accept_edits", privacy: { local_only: true } });
  });
});

describe("finished work", () => {
  it("counts for the model that has done it, by the requests that were paid for", async () => {
    const counted = async (provider: string) => {
      const { outcomes } = await shop.at.system.call("route.outcomes", {});
      const mine = outcomes.filter(({ provider_id }) => provider_id === provider);
      const sum = (name: "tries" | "verified") => mine.reduce((all, one) => all + one[name], 0);
      return [sum("tries"), sum("verified")];
    };
    const before = [await counted("small"), await counted("large")];
    await two([writes("c.txt", "τρία\n"), says(text("Έγινε."))], []);
    const words = ["Γράψε το c.txt", "-m", "accept-edits", "--check", "test -s c.txt"];
    expect((await runWithYes(...words)).exit).toBe(0);
    const [[tries = 0, verified = 0] = []] = before;
    expect(await counted("small")).toEqual([tries + 1, verified + 1]);
    expect(await counted("large")).toEqual(before[1]);
  });
});

describe("tasks that were done with every switch off", () => {
  it("prove nothing about a model, neither for the program with its switches nor for the next one without", async () => {
    const rules = [{ id: "half", when: {}, floor: 0.5, why: "για τη δοκιμή" }];
    const table = JSON.stringify({ ...defaultRules(), min_tries: 5, rules });
    const place = `${shop.at.home}/config/router.json`;
    const names = ["d1", "d2", "d3", "d4", "d5"];
    const turns = names.flatMap((name) => [writes(`${name}.txt`, "ένα\n"), says(text("Έγινε."))]);
    await two([...turns, ...many(says(text("Ναι.")), 2)], []);
    writeFileSync(place, table);
    try {
      for (const name of names) {
        const words = ["-m", "accept-edits", "--check", `test -s ${name}.txt`, "--all-off"];
        const done = await runWithYes(`Γράψε το ${name}.txt`, ...words);
        expect(done.exit, done.err).toBe(0);
      }
      for (const more of [[], ["--all-off"]])
        expect((await run("Γράψε το d6.txt", ...more)).err).toContain("no model has proven yet");
    } finally {
      rmSync(place);
    }
  }, 120_000);

  it("are given to a model without a look at what an exam has shown of it", async () => {
    await two([], []);
    const asked = async (allOff?: true) => {
      const methods: string[] = [];
      // The real kernel answers. Only the names of the questions are kept.
      const system: RouteWish["system"] = {
        call: (method, ...rest) => {
          methods.push(method);
          return shop.at.system.call(method, ...rest);
        },
      };
      await chooseForRun({
        ...{ system, appHome: shop.at.home, file: await readModels(shop.at.home), root: shop.root },
        ...{ goal: "Τι κάνει;", changes: false, places: [], caps: {}, preference: "balanced" },
        ...{ localOnly: true, allOff, wordBytes: 0, note: () => undefined },
        signal: new AbortController().signal,
      });
      return new Set(methods);
    };
    expect(await asked()).toContain("ability.level");
    expect(await asked(true)).not.toContain("ability.level");
  });

  it("stay apart from the others when a person gives one to another model on the way", async () => {
    const LARGE = ["--model", "large/replay-model"];
    await two([bash("touch δ.txt")], []);
    const run_id = await cutOff(shop, "Φτιάξε το δ.txt", undefined, ["--all-off"]);
    await two([], many(says(text("Έτοιμο.")), 3));
    const went = await shop.cli(["resume", run_id, ...LARGE, "--json"]);
    expect(went.exit, went.err).toBe(0);
    // Finished work counts for a model only below the settings with which it was done.
    const settingsOf = async (id: string) => {
      const { items } = await shop.at.system.call("route.list", { run_id: id });
      expect(modelIn(items[0]?.decision)).toBe("large/replay-model");
      return items[0]?.decision.policy;
    };
    const fresh = async (...more: string[]) => {
      const done = await run("Τι κάνει;", ...LARGE, ...more, "--json");
      expect(done.exit, done.err).toBe(0);
      return settingsOf((done.json() as { run_id: string }).run_id);
    };
    const now = await settingsOf(run_id);
    expect(now).toBe(await fresh("--all-off"));
    expect(now).not.toBe(await fresh());
  }, 60_000);
});

describe("a provider that is down", () => {
  it("is left for the next model, which goes on where the first one stopped", async () => {
    const { small, large } = await two(
      [writes("b.txt", "δύο\n"), ...many(down(), 12)],
      [says(text("Το b.txt υπάρχει."))],
    );
    const done = await run("Γράψε το b.txt", "-m", "accept-edits", "--prefer", "economy");
    expect(done.exit).toBe(0);
    expect(done.err).toContain(
      "→ small/replay-model is overloaded. The work goes on with large/replay-model",
    );
    expect(done.out.match(/succeeded/g)).toHaveLength(1);
    // The same failed request was repeated within its small limit, and no more.
    expect(asked(small)).toBeLessThanOrEqual(1 + 1 + 3);
    const [request] = large.player.requests;
    expect(JSON.stringify(request)).toContain("Γράψε το b.txt");
    expect(JSON.stringify(request)).toContain("write");

    const next = await told("last");
    const first = await told((await parentOf(next.run_id)) ?? "");
    expect(first.next_run_id).toBe(next.run_id);
    expect(next.routes[0]?.decision).toMatchObject({ fallback_trigger: "fallback" });
    expect((await shop.cli(["explain", "last"])).out).toContain("it took over from run ");
    const why = await shop.cli(["explain", first.run_id]);
    expect(why.out).toContain(`another model went on with the task in run ${next.run_id}`);
    const shown = async (id: string) =>
      (await shop.cli(["inspect", id])).out.replaceAll(/\s+/g, " ");
    expect(await shown(first.run_id)).toContain(`went on with the task in run ${next.run_id}`);
    const second = await shown(next.run_id);
    expect(second).toContain(
      `took over from run ${first.run_id}: small/replay-model is overloaded`,
    );
    // Another model went on, and the person is still the one who has asked.
    const { system } = shop.at;
    const { session_id, contract } = await system.call("run.get", { run_id: next.run_id });
    const talk = { session_id, project_id: contract.project.project_id };
    const [by, ofProgram] = await Promise.all(
      ["user", "program"].map((role) => saidIn(system, talk, role)),
    );
    expect(by).toEqual(["Γράψε το b.txt", "Γράψε το b.txt"]);
    expect(ofProgram).not.toContain("Γράψε το b.txt");
    // Nobody asked for it as for the work of a helper.
    expect(second).not.toContain("asked for by run");
    const seen = await shop.cli(["watch", first.run_id]);
    expect([seen.exit, seen.out]).toEqual([0, expect.stringContaining("Το b.txt υπάρχει.")]);
  });

  it("gives one receipt to a program, and it is the last one", async () => {
    await two(many(down(503), 12), [says(text("Ναι."))]);
    const done = await run("Τι κάνει;", "--prefer", "economy", "--json");
    expect([done.exit, done.json()]).toEqual([0, expect.objectContaining({ answer: "Ναι." })]);
  });

  it("leaves both runs below one limit", async () => {
    const most = 40_000;
    const { large } = await two(
      [writes("b.txt", "x\n"), ...many(down(), 12)],
      [says(text("Ναι."))],
    );
    const words = ["Γράψε", "-m", "accept-edits", "--prefer", "economy", "--max-tokens", `${most}`];
    expect((await run(...words)).exit).toBe(0);
    expect(asked(large)).toBe(1);
    const { run_id } = await told("last");
    const parent = (await parentOf(run_id)) ?? "";
    const get = async (id: string) =>
      (await shop.at.system.call("run.get", { run_id: id })).contract;
    const [first, second] = [await get(parent), await get(run_id)];
    const { items } = await shop.at.system.call("route.list", { run_id: parent, limit: 1 });
    // A request that ended without an answer counts with the most that it can have used.
    expect(second.caps.max_tokens).toBe(most - (items[0]?.charged.tokens ?? 0));
    expect(second.privacy).toEqual(first.privacy);
    expect(second.editable_scope).toEqual(first.editable_scope);
  });

  it("gives the next task of the conversation all the limits again", async () => {
    await two([...many(down(), 12)], [says(text("Ένα.")), says(text("Δύο."))]);
    const words = ["--prefer", "economy", "--max-tokens", "40000"];
    expect((await run("Πρώτο;", ...words)).exit).toBe(0);
    expect((await run("Δεύτερο;", "--continue")).exit).toBe(0);
    const { run_id } = await told("last");
    const { contract } = await shop.at.system.call("run.get", { run_id });
    expect([contract.goal, contract.caps.max_tokens]).toEqual(["Δεύτερο;", 40_000]);
  });

  it("is left for a model that costs money too: requests that were refused have cost nothing", async () => {
    const { large } = await two(many(down(), 12), [says(text("Ναι."))]);
    costs();
    shop.limits({ day: { max_cost_usd: 5 } });
    const done = await run("Τι κάνει;", "--prefer", "economy");
    expect([done.exit, asked(large)]).toEqual([0, 1]);
    const { run_id } = await told("last");
    const { contract } = await shop.at.system.call("run.get", { run_id });
    expect(contract.caps.max_cost_usd).toBe(0.25);
  });

  it("leaves the next model what is surely left, when nobody knows what a broken answer has cost", async () => {
    const broken = { chunks: [text("Ένα")], finish: "cut" };
    const { large } = await two([broken, ...many(down(), 12)], [says(text("Ναι."))]);
    costs(0);
    shop.limits({ day: { max_cost_usd: 5 } });
    const done = await run("Τι κάνει;", "--prefer", "economy");
    expect([done.exit, asked(large)]).toEqual([0, 1]);
    const { run_id } = await told("last");
    const first = (await parentOf(run_id)) ?? "";
    const { items } = await shop.at.system.call("route.list", { run_id: first, limit: 1 });
    const charged = items[0]?.charged;
    const most = charged?.cost_usd_at_most ?? 0;
    expect(charged).toMatchObject({ attempts: 1, uncertain: 1, cost_usd: null });
    expect(most).toBeGreaterThan(0);
    const { contract } = await shop.at.system.call("run.get", { run_id });
    expect(contract.caps.max_cost_usd).toBeCloseTo(0.25 - most, 9);
    const why = (await shop.cli(["explain", first])).out.replaceAll(/\s+/g, " ");
    expect(why).toContain(
      `cost unknown, at most $${most.toFixed(4)}: 1 request did not say what was used`,
    );
  });

  it("asks nobody else when the limit is too small for one more request", async () => {
    const { large } = await two(
      [writes("b.txt", "x\n"), ...many(down(), 12)],
      [says(text("Ναι."))],
    );
    const words = ["Γράψε", "-m", "accept-edits", "--prefer", "economy", "--max-tokens", "2500"];
    const done = await run(...words);
    expect([done.exit, asked(large)]).toEqual([5, 0]);
  });

  it("is left for the next model also when it went away between two tasks of a conversation", async () => {
    const { small, large } = await two([says(text("Ένα."))], [says(text("Δύο."))]);
    expect((await run("Πρώτο;", "--prefer", "economy")).exit).toBe(0);
    await small.close();
    const done = await run("Δεύτερο;", "--continue");
    expect([done.exit, asked(large)]).toEqual([0, 1]);
    // A server that says nothing has not said that it has another model.
    expect(done.err).not.toContain("another version");
    expect(done.err).toContain("large/replay-model: ");
    expect(JSON.stringify(large.player.requests[0])).toContain("Ένα.");
  });

  it("asks nobody else when the person has named the model", async () => {
    const { large } = await two(many(down(), 12), []);
    const done = await run("Τι;", "--model", "small/replay-model", "--prefer", "economy");
    expect([done.exit === 0, asked(large)]).toEqual([false, 0]);
    expect(done.err).not.toContain("→");
  });
});

async function parentOf(run_id: string): Promise<string | null> {
  const { runs } = await shop.at.system.call("run.list", { limit: 5 });
  return runs.find((one) => one.run_id === run_id)?.parent_run_id ?? null;
}

describe("a model that fails three times in the same way", () => {
  it("gives the task to the stronger one with a short handoff", async () => {
    const { large } = await two(many(bash("test -f missing.txt"), 6), [
      writes("missing.txt", "ναι\n"),
      says(text("Έλειπε το αρχείο.")),
    ]);
    const words = [
      "Βρες γιατί αποτυγχάνει",
      "-m",
      "accept-edits",
      "--check",
      "test -f missing.txt",
    ];
    const done = await run(...words);
    expect(done.exit).toBe(0);
    expect(done.err).toContain(
      "→ small/replay-model failed 3 times in the same way. large/replay-model takes over",
    );
    expect(readFileSync(shop.inProject("missing.txt"), "utf8")).toBe("ναι\n");
    const said = JSON.stringify(large.player.requests[0]);
    expect(said).toContain("Another model worked on it and failed 3 times in the same way");
    expect(said).toContain("Task: Βρες γιατί αποτυγχάνει");
    expect(said).toContain("do not repeat what was tried");
    // The long way that led nowhere is not in it.
    expect(said.match(/test -f missing\.txt/g)?.length).toBeLessThan(4);
  });
});

describe("a model of this computer that is away", () => {
  const away = { base_url: "https://models.example/v1", secret: "cloud.key" };

  it("sends nothing to another computer, also when a key for it is there", async () => {
    await two([], [], { routing: { local_only: false }, more: away });
    shop.limits({ day: { max_cost_usd: 5 } });
    costs();
    await closeReplays();
    const done = await run("Τι κάνει;");
    expect(done.exit).not.toBe(0);
    expect(done.err).toContain("no reason to send the work to another computer");
    expect(done.err).toContain("Nothing was sent");
  });

  it("stays the only choice while the list has not been opened to other computers", async () => {
    await two([says(text("Ναι."))], [], { more: away });
    expect((await run("Τι κάνει;")).exit).toBe(0);
    const { routes } = await told("last");
    expect(routes[0]?.decision).toMatchObject({
      refused: [
        {
          name: "large/replay-model",
          reasons: expect.arrayContaining(["it is not on this computer, and this work stays here"]),
        },
      ],
    });
  });
});

describe("a failed test", () => {
  const LOG = readFileSync(
    new URL("../../router/test/recipes/logs/pytest.txt", import.meta.url),
    "utf8",
  );

  it("is said by its first failure when the recipes are on, and as before when they are off", async () => {
    await two(many(says(text("Έτοιμο.")), 2), []);
    writeFileSync(shop.inProject("log.txt"), LOG);
    writeFileSync(shop.inProject("test_pager.py"), `${"\n".repeat(10)}assert pages(11, 5) == 3\n`);
    const words = ["Κάνε το", "-m", "accept-edits", "--check", "sed s:tests/:: log.txt; false"];
    const detailOf = async () => {
      const { checks } = (await runWithYes(...words, "--json")).json() as {
        checks: { detail: string }[];
      };
      return checks[0]?.detail ?? "";
    };
    expect(await detailOf()).not.toContain("first failure");
    await shop.cli(["flags", "set", "router.recipes", "on"]);
    expect(await detailOf()).toMatch(
      /^exit 1 after .* s: first failure: test_μισή_σελίδα at test_pager\.py:11: assert 2 == 3\n11 \| assert pages\(11, 5\) == 3$/,
    );
    await shop.cli(["flags", "set", "router.recipes", "off"]);
  });
});
